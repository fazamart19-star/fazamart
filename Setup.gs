/**
 * ============================================================
 * SETUP - Inisialisasi struktur Google Sheet
 * ============================================================
 * JALANKAN FUNGSI initialSetup() SEKALI SAJA setelah paste code
 * ke Apps Script editor.
 *
 * Cara: Pilih fungsi "initialSetup" di dropdown editor, klik Run.
 * ============================================================
 */

function initialSetup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  // Catatan: kita TIDAK pakai SpreadsheetApp.getUi() di sini karena
  // bisa menyebabkan hang/timeout jika dijalankan dari Apps Script editor langsung
  // (bukan dari Sheet → Extensions → Apps Script).
  // Hasil setup akan ditampilkan di Logger (View → Logs / Execution log).

  const sheets = {
    Users: [
      'Username', 'PasswordHash', 'NamaLengkap', 'Email',
      'Role', 'Status', 'DibuatPada', 'Foto'
    ].concat(USER_KOLOM_OWNER),
    Barang: [
      'KodeBarang', 'NamaBarang', 'Kategori', 'Satuan',
      'HargaJual', 'StokMinimum', 'Status', 'DibuatPada', 'Gambar', 'Produk', 'Varian', 'Atribut', 'Kemasan'
    ].concat(BARANG_KOLOM_WEB),
    Kontak: KONTAK_HEADERS,
    Pembelian: [
      'IDPembelian', 'Tanggal', 'Supplier', 'Subtotal',
      'BiayaLain', 'Total', 'TotalBayar', 'SisaTagihan',
      'StatusBayar', 'MetodeBayar', 'Catatan', 'DibuatOleh', 'DibuatPada',
      'StatusRecord', 'DiubahOleh', 'DiubahPada', 'DihapusOleh', 'DihapusPada'
    ],
    PembelianDetail: [
      'IDPembelian', 'NoUrut', 'KodeBarang', 'NamaBarang',
      'Qty', 'HargaBeli', 'SubTotal'
    ],
    Penjualan: [
      'IDPenjualan', 'Tanggal', 'Pelanggan', 'Subtotal',
      'Diskon', 'BiayaLain', 'Total', 'TotalHPP', 'LabaKotor',
      'TotalBayar', 'SisaTagihan', 'StatusBayar', 'MetodeBayar',
      'Catatan', 'DibuatOleh', 'DibuatPada',
      'StatusRecord', 'DiubahOleh', 'DiubahPada', 'DihapusOleh', 'DihapusPada',
      'Poin', 'PoinRinci', 'PoinDipakai', 'DiskonPoin'
    ],
    PenjualanDetail: [
      'IDPenjualan', 'NoUrut', 'KodeBarang', 'NamaBarang',
      'Qty', 'HargaJual', 'SubTotal', 'HPP', 'Laba', 'LotsUsed'
    ],
    InventoryLot: [
      'IDLot', 'KodeBarang', 'NamaBarang', 'Tanggal',
      'QtyAwal', 'SisaQty', 'HargaBeli', 'IDPembelian', 'Status'
    ],
    HutangPiutang: [
      'IDHutangPiutang', 'Jenis', 'Tanggal', 'Pihak',
      'IDReferensi', 'Total', 'Terbayar', 'Sisa', 'Status',
      'JatuhTempo', 'DibuatOleh', 'DibuatPada'
    ],
    Angsuran: [
      'IDAngsuran', 'IDHutangPiutang', 'Tanggal', 'Jumlah',
      'SisaSetelahnya', 'Catatan', 'DibuatOleh', 'DibuatPada'
    ],
    Modal: [
      'IDModal', 'Tanggal', 'Jenis', 'Jumlah', 'Sumber',
      'Catatan', 'DibuatOleh', 'DibuatPada'
    ],
    PemasukanLain: [
      'IDPemasukan', 'Tanggal', 'Kategori', 'Jumlah',
      'Sumber', 'Catatan', 'DibuatOleh', 'DibuatPada'
    ],
    PengeluaranLain: [
      'IDPengeluaran', 'Tanggal', 'Kategori', 'Jumlah',
      'Penerima', 'Catatan', 'DibuatOleh', 'DibuatPada'
    ],
    AsetTetap: [
      'IDAset', 'Nama', 'Kategori', 'TanggalBeli', 'HargaBeli', 'Status',
      'TanggalJual', 'HargaJual', 'LabaRugiJual', 'Pembeli',
      'Catatan', 'DibuatOleh', 'DibuatPada'
    ],
    PromoPoin: PROMO_HEADERS,
    Hadiah: HADIAH_HEADERS,
    PoinLog: POIN_LOG_HEADERS,
    Orders: ORDER_HEADERS,
    Settings: ['Key', 'Value'],
    Log: ['Tanggal', 'Username', 'Action', 'Detail'],
    CekHarian: [
      'IDCek', 'Tanggal',
      'SaldoKasLaporan', 'SaldoKasAktual', 'SelisihKas',
      'NilaiStokLaporan', 'NilaiStokAktual', 'SelisihStok',
      'TotalHutangLaporan', 'TotalHutangAktual', 'SelisihHutang',
      'TotalPiutangLaporan', 'TotalPiutangAktual', 'SelisihPiutang',
      'Catatan', 'DibuatOleh', 'DibuatPada'
    ],
    CekHarianDetail: [
      'IDCek', 'Kategori', 'Kode', 'Nama',
      'QtyLaporan', 'QtyAktual', 'SelisihQty',
      'NilaiLaporan', 'NilaiAktual', 'SelisihNilai',
      'Catatan'
    ]
  };

  Logger.log('=== Setup mulai ===');

  // Buat sheet & header
  Object.keys(sheets).forEach(name => {
    let sheet = ss.getSheetByName(name);
    if (!sheet) sheet = ss.insertSheet(name);
    if (sheet.getLastRow() === 0) {
      sheet.appendRow(sheets[name]);
      sheet.getRange(1, 1, 1, sheets[name].length)
        .setFontWeight('bold')
        .setBackground('#1f2937')
        .setFontColor('#ffffff');
      sheet.setFrozenRows(1);
    } else {
      // MIGRATION: Tambahkan kolom yang hilang (untuk update dari versi lama)
      const currentHeaders = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
      const expected = sheets[name];
      const missing = expected.filter(h => currentHeaders.indexOf(h) === -1);
      if (missing.length > 0) {
        const startCol = sheet.getLastColumn() + 1;
        sheet.getRange(1, startCol, 1, missing.length).setValues([missing])
          .setFontWeight('bold')
          .setBackground('#1f2937')
          .setFontColor('#ffffff');
        Logger.log('Migrated ' + name + ': added columns ' + missing.join(', '));
      }
    }
  });
  _migrasiRoleOwner();  // role lama 'User' → 'Owner'
  Logger.log('Step 1: Schema sync selesai');

  // BACKFILL: Set StatusRecord='Aktif' untuk row Pembelian/Penjualan lama yang kosong
  ['Pembelian', 'Penjualan'].forEach(name => {
    const sheet = ss.getSheetByName(name);
    const lastRow = sheet.getLastRow();
    if (lastRow < 2) return;
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    const idxStatus = headers.indexOf('StatusRecord');
    if (idxStatus === -1) return;
    const range = sheet.getRange(2, idxStatus + 1, lastRow - 1, 1);
    const values = range.getValues();
    let changed = false;
    for (let i = 0; i < values.length; i++) {
      if (!values[i][0]) { values[i][0] = 'Aktif'; changed = true; }
    }
    if (changed) range.setValues(values);
    Logger.log('Backfill ' + name + ': ' + (lastRow - 1) + ' rows');
  });

  // BACKFILL InventoryLot.Status
  {
    const sheet = ss.getSheetByName('InventoryLot');
    const lastRow = sheet.getLastRow();
    if (lastRow >= 2) {
      const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
      const idxStatus = headers.indexOf('Status');
      if (idxStatus !== -1) {
        const range = sheet.getRange(2, idxStatus + 1, lastRow - 1, 1);
        const values = range.getValues();
        let changed = false;
        for (let i = 0; i < values.length; i++) {
          if (!values[i][0]) { values[i][0] = 'Aktif'; changed = true; }
        }
        if (changed) range.setValues(values);
        Logger.log('Backfill InventoryLot: ' + (lastRow - 1) + ' rows');
      }
    }
  }
  Logger.log('Step 2: Backfill selesai');

  // Hapus sheet "Sheet1" default kalau masih kosong
  const defaultSheet = ss.getSheetByName('Sheet1');
  if (defaultSheet && defaultSheet.getLastRow() === 0 && ss.getSheets().length > 1) {
    ss.deleteSheet(defaultSheet);
  }

  // Tambahkan admin default jika belum ada
  const userSheet = ss.getSheetByName('Users');
  let passwordAdminBaru = '';
  if (userSheet.getLastRow() === 1) {
    passwordAdminBaru = _passwordAdminAwal();
    const passHash = hashPassword(passwordAdminBaru);
    userSheet.appendRow([
      'admin', passHash, 'Administrator',
      'fazamart19@gmail.com', 'Admin', 'Aktif', new Date()
    ]);
  }

  // Default Settings
  const settingsSheet = ss.getSheetByName('Settings');
  if (settingsSheet.getLastRow() === 1) {
    const defaultSettings = [
      ['namaToko', 'Faza Mart'],
      ['alamatToko', 'Isi alamat toko di sini'],
      ['teleponToko', '0000-0000-0000'],
      ['emailToko', 'fazamart19@gmail.com'],
      ['headerResi', 'Terima kasih telah berbelanja!'],
      ['footerResi', 'Barang yang sudah dibeli tidak dapat dikembalikan']
    ];
    defaultSettings.forEach(s => settingsSheet.appendRow(s));
  }

  // Auto-resize kolom — hanya untuk sheet yang BARU dibuat (kosong/sedikit data)
  // Sheet dengan banyak data akan terlalu lama, biarkan width default
  Object.keys(sheets).forEach(name => {
    const s = ss.getSheetByName(name);
    if (s.getLastRow() <= 5) {
      try { s.autoResizeColumns(1, sheets[name].length); } catch (e) {}
    }
  });
  Logger.log('Step 3: Setup SELESAI');

  const successMessage =
    'Semua sheet sudah dibuat.\n\n' +
    (passwordAdminBaru
      ? 'Login admin awal:\nUsername: admin\nPassword: ' + passwordAdminBaru + '\n(SEGERA ganti setelah login)\n\n'
      : 'User admin sudah ada sebelumnya (password tidak diubah).\n\n') +
    'Langkah berikutnya:\n' +
    '1. Deploy → New Deployment → Web App\n' +
    '2. Execute as: Me\n' +
    '3. Who has access: Anyone\n' +
    '4. Copy URL untuk dibagikan ke tim';

  // Selalu log dulu (reliable) - JANGAN pakai ui.alert karena bisa hang
  // di Apps Script editor (tergantung context)
  Logger.log('===== ✅ SETUP BERHASIL! =====');
  Logger.log(successMessage);
  Logger.log('==============================');
}

