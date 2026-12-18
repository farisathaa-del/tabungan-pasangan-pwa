/**
 * ============================================================================
 * BACKEND LOGIC — CHECKLIST TABUNGAN MINGGUAN (FARIS & SAIBA)
 * Integrasi: Setoran, Love Note, Koreksi Pasangan, & Google Drive Storage
 * Catatan Keamanan GAS: Hanya tag viewport yang diizinkan pada addMetaTag().
 * ============================================================================
 */

function doGet(e) {
  if (e && e.parameter && e.parameter.action === 'getDashboardData') {
    return ContentService.createTextOutput(JSON.stringify(getDashboardData()))
      .setMimeType(ContentService.MimeType.JSON);
  }
  return HtmlService.createHtmlOutputFromFile('index')
    .setTitle('Checklist Tabungan — Faris & Saiba')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1.0');
}

function doPost(e) {
  var result = { success: false, message: 'Invalid action' };
  try {
    var payload = {};
    if (e.postData && e.postData.contents) {
      payload = JSON.parse(e.postData.contents);
    }
    var action = (e.parameter && e.parameter.action) || payload.action;
    if (action === 'submitSetoran') {
      result = submitSetoran(payload);
    } else if (action === 'submitKoreksi') {
      result = submitKoreksi(payload);
    } else if (action === 'resolveKoreksi') {
      result = resolveKoreksi(payload);
    }
  } catch (err) {
    result = { success: false, message: err.toString() };
  }
  return ContentService.createTextOutput(JSON.stringify(result))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * Mengambil konfigurasi aplikasi dari sheet Config
 */
function getAppConfig() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const configSheet = ss.getSheetByName('Config');
  if (!configSheet) throw new Error('Sheet Config belum diinisialisasi. Jalankan setupDatabase() terlebih dahulu.');

  const data = configSheet.getDataRange().getValues();
  const config = {};
  for (let i = 1; i < data.length; i++) {
    const key = data[i][0];
    const val = data[i][1];
    if (key) config[key] = val;
  }
  return config;
}

/**
 * Mengambil seluruh data setoran (beserta love note) dan koreksi
 */
function getDashboardData() {
  try {
    const config = getAppConfig();
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const setoranSheet = ss.getSheetByName('Setoran');
    const koreksiSheet = ss.getSheetByName('Koreksi');
    
    // 1. Data Setoran Aktif (Mendukung hingga kolom ke-14: Catatan)
    const records = [];
    if (setoranSheet && setoranSheet.getLastRow() > 1) {
      const colCount = Math.max(14, setoranSheet.getLastColumn());
      const rows = setoranSheet.getRange(2, 1, setoranSheet.getLastRow() - 1, colCount).getValues();
      rows.forEach(r => {
        const isAktif = r[12] === true || String(r[12]).toUpperCase() === 'TRUE';
        if (isAktif) {
          records.push({
            id: r[0],
            year: Number(r[1]),
            monthIndex: Number(r[2]),
            dayId: Number(r[3]),
            labelMinggu: r[4],
            user: r[5],
            userName: r[6],
            nominal: Number(r[7]) || 100000,
            status: r[8] || 'Tepat Waktu',
            timestamp: r[9] ? Utilities.formatDate(new Date(r[9]), 'Asia/Jakarta', 'dd MMM yyyy, HH:mm') + ' WIB' : '',
            rawTimestamp: r[9] ? new Date(r[9]).getTime() : 0,
            driveFileId: r[10],
            previewUrl: r[10] ? `https://drive.google.com/thumbnail?id=${r[10]}&sz=w600` : '',
            note: r[13] ? String(r[13]).trim() : '' // Catatan / Love Note
          });
        }
      });
    }

    // 2. Data Pengajuan Koreksi
    const koreksiList = [];
    if (koreksiSheet && koreksiSheet.getLastRow() > 1) {
      const kRows = koreksiSheet.getRange(2, 1, koreksiSheet.getLastRow() - 1, 10).getValues();
      kRows.forEach(kr => {
        koreksiList.push({
          id: kr[0],
          setoranId: kr[1],
          dayId: Number(kr[2]),
          pengaju: kr[3],
          alasan: kr[4],
          newDriveFileId: kr[5],
          newPreviewUrl: kr[5] ? `https://drive.google.com/thumbnail?id=${kr[5]}&sz=w600` : '',
          status: kr[7] || 'Menunggu',
          penyetuju: kr[8] || '',
          timestamp: kr[9] ? Utilities.formatDate(new Date(kr[9]), 'Asia/Jakarta', 'dd MMM yyyy, HH:mm') + ' WIB' : ''
        });
      });
    }

    return {
      success: true,
      config: {
        nominal: Number(config.nominal) || 100000,
        namaA: config.nama_A || 'faris',
        namaB: config.nama_B || 'saiba <3'
      },
      records: records,
      koreksiList: koreksiList
    };
  } catch (err) {
    return {
      success: false,
      message: 'Gagal mengambil data dari Google Sheet: ' + err.toString(),
      records: [],
      koreksiList: []
    };
  }
}