/**
 * Reset semua data (HATI-HATI!) - untuk testing saja
 * Fungsi ini WAJIB dijalankan via Sheet → Extensions → Apps Script
 * (butuh konfirmasi popup)
 */
function resetAllData() {
  let ui;
  try {
    ui = SpreadsheetApp.getUi();
  } catch (e) {
    throw new Error('resetAllData() harus dijalankan dari Sheet → Extensions → Apps Script (butuh popup konfirmasi)');
  }
  const response = ui.alert(
    '⚠️ HAPUS SEMUA DATA?',
    'Ini akan menghapus SEMUA data transaksi. Hanya admin akan tetap. Yakin?',
    ui.ButtonSet.YES_NO
  );
  if (response !== ui.Button.YES) return;

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheetsToReset = [
    'Barang', 'Pembelian', 'PembelianDetail',
    'Penjualan', 'PenjualanDetail', 'InventoryLot',
    'HutangPiutang', 'Angsuran', 'Modal',
    'PemasukanLain', 'PengeluaranLain', 'AsetTetap', 'Log',
    'CekHarian', 'CekHarianDetail', 'Kontak',
    'PromoPoin', 'Hadiah', 'PoinLog', 'Orders'
  ];
  sheetsToReset.forEach(name => {
    const s = ss.getSheetByName(name);
    if (s && s.getLastRow() > 1) {
      s.deleteRows(2, s.getLastRow() - 1);
    }
  });
  ui.alert('Semua data transaksi berhasil dihapus.');
}

/**
 * Password admin awal untuk setup pertama (sheet Users masih kosong).
 * Diambil dari Script Property ADMIN_PASSWORD_AWAL (Project Settings → Script properties).
 * Bila kosong, dibuat password acak lalu dicetak ke log eksekusi initialSetup().
 * Password sengaja TIDAK ditulis di kode karena repo ini publik.
 */
function _passwordAdminAwal() {
  const dariProperty = PropertiesService.getScriptProperties().getProperty('ADMIN_PASSWORD_AWAL');
  if (dariProperty) return String(dariProperty);
  return Utilities.getUuid().replace(/-/g, '').slice(0, 12);
}