/**
 * MINGGU KONTINU MODEL E (15 Des 2026)
 * Minggu 1 = 2-8 Okt 2026, tiap minggu 7 hari, Minggu 52 = 24-30 Sep 2027,
 * Minggu 53 mulai 1 Okt 2027, Minggu 53+ lanjut kontinu untuk musim berikutnya.
 * Identitas kanonik = nomor minggu kontinu N.
 * Record lama: Okt2026 M1-M5 -> 1-5, Nov2026 M1-M5 -> 6-10,
 * Des2026 M1-M5 -> 11-15. Record baru disimpan dengan encoding
 * year/monthIndex = bulan mulai minggu, dayId = N, label "Minggu N".
 * Sheet lama tidak ditulis ulang; pemetaan dilakukan saat baca/cek.
 */
function continuousWeekStart(n) {
  return new Date(2026, 9, 2 + (n - 1) * 7);
}

function canonicalWeekNo(year, monthIndex, dayId) {
  var y = Number(year), m = Number(monthIndex), d = Number(dayId);
  if (!isFinite(y) || !isFinite(m) || !isFinite(d)) return null;
  if (y === 2026 && d >= 1 && d <= 5) {
    if (m === 9) return d;
    if (m === 10) return 5 + d;
    if (m === 11) return 10 + d;
  }
  if (d >= 6) return d;
  return null;
}

/**
 * Menyimpan setoran baru dengan bukti transfer gambar dan love note opsional
 */
function submitSetoran(payload) {
  try {
    if (!payload || !payload.imageBase64) {
      return { success: false, message: 'Data gambar bukti transfer tidak ditemukan.' };
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const config = getAppConfig();
    const setoranSheet = ss.getSheetByName('Setoran');

    const weekNo = canonicalWeekNo(payload.year, payload.monthIndex, payload.dayId);
    if (!weekNo || weekNo < 1 || weekNo > 520) {
      return { success: false, message: 'Minggu setoran tidak dikenal. Muat ulang aplikasi lalu coba lagi.' };
    }
    const weekStart = continuousWeekStart(weekNo);
    const year = weekStart.getFullYear();
    const monthIndex = weekStart.getMonth();
    const dayId = weekNo;
    const userRole = String(payload.userRole);
    const userName = userRole === 'A' ? (config.nama_A || 'faris') : (config.nama_B || 'saiba <3');
    const note = payload.note ? String(payload.note).substring(0, 45).trim() : '';

    // 1. Cek duplikasi setoran aktif pada minggu tersebut
    if (setoranSheet.getLastRow() > 1) {
      const existingData = setoranSheet.getRange(2, 1, setoranSheet.getLastRow() - 1, 13).getValues();
      const alreadySubmitted = existingData.some(row => {
        const rYear = Number(row[1]);
        const rMonth = Number(row[2]);
        const rDay = Number(row[3]);
        const rUser = String(row[5]);
        const rAktif = row[12] === true || String(row[12]).toUpperCase() === 'TRUE';
        return canonicalWeekNo(rYear, rMonth, rDay) === weekNo && rUser === userRole && rAktif;
      });

      if (alreadySubmitted) {
        return { success: false, message: 'Setoran untuk minggu ini sudah pernah dicatat sebelumnya.' };
      }
    }

    // 2. Decode file base64 & hitung SHA-256
    const imageBlob = decodeBase64Image(payload.imageBase64, payload.mimeType || 'image/jpeg', `M${dayId}_${userRole}`);
    const fileBytes = imageBlob.getBytes();
    const fileHash = computeBytesHash(fileBytes);

    // 3. Cek duplikasi file screenshot yang sama (anti-reupload)
    if (setoranSheet.getLastRow() > 1) {
      const hashes = setoranSheet.getRange(2, 12, setoranSheet.getLastRow() - 1, 1).getValues().flat();
      if (hashes.includes(fileHash)) {
        return { success: false, message: 'Screenshot transfer ini terdeteksi duplikat dan sudah pernah digunakan sebelumnya!' };
      }
    }

    // 4. Simpan ke Google Drive
    const targetFolder = DriveApp.getFolderById(config.drive_folder_id);
    const nowServer = new Date();
    const timestampFile = Utilities.formatDate(nowServer, 'Asia/Jakarta', 'yyyyMMdd_HHmmss');
    imageBlob.setName(`M${dayId}_${userRole}_${timestampFile}.jpg`);
    const savedFile = targetFolder.createFile(imageBlob);
    savedFile.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    const fileId = savedFile.getId();

    // 5. Generate ID Sekuensial & Append Row (14 Kolom termasuk Love Note)
    const newId = generateSequentialId('Setoran', 'SET');
    const formattedNow = Utilities.formatDate(nowServer, 'Asia/Jakarta', 'yyyy-MM-dd HH:mm:ss');
    const displayTimestamp = Utilities.formatDate(nowServer, 'Asia/Jakarta', 'dd MMM yyyy, HH:mm') + ' WIB';
    const nominal = Number(config.nominal) || 100000;

    setoranSheet.appendRow([
      newId,
      year,
      monthIndex,
      dayId,
      `Minggu ${dayId}`,
      userRole,
      userName,
      nominal,
      'Tepat Waktu',
      formattedNow,
      fileId,
      fileHash,
      true,
      note
    ]);

    SpreadsheetApp.flush();

    return {
      success: true,
      message: 'Setoran berhasil dicatat!',
      record: {
        id: newId,
        year: year,
        monthIndex: monthIndex,
        dayId: dayId,
        labelMinggu: `Minggu ${dayId}`,
        user: userRole,
        userName: userName,
        nominal: nominal,
        status: 'Tepat Waktu',
        timestamp: displayTimestamp,
        rawTimestamp: nowServer.getTime(),
        driveFileId: fileId,
        previewUrl: `https://drive.google.com/thumbnail?id=${fileId}&sz=w600`,
        note: note
      }
    };
  } catch (err) {
    return { success: false, message: 'Terjadi kesalahan server: ' + err.toString() };
  }
}

/**
 * Mencatat pengajuan koreksi baru ke sheet Koreksi
 */
function submitKoreksi(payload) {
  try {
    if (!payload || !payload.setoranId || !payload.imageBase64) {
      return { success: false, message: 'Data koreksi tidak lengkap.' };
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const config = getAppConfig();
    const setoranSheet = ss.getSheetByName('Setoran');
    const koreksiSheet = ss.getSheetByName('Koreksi');

    const setoranRows = setoranSheet.getRange(2, 1, setoranSheet.getLastRow() - 1, 13).getValues();
    const setoranRecord = setoranRows.find(r => r[0] === payload.setoranId);
    if (!setoranRecord) {
      return { success: false, message: 'Setoran asal tidak ditemukan di database.' };
    }

    const dayId = Number(setoranRecord[3]);
    const userRole = String(payload.userRole || setoranRecord[5]);

    if (koreksiSheet.getLastRow() > 1) {
      const existingKoreksi = koreksiSheet.getRange(2, 1, koreksiSheet.getLastRow() - 1, 10).getValues();
      const hasPending = existingKoreksi.some(k => k[1] === payload.setoranId && String(k[7]).toLowerCase() === 'menunggu');
      if (hasPending) {
        return { success: false, message: 'Sudah ada pengajuan koreksi yang menunggu persetujuan pasangan.' };
      }
    }

    const imageBlob = decodeBase64Image(payload.imageBase64, payload.mimeType || 'image/jpeg', `KOR_M${dayId}_${userRole}`);
    const fileBytes = imageBlob.getBytes();
    const fileHash = computeBytesHash(fileBytes);

    const targetFolder = DriveApp.getFolderById(config.drive_folder_id);
    const nowServer = new Date();
    const timestampFile = Utilities.formatDate(nowServer, 'Asia/Jakarta', 'yyyyMMdd_HHmmss');
    imageBlob.setName(`KOR_M${dayId}_${userRole}_${timestampFile}.jpg`);
    const savedFile = targetFolder.createFile(imageBlob);
    savedFile.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    const newFileId = savedFile.getId();

    const newKorId = generateSequentialId('Koreksi', 'KOR');
    const formattedNow = Utilities.formatDate(nowServer, 'Asia/Jakarta', 'yyyy-MM-dd HH:mm:ss');
    const displayTimestamp = Utilities.formatDate(nowServer, 'Asia/Jakarta', 'dd MMM yyyy, HH:mm') + ' WIB';

    koreksiSheet.appendRow([
      newKorId,
      payload.setoranId,
      dayId,
      userRole,
      payload.alasan || 'Koreksi bukti transfer',
      newFileId,
      fileHash,
      'Menunggu',
      '',
      formattedNow
    ]);

    SpreadsheetApp.flush();

    return {
      success: true,
      message: 'Pengajuan koreksi berhasil dicatat!',
      koreksi: {
        id: newKorId,
        setoranId: payload.setoranId,
        dayId: dayId,
        pengaju: userRole,
        alasan: payload.alasan || 'Koreksi bukti transfer',
        newDriveFileId: newFileId,
        newPreviewUrl: `https://drive.google.com/thumbnail?id=${newFileId}&sz=w600`,
        status: 'Menunggu',
        penyetuju: '',
        timestamp: displayTimestamp
      }
    };
  } catch (err) {
    return { success: false, message: 'Gagal mengajukan koreksi: ' + err.toString() };
  }
}

/**
 * Menyetujui atau Menolak koreksi bukti transfer oleh pasangan
 */
function resolveKoreksi(payload) {
  try {
    if (!payload || !payload.koreksiId || !payload.action) {
      return { success: false, message: 'Parameter keputusan koreksi tidak lengkap.' };
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const koreksiSheet = ss.getSheetByName('Koreksi');
    const setoranSheet = ss.getSheetByName('Setoran');

    const kLastRow = koreksiSheet.getLastRow();
    if (kLastRow < 2) return { success: false, message: 'Data koreksi tidak ditemukan.' };

    const kRange = koreksiSheet.getRange(2, 1, kLastRow - 1, 10);
    const kValues = kRange.getValues();

    let targetKorIndex = -1;
    let targetKorRow = null;

    for (let i = 0; i < kValues.length; i++) {
      if (kValues[i][0] === payload.koreksiId) {
        targetKorIndex = i + 2;
        targetKorRow = kValues[i];
        break;
      }
    }

    if (!targetKorRow) {
      return { success: false, message: 'ID Koreksi tidak ditemukan.' };
    }

    const setoranId = targetKorRow[1];
    const newDriveFileId = targetKorRow[5];
    const newHash = targetKorRow[6];
    const newStatus = payload.action === 'disetujui' ? 'Disetujui' : 'Ditolak';
    const reviewerRole = payload.reviewerRole || 'Pasangan';
    const nowServer = new Date();
    const formattedNow = Utilities.formatDate(nowServer, 'Asia/Jakarta', 'yyyy-MM-dd HH:mm:ss');

    koreksiSheet.getRange(targetKorIndex, 8).setValue(newStatus);
    koreksiSheet.getRange(targetKorIndex, 9).setValue(reviewerRole);
    koreksiSheet.getRange(targetKorIndex, 10).setValue(formattedNow);

    if (payload.action === 'disetujui') {
      const sLastRow = setoranSheet.getLastRow();
      if (sLastRow > 1) {
        const sRange = setoranSheet.getRange(2, 1, sLastRow - 1, 13);
        const sValues = sRange.getValues();

        for (let j = 0; j < sValues.length; j++) {
          if (sValues[j][0] === setoranId) {
            const actualRow = j + 2;
            setoranSheet.getRange(actualRow, 11).setValue(newDriveFileId);
            setoranSheet.getRange(actualRow, 12).setValue(newHash);
            setoranSheet.getRange(actualRow, 10).setValue(formattedNow);
            break;
          }
        }
      }
    }

    SpreadsheetApp.flush();

    return {
      success: true,
      message: `Koreksi berhasil ${newStatus.toLowerCase()}!`,
      status: newStatus,
      setoranId: setoranId,
      newDriveFileId: newDriveFileId,
      newPreviewUrl: `https://drive.google.com/thumbnail?id=${newDriveFileId}&sz=w600`
    };
  } catch (err) {
    return { success: false, message: 'Gagal memproses keputusan koreksi: ' + err.toString() };
  }
}

function generateSequentialId(sheetName, prefix) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(sheetName);
  const now = new Date();
  const dateStr = Utilities.formatDate(now, 'Asia/Jakarta', 'yyyyMMdd');
  
  const lastRow = sheet.getLastRow();
  let count = 1;
  if (lastRow > 1) {
    const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues().flat();
    const todayIds = ids.filter(id => typeof id === 'string' && id.startsWith(prefix + '-' + dateStr));
    count = todayIds.length + 1;
  }

  const paddedCount = ('0000' + count).slice(-4);
  return `${prefix}-${dateStr}-${paddedCount}`;
}

function decodeBase64Image(base64Data, mimeType, defaultName) {
  let cleanBase64 = base64Data;
  if (base64Data.indexOf('base64,') > -1) {
    cleanBase64 = base64Data.split('base64,')[1];
  }
  const decoded = Utilities.base64Decode(cleanBase64);
  return Utilities.newBlob(decoded, mimeType || 'image/jpeg', defaultName + '.jpg');
}

function computeBytesHash(bytes) {
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes);
  let hex = '';
  for (let i = 0; i < digest.length; i++) {
    let b = digest[i];
    if (b < 0) b += 256;
    let h = b.toString(16);
    if (h.length === 1) h = '0' + h;
    hex += h;
  }
  return hex;
}