/**
 * ============================================================
 * FAZA MART - Sistem Pencatatan Bisnis Jual Beli
 * ============================================================
 * Backend Google Apps Script
 * Author: Built for Fedra
 *
 * Cara setup:
 * 1. Buka Google Sheet target
 * 2. Extensions -> Apps Script
 * 3. Paste semua file .gs dan .html ke project
 * 4. Run fungsi `initialSetup()` SEKALI untuk membuat semua sheet
 * 5. Deploy -> New Deployment -> Web app
 *    - Execute as: Me
 *    - Who has access: Anyone (atau Anyone with Google Account)
 * 6. Buka URL deployment, login dengan admin default
 * ============================================================
 */

// ====== KONSTANTA ======
const SHEETS = {
  USERS: 'Users',
  BARANG: 'Barang',
  KONTAK: 'Kontak',          // Pelanggan & pemasok (Kontak.gs)
  PEMBELIAN: 'Pembelian',
  PEMBELIAN_DETAIL: 'PembelianDetail',
  PENJUALAN: 'Penjualan',
  PENJUALAN_DETAIL: 'PenjualanDetail',
  INVENTORY_LOT: 'InventoryLot',  // Untuk FIFO - setiap pembelian = lot baru
  HUTANG_PIUTANG: 'HutangPiutang',
  ANGSURAN: 'Angsuran',
  MODAL: 'Modal',
  PEMASUKAN_LAIN: 'PemasukanLain',
  PENGELUARAN_LAIN: 'PengeluaranLain',
  ASET_TETAP: 'AsetTetap',        // Aset tetap (kendaraan, peralatan) — bukan beban, bukan persediaan
  SETTINGS: 'Settings',
  LOG: 'Log',
  CEK_HARIAN: 'CekHarian',
  CEK_HARIAN_DETAIL: 'CekHarianDetail',
  PROMO_POIN: 'PromoPoin',        // Member, poin, hadiah (Member.gs)
  HADIAH: 'Hadiah',
  POIN_LOG: 'PoinLog',            // tukar hadiah & koreksi poin
  ORDERS: 'Orders'                // pesanan dari toko online (Orders.gs)
};

// ====== ENTRY POINT WEBAPP ======
// doGet (halaman lama + cek kesehatan) dan doPost (API untuk GitHub Pages) ada di Api.gs.

function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

// ====== HELPER ======
// Handle Spreadsheet & Sheet di-memoize per-eksekusi. Setiap request GAS adalah
// eksekusi baru (variabel modul direset), jadi cache otomatis fresh tiap request.
// Menghindari getSheetByName berulang yang masing-masing = round-trip.
// Script terikat (bound) ke spreadsheet → getActiveSpreadsheet() tanpa openById (lebih cepat).
let _ssCache = null;
function getSpreadsheet() {
  if (!_ssCache) _ssCache = SpreadsheetApp.getActiveSpreadsheet();
  return _ssCache;
}

let _sheetCache = {};
function getSheet(name) {
  if (_sheetCache[name]) return _sheetCache[name];
  const s = getSpreadsheet().getSheetByName(name);
  if (s) _sheetCache[name] = s;
  return s;
}

// Sufiks acak 3 digit agar ID berbasis detik tidak bentrok bila 2 transaksi terjadi di detik yang sama
function _rnd3() {
  return String(Math.floor(Math.random() * 1000)).padStart(3, '0');
}

function generateId(prefix) {
  const ts = new Date().getTime();
  const rand = Math.floor(Math.random() * 1000);
  return prefix + '-' + ts + '-' + rand;
}

function hashPassword(password) {
  // Simple SHA-256 hashing untuk password (cukup untuk skala usaha kecil)
  const bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    password + 'fazamart_salt_2026'
  );
  return bytes.map(b => {
    const v = (b < 0 ? b + 256 : b).toString(16);
    return v.length === 1 ? '0' + v : v;
  }).join('');
}

function generateToken(username) {
  // UUID (acak kriptografis) — Math.random tidak aman untuk token sesi
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
}

/**
 * Hapus token sesi dari ScriptProperties.
 * - username kosong: hapus semua token yang sudah kedaluwarsa (dipanggil saat login, supaya
 *   store 500 KB tidak penuh oleh token lama yang tidak pernah logout).
 * - username diisi: cabut SEMUA token user tersebut (nonaktif/dihapus/reset password).
 */
function _bersihkanToken(username) {
  try {
    const props = PropertiesService.getScriptProperties();
    const all = props.getProperties();
    const now = new Date().getTime();
    const target = username ? String(username).toLowerCase() : '';
    Object.keys(all).forEach(key => {
      if (key.indexOf('token_') !== 0) return;
      let obj = null;
      try { obj = JSON.parse(all[key]); } catch (e) { obj = null; }
      const hapus = !obj ||
        (target ? String(obj.username || '').toLowerCase() === target : now > Number(obj.expiresAt || 0));
      if (hapus) props.deleteProperty(key);
    });
    _authMemo = {};
  } catch (err) {
    console.error('Bersihkan token error:', err);
  }
}

function logActivity(username, action, detail) {
  try {
    const sheet = getSheet(SHEETS.LOG);
    if (!sheet) return;
    sheet.appendRow([new Date(), username, action, detail]);
  } catch (err) {
    console.error('Log error:', err);
  }
}

function rowsToObjects(values, headers) {
  const result = [];
  for (let i = 0; i < values.length; i++) {
    const obj = {};
    for (let j = 0; j < headers.length; j++) {
      obj[headers[j]] = values[i][j];
    }
    result.push(obj);
  }
  return result;
}

// Memo baca per-request: hanya aktif di dalam _readOnly() (endpoint baca-saja), supaya
// sheet yang sama tidak dibaca berulang (mis. getDashboard + _lkLoad). Yang di-memo adalah
// nilai mentah 2D; objek baris tetap dibangun baru tiap panggilan (aman dari mutasi pemanggil).
// Endpoint tulis TIDAK memakai memo → tidak ada risiko data basi setelah write.
let _readMemo = null;
function _readOnly(fn) {
  const outer = _readMemo;
  if (!outer) _readMemo = {};
  try {
    return fn();
  } finally {
    if (!outer) _readMemo = null;
  }
}

function getAllData(sheetName) {
  let data = _readMemo ? _readMemo[sheetName] : null;
  if (!data) {
    const sheet = getSheet(sheetName);
    if (!sheet) return [];
    // getDataRange = 1 round-trip (vs getLastRow + getLastColumn + getRange = 3)
    data = sheet.getDataRange().getValues();
    if (_readMemo) _readMemo[sheetName] = data;
  }
  if (data.length < 2) return [];
  return rowsToObjects(data.slice(1), data[0]);
}

/**
 * Tambah banyak baris sekaligus (1 round-trip, bukan appendRow per baris).
 * HANYA dipanggil di dalam LockService script lock (getLastRow + setValues tidak atomik).
 * Baris dipad ke lebar terpanjang agar setValues menerima array persegi.
 * startRow (opsional) = baris tujuan pertama yang sudah dihitung sebelumnya (getLastRow() + 1,
 * diambil di bawah lock SEBELUM ada tulisan) — supaya getLastRow di sini tidak memaksa flush
 * tulisan lain yang masih ter-buffer.
 */
function _appendRows(sheet, rows, startRow) {
  if (!rows || !rows.length) return;
  const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
  const data = rows.map(r => r.length === width ? r : r.concat(new Array(width - r.length).fill('')));
  sheet.getRange(startRow || (sheet.getLastRow() + 1), 1, data.length, width).setValues(data);
}

// ====== IDEMPOTENSI (antrean simpan di frontend) ======
// Frontend menyimpan transaksi di latar dan mengulang otomatis bila jaringan putus / timeout.
// Agar ulangan tidak mencatat dobel, frontend mengirim ID transaksi sendiri (data.clientId) dan
// server mengingat hasilnya (CacheService, 6 jam). Ulangan (data.ulang = true) yang hasilnya
// sudah tidak ada di cache dicek juga ke kolom ID sheet-nya.
const _HASIL_TTL_DETIK = 6 * 3600;

/** ID dari klien bila formatnya sah (PREFIX-yyyyMMdd-HHmmss-acak), selain itu ''. */
function _idDariKlien(data, prefix) {
  const id = data && typeof data.clientId === 'string' ? data.clientId.trim() : '';
  return new RegExp('^' + prefix + '-\\d{8}-\\d{6}-[0-9a-z]{3,8}$').test(id) ? id : '';
}

function _kunciHasil(username, id) {
  return 'done_' + String(username).toLowerCase() + '_' + id;
}

/**
 * Hasil simpan sebelumnya untuk ID ini (dipanggil DI DALAM lock, sebelum menulis), atau null.
 * sheet = sheet header transaksi (kolom A = ID), dicek hanya bila data.ulang.
 */
function _hasilSebelumnya(username, id, data, sheet, idField) {
  if (!id) return null;
  try {
    const s = CacheService.getScriptCache().get(_kunciHasil(username, id));
    if (s) return JSON.parse(s);
  } catch (e) {
    console.error('Cache hasil error:', e);
  }
  if (data && data.ulang && sheet &&
      sheet.getRange('A:A').createTextFinder(id).matchEntireCell(true).findNext()) {
    const r = { success: true, duplikat: true, message: 'Transaksi sudah tersimpan sebelumnya' };
    r[idField] = id;
    return r;
  }
  return null;
}

/** Ingat hasil simpan; bila terlalu besar untuk CacheService (100 KB), simpan versi ringkas. */
function _ingatHasil(username, id, hasil, ringkas) {
  if (!id) return;
  try {
    let s = JSON.stringify(hasil);
    if (s.length > 90000) s = JSON.stringify(ringkas);
    if (s.length <= 90000) CacheService.getScriptCache().put(_kunciHasil(username, id), s, _HASIL_TTL_DETIK);
  } catch (e) {
    console.error('Simpan hasil error:', e);
  }
}

/**
 * Ubah beberapa kolom pada satu baris dalam 1 round-trip (bukan setValue per kolom).
 * rowValues = isi baris saat ini (dari getValues di bawah lock yang sama); kolom di antara
 * kolom yang diubah ditulis ulang dengan nilai lamanya. changes = { NamaKolom: nilai }.
 */
function _tulisKolomBaris(sheet, rowNum, headers, rowValues, changes) {
  const vals = rowValues.slice();
  let min = Infinity, max = -1;
  Object.keys(changes).forEach(col => {
    const i = headers.indexOf(col);
    if (i === -1) return;
    vals[i] = changes[col];
    if (i < min) min = i;
    if (i > max) max = i;
  });
  if (max < 0) return;
  sheet.getRange(rowNum, min + 1, 1, max - min + 1).setValues([vals.slice(min, max + 1)]);
}

// Helper: ambil lots yang status Aktif saja (lot dari pembelian yang sudah dihapus tidak ikut)
function getActiveLots() {
  return getAllData(SHEETS.INVENTORY_LOT).filter(l => {
    const status = String(l.Status || 'Aktif');
    return status === 'Aktif';
  });
}

// Helper: ambil pembelian yang Aktif saja
function getActivePembelian() {
  return getAllData(SHEETS.PEMBELIAN).filter(d => {
    const status = String(d.StatusRecord || 'Aktif');
    return status === 'Aktif';
  });
}

// Helper: ambil penjualan yang Aktif saja
function getActivePenjualan() {
  return getAllData(SHEETS.PENJUALAN).filter(d => {
    const status = String(d.StatusRecord || 'Aktif');
    return status === 'Aktif';
  });
}

/**
 * Validasi daftar item transaksi dari frontend. hargaField = 'hargaBeli' | 'hargaJual'.
 * Return pesan error, atau '' bila valid.
 * opts.cekKode = false → lewati baca sheet Barang. Dipakai penjualan: _alokasiFifo sudah menolak
 * kode tanpa lot aktif, dan barang yang masih punya stok tidak bisa dihapus (deleteBarang).
 */
function _validasiItems(items, hargaField, opts) {
  if (!Array.isArray(items) || items.length === 0) return 'Minimal 1 item';
  const cekKode = !opts || opts.cekKode !== false;
  const kodeAda = {};
  if (cekKode) getAllData(SHEETS.BARANG).forEach(b => { kodeAda[String(b.KodeBarang).trim()] = true; });
  for (let i = 0; i < items.length; i++) {
    const it = items[i] || {};
    const nama = it.namaBarang || it.kodeBarang || ('item ke-' + (i + 1));
    if (!String(it.kodeBarang || '').trim()) return 'Barang belum dipilih: ' + nama;
    if (cekKode && !kodeAda[String(it.kodeBarang || '').trim()]) return 'Barang tidak dikenal: ' + nama;
    const qty = Number(it.qty);
    if (!isFinite(qty) || qty <= 0) return 'Qty tidak valid untuk ' + nama;
    const harga = Number(it[hargaField]);
    if (!isFinite(harga) || harga < 0) return 'Harga tidak valid untuk ' + nama;
    if (it.subTotal != null && it.subTotal !== '' && !(Number(it.subTotal) >= 0)) return 'Subtotal tidak valid untuk ' + nama;
    if (it.satuanIsi) {
      const isi = Number(it.satuanIsi), besar = qty / isi * 100, sn = _rapikanNama(it.satuanNama);
      if (!(isi >= 2) || Math.floor(isi) !== isi || !sn || sn.length > 20 || Math.abs(besar - Math.round(besar)) > 1e-6) return 'Satuan tidak valid untuk ' + nama;
    }
  }
  return '';
}

/**
 * Satuan besar (dus/renteng) di detail nota. Qty & harga yang disimpan SELALU per satuan terkecil;
 * kolom SatuanNama + SatuanIsi hanya mencatat cara mengisinya, untuk tampilan dan edit ulang.
 * Kolomnya dibuat saat pertama dipakai. Panggil sebelum ada tulisan; null = tidak ada item ber-dus.
 */
const DETAIL_KOLOM_SATUAN = ['SatuanNama', 'SatuanIsi'];
function _kolomSatuan(sheet, items) {
  if (!items.some(it => it.satuanIsi)) return null;
  const judul = () => sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  let h = judul();
  if (DETAIL_KOLOM_SATUAN.some(k => h.indexOf(k) === -1)) { _pastikanKolom(sheet, DETAIL_KOLOM_SATUAN); h = judul(); }
  return { nama: h.indexOf('SatuanNama'), isi: h.indexOf('SatuanIsi') };
}
function _denganSatuan(baris, it, kol) {
  if (!kol || !it.satuanIsi) return baris;
  while (baris.length <= Math.max(kol.nama, kol.isi)) baris.push('');
  baris[kol.nama] = _teksSel(_rapikanNama(it.satuanNama));
  baris[kol.isi] = Number(it.satuanIsi);
  return baris;
}

/** Subtotal satu item: pakai subTotal dari frontend bila ada (presisi), else qty × harga. */
function _subTotalItem(it, hargaField) {
  const s = it.subTotal;
  return (s != null && s !== '' && !isNaN(s)) ? Number(s) : Number(it.qty) * Number(it[hargaField]);
}

/**
 * Laba kotor satu penjualan = Total (setelah diskon & biaya lain) − TotalHPP.
 * Dihitung ulang, BUKAN dibaca dari kolom LabaKotor: penjualan yang diedit sebelum perbaikan
 * menyimpan LabaKotor tanpa diskon/biaya (kolom itu dibetulkan oleh syncSemuaStatus).
 */
function _labaKotorPenjualan(p) {
  return Number(p.Total || 0) - Number(p.TotalHPP || 0);
}

/** Angka non-negatif opsional (biaya, diskon, bayar). Return pesan error atau ''. */
function _validasiNominal(map) {
  for (const label in map) {
    const v = map[label];
    if (v == null || v === '') continue;
    if (!(Number(v) >= 0)) return label + ' tidak valid';
  }
  return '';
}

/** True bila tanggal (Date/string) berada di [dari, sampai] — perbandingan string yyyy-MM-dd WITA. */
function _inRangeStr(tanggal, dari, sampai) {
  const t = formatDate(tanggal);
  if (!t) return false;
  if (dari && t < String(dari)) return false;
  if (sampai && t > String(sampai)) return false;
  return true;
}

// Format WITA (Asia/Makassar = UTC+8 tetap, tanpa DST) dengan JS murni — jauh lebih cepat
// daripada Utilities.formatDate (panggilan ke layanan Apps Script) saat dipanggil per baris.
const WITA_OFFSET_MS = 8 * 3600 * 1000;
function _witaIso(d) {
  if (!d) return '';
  const t = new Date(d).getTime();
  if (isNaN(t)) return '';
  return new Date(t + WITA_OFFSET_MS).toISOString();  // yyyy-MM-ddTHH:mm:ss.sssZ (jam WITA)
}

function formatDate(d) {
  if (!d) return '';
  if (typeof d === 'string') return d;
  return _witaIso(d).slice(0, 10);
}

function formatDateTime(d) {
  if (!d) return '';
  if (typeof d === 'string') return d;
  const s = _witaIso(d);
  return s ? s.slice(0, 10) + ' ' + s.slice(11, 19) : '';
}

// ====== AUTENTIKASI ======
function login(username, password) {
  try {
    const users = getAllData(SHEETS.USERS);
    const passHash = hashPassword(password);
    const user = users.find(u =>
      String(u.Username).toLowerCase() === String(username).toLowerCase() &&
      u.PasswordHash === passHash &&
      u.Status === 'Aktif'
    );
    if (!user) {
      return { success: false, message: 'Username atau password salah' };
    }
    _bersihkanToken();  // buang token kedaluwarsa
    if (users.some(u => u.Role === 'User')) _migrasiRoleOwner();
    const role = _namaRole(user.Role);
    const token = generateToken(user.Username);
    // Simpan token di properties (sederhana, expired 24 jam)
    const userProps = PropertiesService.getScriptProperties();
    const tokenData = JSON.stringify({
      username: user.Username,
      role: role,
      namaLengkap: user.NamaLengkap,
      expiresAt: new Date().getTime() + 24 * 60 * 60 * 1000
    });
    userProps.setProperty('token_' + token, tokenData);
    logActivity(user.Username, 'LOGIN', 'Login berhasil');
    return {
      success: true,
      token: token,
      username: user.Username,
      role: role,
      namaLengkap: user.NamaLengkap,
      fotoUrl: gambarUrl_(user.Foto)
    };
  } catch (err) {
    return { success: false, message: 'Error: ' + err.message };
  }
}

// Token dicek sekali per eksekusi: doPost (gateway) lalu checkAuth di fungsinya, atau getBatch yang
// memanggil banyak fungsi, cukup 1× baca PropertiesService. Variabel modul direset tiap request.
let _authMemo = {};
function verifyToken(token) {
  if (!token) return null;
  if (!Object.prototype.hasOwnProperty.call(_authMemo, token)) _authMemo[token] = _verifyTokenRaw(token);
  return _authMemo[token];
}

function _verifyTokenRaw(token) {
  if (!token) return null;
  const userProps = PropertiesService.getScriptProperties();
  const data = userProps.getProperty('token_' + token);
  if (!data) return null;
  try {
    const obj = JSON.parse(data);
    if (new Date().getTime() > obj.expiresAt) {
      userProps.deleteProperty('token_' + token);
      return null;
    }
    obj.role = _namaRole(obj.role);  // sesi dari sebelum role 'User' diganti 'Owner'
    return obj;
  } catch (err) {
    return null;
  }
}

function logout(token) {
  const userProps = PropertiesService.getScriptProperties();
  userProps.deleteProperty('token_' + token);
  _authMemo = {};
  return { success: true };
}

function checkAuth(token, requiredRole) {
  const user = verifyToken(token);
  if (!user) {
    return { ok: false, error: 'Sesi habis. Silakan login ulang.' };
  }
  if (requiredRole === 'Admin' && user.role !== 'Admin') {
    return { ok: false, error: 'Akses ditolak. Hanya Admin.' };
  }
  return { ok: true, user: user };
}

function changePassword(token, oldPassword, newPassword) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  if (!newPassword || newPassword.length < 6) {
    return { success: false, message: 'Password baru minimal 6 karakter' };
  }

  const sheet = getSheet(SHEETS.USERS);
  const data = sheet.getDataRange().getValues();
  const headers = data[0];
  const idxUsername = headers.indexOf('Username');
  const idxPassHash = headers.indexOf('PasswordHash');

  const oldHash = hashPassword(oldPassword);
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][idxUsername]).toLowerCase() === auth.user.username.toLowerCase()) {
      if (data[i][idxPassHash] !== oldHash) {
        return { success: false, message: 'Password lama salah' };
      }
      sheet.getRange(i + 1, idxPassHash + 1).setValue(hashPassword(newPassword));
      logActivity(auth.user.username, 'CHANGE_PASSWORD', 'Password diubah');
      return { success: true, message: 'Password berhasil diubah' };
    }
  }
  return { success: false, message: 'User tidak ditemukan' };
}

// ====== USER MANAGEMENT (ADMIN ONLY) ======
function getUsers(token) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  const users = getAllData(SHEETS.USERS).map(u => ({
    Username: u.Username,
    NamaLengkap: u.NamaLengkap,
    Email: u.Email,
    Role: _namaRole(u.Role),
    Status: u.Status,
    DibuatPada: formatDateTime(u.DibuatPada),
    FotoUrl: gambarUrl_(u.Foto),
    NoHP: String(u.NoHP || ''), Sejak: _sejakUser(u), NomorOwner: String(u.NomorOwner || ''), TampilPublik: _tampilPublik(u.TampilPublik)
  }));
  return { success: true, data: users };
}

function addUser(token, userData) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };

  const { username, password, namaLengkap } = userData;
  const role = userData.role === 'User' ? 'Owner' : userData.role;
  if (!username || !password || !namaLengkap || !role) {
    return { success: false, message: 'Field wajib tidak boleh kosong' };
  }
  if (password.length < 6) {
    return { success: false, message: 'Password minimal 6 karakter' };
  }
  if (!['Admin', 'Owner'].includes(role)) {
    return { success: false, message: 'Role tidak valid' };
  }
  const isi = _identitasUser(userData);
  if (isi.error) return { success: false, message: isi.error };

  const users = getAllData(SHEETS.USERS);
  if (users.some(u => String(u.Username).toLowerCase() === username.toLowerCase())) {
    return { success: false, message: 'Username sudah dipakai' };
  }

  const sheet = getSheet(SHEETS.USERS);
  _pastikanKolom(sheet, USER_KOLOM_OWNER);
  const baris = Object.assign({
    Username: username, PasswordHash: hashPassword(password), Role: role, Status: 'Aktif', DibuatPada: new Date()
  }, isi.kolom);
  sheet.appendRow(sheet.getDataRange().getValues()[0].map(h => baris[h] === undefined ? '' : baris[h]));
  logActivity(auth.user.username, 'ADD_USER', 'Tambah user: ' + username);
  return { success: true, message: 'User berhasil ditambahkan' };
}

function deleteUser(token, username) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  if (username.toLowerCase() === auth.user.username.toLowerCase()) {
    return { success: false, message: 'Tidak bisa menghapus diri sendiri' };
  }

  const sheet = getSheet(SHEETS.USERS);
  const data = sheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][0]).toLowerCase() === username.toLowerCase()) {
      sheet.deleteRow(i + 1);
      _bersihkanToken(username);  // cabut sesi yang masih login
      logActivity(auth.user.username, 'DELETE_USER', 'Hapus user: ' + username);
      return { success: true, message: 'User berhasil dihapus' };
    }
  }
  return { success: false, message: 'User tidak ditemukan' };
}

function resetUserPassword(token, username, newPassword) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  if (!newPassword || newPassword.length < 6) {
    return { success: false, message: 'Password minimal 6 karakter' };
  }

  const sheet = getSheet(SHEETS.USERS);
  const data = sheet.getDataRange().getValues();
  const headers = data[0];
  const idxPassHash = headers.indexOf('PasswordHash');

  for (let i = 1; i < data.length; i++) {
    if (String(data[i][0]).toLowerCase() === username.toLowerCase()) {
      sheet.getRange(i + 1, idxPassHash + 1).setValue(hashPassword(newPassword));
      _bersihkanToken(username);  // paksa login ulang dengan password baru
      logActivity(auth.user.username, 'RESET_PASSWORD', 'Reset password: ' + username);
      return { success: true, message: 'Password user berhasil direset' };
    }
  }
  return { success: false, message: 'User tidak ditemukan' };
}

function toggleUserStatus(token, username) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  if (username.toLowerCase() === auth.user.username.toLowerCase()) {
    return { success: false, message: 'Tidak bisa menonaktifkan diri sendiri' };
  }

  const sheet = getSheet(SHEETS.USERS);
  const data = sheet.getDataRange().getValues();
  const headers = data[0];
  const idxStatus = headers.indexOf('Status');

  for (let i = 1; i < data.length; i++) {
    if (String(data[i][0]).toLowerCase() === username.toLowerCase()) {
      const newStatus = data[i][idxStatus] === 'Aktif' ? 'Nonaktif' : 'Aktif';
      sheet.getRange(i + 1, idxStatus + 1).setValue(newStatus);
      if (newStatus !== 'Aktif') _bersihkanToken(username);  // cabut sesi yang masih login
      logActivity(auth.user.username, 'TOGGLE_USER', username + ' -> ' + newStatus);
      return { success: true, message: 'Status diubah ke ' + newStatus };
    }
  }
  return { success: false, message: 'User tidak ditemukan' };
}

// ====== BARANG / PRODUK ======
function getBarang(token) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };

  const barang = getAllData(SHEETS.BARANG);
  // Hitung stok terkini dari InventoryLot
  const lots = getActiveLots();
  const stokMap = {};
  lots.forEach(lot => {
    if (!stokMap[lot.KodeBarang]) stokMap[lot.KodeBarang] = 0;
    stokMap[lot.KodeBarang] += Number(lot.SisaQty || 0);
  });
  const dipesan = _dipesan(_semuaOrder());  // pesanan toko online yang sudah diterima, belum jadi transaksi

  const result = barang.map(b => ({
    KodeBarang: b.KodeBarang,
    NamaBarang: b.NamaBarang,
    Kategori: b.Kategori,
    Satuan: b.Satuan,
    HargaJual: Number(b.HargaJual || 0),
    StokMinimum: Number(b.StokMinimum || 0),
    Status: b.Status,
    Gambar: b.Gambar || '',
    GambarUrl: gambarUrl_(b.Gambar),
    StokSekarang: stokMap[b.KodeBarang] || 0,
    Dipesan: dipesan[String(b.KodeBarang).trim()] || 0,
    HargaPromo: Number(b.HargaPromo || 0),
    PromoMulai: b.PromoMulai ? formatDate(b.PromoMulai) : '',
    PromoSelesai: b.PromoSelesai ? formatDate(b.PromoSelesai) : '',
    Deskripsi: String(b.Deskripsi || ''),
    TampilWeb: String(b.TampilWeb || '') !== 'Tidak',
    PreOrder: String(b.PreOrder || '') !== 'Tidak',
    GambarSumber: String(b.GambarSumber || ''),
    Produk: String(b.Produk || '').trim(),
    Varian: String(b.Varian || '').trim(),
    Atribut: _bacaAtribut(b.Atribut),
    Kemasan: _bacaKemasan(b.Kemasan)
  }));
  const kodeCount = {};
  result.forEach(b => { kodeCount[b.KodeBarang] = (kodeCount[b.KodeBarang] || 0) + 1; });
  const duplicates = Object.keys(kodeCount).filter(k => kodeCount[k] > 1);
  const duplicateWarnings = duplicates.map(k =>
    'KodeBarang duplikat: ' + k + ' (' + result.filter(b => b.KodeBarang === k).map(b => b.NamaBarang).join(', ') + ')'
  );
  return { success: true, data: result, duplicateWarnings: duplicateWarnings };
}

// ----- Varian: tiap varian = satu baris Barang biasa (kode, stok, harga, foto sendiri). Kolom
// Produk & Varian hanya penanda kelompok; NamaBarang selalu nama lengkap (Produk + ' ' + Varian). -----
// Atribut = isi Varian menurut jenisnya, JSON berurutan: [["Ukuran","1 L"],["Kemasan","Pouch"]]; kosong = varian teks biasa.
// Kemasan = satuan besar, JSON: [{ nama: 'Dus', isi: 12, harga: 210000 }]; stok selalu dalam Satuan (terkecil).
const BARANG_KOLOM_VARIAN = ['Produk', 'Varian', 'Atribut', 'Kemasan'];
const MAKS_VARIAN = 60, MAKS_JENIS = 3, MAKS_KEMASAN = 3;

/** Kunci pembanding nilai varian: "1 LITER Pouch", "1L pouch" → "1l pouch". Padanan di BarangUi.html (kunciNilai). */
function _kunciNilai(teks) {
  return _rapikanNama(teks).toLowerCase()
    .replace(/(\d+(?:[.,]\d+)?)\s*(kilogram|kilo|kg|gram|gr|g|mililiter|ml|liter|ltr|lt|l)\b/g, (m, a, s) =>
      a.replace(',', '.') + (s[0] === 'k' ? 'kg' : s[0] === 'g' ? 'g' : s[0] === 'm' ? 'ml' : 'l'));
}

function _bacaAtribut(v) {
  const a = _jsonAman(v, []);
  return Array.isArray(a) && a.every(x => Array.isArray(x) && x.length === 2) ? a.map(x => [String(x[0]), String(x[1])]) : [];
}

function _bacaKemasan(v) {
  const a = _jsonAman(v, []);
  return Array.isArray(a) ? a.filter(k => k && k.nama && Number(k.isi) >= 2).map(k => ({ nama: String(k.nama), isi: Number(k.isi), harga: Number(k.harga) || 0 })) : [];
}

/** Atribut kiriman frontend → { error } atau { atribut, varian, jenis }. */
function _validasiAtribut(kiriman) {
  if (!Array.isArray(kiriman) || !kiriman.length) return { error: 'Jenis varian belum diisi' };
  if (kiriman.length > MAKS_JENIS) return { error: 'Maksimal ' + MAKS_JENIS + ' jenis varian per produk' };
  const atribut = kiriman.map(x => [_rapikanNama((x || [])[0]), _rapikanNama((x || [])[1])]);
  if (atribut.some(x => !x[0])) return { error: 'Nama jenis varian tidak boleh kosong' };
  const kosong = atribut.find(x => !x[1]);
  if (kosong) return { error: kosong[0] + ' tidak boleh kosong' };
  if (atribut.some(x => x[0].length > 30 || x[1].length > 60)) return { error: 'Nama jenis atau isi varian terlalu panjang' };
  const jenis = _kunciJenis(atribut);
  if (new Set(atribut.map(x => x[0].toLowerCase())).size !== atribut.length) return { error: 'Jenis varian tercantum dua kali' };
  return { atribut: atribut, varian: atribut.map(x => x[1]).join(' '), jenis: jenis };
}
const _kunciJenis = atribut => atribut.map(x => String(x[0]).toLowerCase()).join('|');

/** Satuan besar kiriman frontend → { error } atau { teks } (JSON untuk sheet). */
function _validasiKemasan(kiriman, satuan) {
  if (!Array.isArray(kiriman)) return { error: 'Satuan besar tidak valid' };
  if (kiriman.length > MAKS_KEMASAN) return { error: 'Maksimal ' + MAKS_KEMASAN + ' satuan besar per barang' };
  const ada = {};
  ada[_rapikanNama(satuan).toLowerCase()] = true;
  const daftar = [];
  for (const x of kiriman) {
    const nama = _rapikanNama((x || {}).nama), isi = Number((x || {}).isi), harga = Number((x || {}).harga) || 0;
    if (!nama || nama.length > 20) return { error: 'Nama satuan besar wajib diisi (maksimal 20 huruf)' };
    if (ada[nama.toLowerCase()]) return { error: 'Satuan "' + nama + '" tercantum dua kali' };
    if (!(isi >= 2) || isi > 100000 || Math.floor(isi) !== isi) return { error: 'Isi ' + nama + ' harus bilangan bulat, minimal 2' };
    if (!(harga >= 0) || !isFinite(harga)) return { error: 'Harga per ' + nama + ' tidak valid' };
    ada[nama.toLowerCase()] = true;
    daftar.push({ nama: nama, isi: isi, harga: harga });
  }
  return { teks: daftar.length ? JSON.stringify(daftar) : '' };
}

const _BULAN_RE = /^(\d+[ .\/-]?)?(jan(uari|uary)?|feb(ruari|ruary)?|mar(et|ch)?|apr(il)?|may|mei|june?|juni|july?|juli|aug(ust)?|agt|agu(stus)?|sept?|september|o[ck]t(ober)?|nov(ember)?|de[cs](ember)?)([ .\/-]?\d+)*$/i;

/** Kode yang akan diubah Sheets menjadi angka/tanggal/rumus akan memutus hubungan stok. '' = aman. */
function _kodeBermasalah(kode) {
  if (kode.length > 40) return 'Kode barang terlalu panjang (maksimal 40 huruf)';
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._\/-]*$/.test(kode)) return 'Kode barang hanya boleh berisi huruf, angka, dan tanda - . _ /';
  if (/^0\d+$/.test(kode)) return 'Kode berupa angka tidak boleh diawali 0';
  if (/^\d+([.\/-]\d+)+$/.test(kode) || /^\d+E\d+$/i.test(kode) ||
      (/\d/.test(kode) && _BULAN_RE.test(kode))) {
    return 'Kode "' + kode + '" akan dibaca sebagai tanggal atau angka oleh Google Sheet. Pakai kode lain.';
  }
  return '';
}

/**
 * Tambah satu barang, atau satu produk dengan beberapa varian sekaligus.
 * data.varian = [{ varian | atribut, kodeBarang, otomatis, hargaJual, stokMinimum }] bersama data.produk.
 * data.kemasan (opsional) = satuan besar, berlaku untuk semua baris.
 * otomatis = kode dibuat aplikasi: bila bentrok diberi akhiran -2, -3, … (kode ketikan ditolak).
 * Kode yang pernah punya stok (barangnya sudah dihapus) tidak dipakai lagi supaya riwayat tidak tercampur.
 */
function addBarang(token, data) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };

  const d = data || {}, gagal = m => ({ success: false, message: m });
  const berVarian = Array.isArray(d.varian) && d.varian.length > 0;
  const produk = berVarian ? _rapikanNama(d.produk) : '';
  const satuan = _rapikanNama(d.satuan), kategori = _rapikanNama(d.kategori) || 'Umum';
  if (berVarian && !produk) return gagal('Nama produk wajib diisi');
  if (berVarian && d.varian.length > MAKS_VARIAN) return gagal('Maksimal ' + MAKS_VARIAN + ' varian sekali simpan');
  if (!satuan) return gagal('Satuan wajib diisi');
  const daftar = (berVarian ? d.varian : [d]).map(v => {
    const o = v || {}, at = berVarian && o.atribut !== undefined ? _validasiAtribut(o.atribut) : null;
    const varian = at ? at.varian || '' : berVarian ? _rapikanNama(o.varian) : '';
    return {
      at: at, varian: varian, nama: berVarian ? _rapikanNama(produk + ' ' + varian) : _rapikanNama(o.namaBarang),
      kode: _rapikanNama(o.kodeBarang), otomatis: o.otomatis === true,
      harga: Number(o.hargaJual === undefined ? d.hargaJual : o.hargaJual) || 0,
      min: Number(o.stokMinimum === undefined ? d.stokMinimum : o.stokMinimum) || 0
    };
  });
  const kemasan = d.kemasan === undefined ? { teks: '' } : _validasiKemasan(d.kemasan, satuan);
  if (kemasan.error) return gagal(kemasan.error);
  for (const o of daftar) {
    if (o.at && o.at.error) return gagal(o.at.error);
    if (berVarian && !o.varian) return gagal('Nama varian tidak boleh kosong');
    if (!o.kode || !o.nama) return gagal('Kode, nama, dan satuan wajib diisi');
    if (o.nama.length > 120) return gagal('Nama terlalu panjang: ' + o.nama);
    if (o.harga < 0 || o.min < 0) return gagal('Harga dan stok minimum tidak boleh minus');
    let salah = _kodeBermasalah(o.kode);
    if (salah && o.otomatis) { o.kode = ('BRG-' + o.kode.replace(/[^A-Za-z0-9-]/g, '')).slice(0, 40); salah = _kodeBermasalah(o.kode); }
    if (salah) return gagal(salah);
  }

  return _denganLock(() => {
    const sheet = getSheet(SHEETS.BARANG);
    _pastikanKolom(sheet, BARANG_KOLOM_WEB.concat(BARANG_KOLOM_VARIAN));
    const values = sheet.getDataRange().getValues(), h = values[0];
    const kecil = v => String(v).trim().toLowerCase();
    const kodeAda = {}, namaAda = {}, kodeLama = {};
    values.slice(1).forEach(v => { kodeAda[kecil(v[0])] = true; namaAda[_kunciNama(v[1])] = true; });
    getAllData(SHEETS.INVENTORY_LOT).forEach(l => { kodeLama[kecil(l.KodeBarang)] = true; });

    if (berVarian) {
      const lain = _anggotaLain(values, produk, []), salah = _jenisBeda(daftar.map(o => o.at), lain);
      if (salah) return gagal(salah);
      for (const o of daftar) {
        const k = _kunciNilai(o.varian);
        if (lain.varian[k]) return gagal('Varian "' + o.varian + '" sudah ada di ' + produk);
        lain.varian[k] = true;
      }
    }
    for (const o of daftar) {
      if (namaAda[_kunciNama(o.nama)]) return gagal('Barang bernama "' + o.nama + '" sudah ada');
      namaAda[_kunciNama(o.nama)] = true;
      const dasar = o.kode;
      for (let n = 2; o.otomatis && (kodeAda[kecil(o.kode)] || kodeLama[kecil(o.kode)]); n++) o.kode = dasar.slice(0, 36) + '-' + n;
      if (kodeAda[kecil(o.kode)]) return gagal('Kode barang ' + o.kode + ' sudah dipakai');
      if (kodeLama[kecil(o.kode)]) return gagal('Kode ' + o.kode + ' pernah dipakai barang yang sudah dihapus. Pakai kode lain supaya riwayatnya tidak tercampur.');
      kodeAda[kecil(o.kode)] = true;
    }

    const sekarang = new Date();
    _appendRows(sheet, daftar.map(o => {
      const isi = {
        KodeBarang: _teksSel(o.kode), NamaBarang: _teksSel(o.nama), Kategori: _teksSel(kategori), Satuan: _teksSel(satuan),
        HargaJual: o.harga, StokMinimum: o.min, Status: 'Aktif', DibuatPada: sekarang, Deskripsi: _teksSel(d.deskripsi),
        TampilWeb: d.tampilWeb === false ? 'Tidak' : '', PreOrder: d.preOrder === false ? 'Tidak' : '',
        Produk: _teksSel(produk), Varian: _teksSel(o.varian),
        Atribut: o.at ? _teksSel(JSON.stringify(o.at.atribut)) : '', Kemasan: _teksSel(kemasan.teks)
      };
      return h.map(k => isi[k] === undefined ? '' : isi[k]);
    }), values.length + 1);
    _buangKonfigPoin();  // kategori barang dipakai aturan promo; toko online ikut disegarkan
    logActivity(auth.user.username, 'ADD_BARANG', daftar.map(o => o.kode + ' - ' + o.nama).join('; ').slice(0, 500));
    return {
      success: true, kode: daftar.map(o => o.kode),
      message: berVarian ? daftar.length + ' varian ' + produk + ' ditambahkan' : 'Barang berhasil ditambahkan'
    };
  });
}

/** Anggota produk lain (baris di luar `kecuali`): { varian: {kunci: true}, jenis: [kunciJenis] }. */
function _anggotaLain(values, produk, kecuali) {
  const h = values[0], iP = h.indexOf('Produk'), iV = h.indexOf('Varian'), iA = h.indexOf('Atribut');
  const kunci = _kunciNama(produk), hasil = { varian: {}, jenis: [] };
  if (iP < 0 || !kunci) return hasil;
  values.forEach((v, i) => {
    if (!i || kecuali.indexOf(i) !== -1 || _kunciNama(v[iP]) !== kunci || !_rapikanNama(v[iV])) return;
    hasil.varian[_kunciNilai(v[iV])] = true;
    hasil.jenis.push(iA < 0 ? '' : _kunciJenis(_bacaAtribut(v[iA])));
  });
  return hasil;
}

/** Semua varian satu produk harus memakai jenis yang sama dengan urutan yang sama. '' = seragam. */
function _jenisBeda(baru, lain) {
  const jenis = baru.map(a => a ? a.jenis : '');
  if (!jenis.some(Boolean)) return '';  // varian teks biasa (termasuk dari halaman versi lama)
  return jenis.concat(lain.jenis).some(j => j !== jenis[0])
    ? 'Jenis varian harus sama untuk semua varian produk ini. Samakan dulu lewat tombol ✎ di baris produknya.' : '';
}

/**
 * Kelompokkan barang menjadi satu produk, ganti nama/kategori/satuan produk, atau lepas varian.
 * data = { produk, kategori?, satuan?, anggota: [{ kode, varian | atribut }], lepas: [kode] }
 * Hanya mengubah nama & penanda; kode, stok, harga, dan riwayat transaksi tidak tersentuh.
 */
function aturProduk(token, data) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  const d = data || {}, gagal = m => ({ success: false, message: m });
  const produk = _rapikanNama(d.produk), kunci = _kunciNama(produk);
  const anggota = (Array.isArray(d.anggota) ? d.anggota : []).map(a => {
    const at = (a || {}).atribut !== undefined ? _validasiAtribut(a.atribut) : null;
    return { kode: String((a || {}).kode).trim(), at: at, varian: at ? at.varian || '' : _rapikanNama((a || {}).varian) };
  });
  const lepas = (Array.isArray(d.lepas) ? d.lepas : []).map(k => String(k).trim());
  if (!anggota.length && !lepas.length) return gagal('Pilih barangnya dulu');
  if (anggota.length > MAKS_VARIAN) return gagal('Maksimal ' + MAKS_VARIAN + ' varian per produk');
  if (anggota.length && !kunci) return gagal('Nama produk wajib diisi');
  const salahAt = anggota.find(a => a.at && a.at.error);
  if (salahAt) return gagal(salahAt.kode + ': ' + salahAt.at.error);
  if (anggota.some(a => !a.varian)) return gagal('Nama varian tidak boleh kosong');
  if (anggota.some(a => (produk + ' ' + a.varian).length > 120)) return gagal('Nama produk dan varian terlalu panjang');

  return _denganLock(() => {
    const sheet = getSheet(SHEETS.BARANG);
    _pastikanKolom(sheet, BARANG_KOLOM_VARIAN);
    const values = sheet.getDataRange().getValues(), h = values[0], kol = k => h.indexOf(k);
    const baris = {};
    for (let i = values.length - 1; i > 0; i--) baris[String(values[i][0]).trim()] = i;
    const semua = anggota.map(a => a.kode).concat(lepas);
    const hilang = semua.find(k => !baris[k]);
    if (hilang !== undefined) return gagal('Barang ' + hilang + ' tidak ditemukan. Muat ulang halaman.');
    if (new Set(semua).size !== semua.length) return gagal('Ada barang yang dipilih dua kali');

    // Nama varian & nama lengkap harus unik, termasuk terhadap barang yang tidak ikut diubah
    const ikut = {}, namaAda = {};
    anggota.forEach(a => { ikut[baris[a.kode]] = true; });
    values.forEach((v, i) => {
      if (!i || ikut[i]) return;
      namaAda[_kunciNama(v[kol('NamaBarang')])] = true;
    });
    const lain = _anggotaLain(values, produk, semua.map(k => baris[k])), varianAda = lain.varian;
    const beda = _jenisBeda(anggota.map(a => a.at), lain);
    if (beda) return gagal(beda);
    for (const a of anggota) {
      const kv = _kunciNilai(a.varian), kn = _kunciNama(produk + ' ' + a.varian);
      if (varianAda[kv]) return gagal('Varian "' + a.varian + '" tercantum dua kali di ' + produk);
      if (namaAda[kn]) return gagal('Barang bernama "' + produk + ' ' + a.varian + '" sudah ada');
      varianAda[kv] = namaAda[kn] = true;
    }

    const tulis = (kode, isi) => Object.keys(isi).forEach(k => sheet.getRange(baris[kode] + 1, kol(k) + 1).setValue(isi[k]));
    const kategori = _rapikanNama(d.kategori), satuan = _rapikanNama(d.satuan);
    anggota.forEach(a => tulis(a.kode, Object.assign(
      { NamaBarang: _teksSel(produk + ' ' + a.varian), Produk: _teksSel(produk), Varian: _teksSel(a.varian),
        Atribut: a.at ? _teksSel(JSON.stringify(a.at.atribut)) : '' },
      kategori ? { Kategori: _teksSel(kategori) } : {}, satuan ? { Satuan: _teksSel(satuan) } : {})));
    lepas.forEach(k => tulis(k, { Produk: '', Varian: '', Atribut: '' }));
    _buangKonfigPoin();
    logActivity(auth.user.username, 'ATUR_PRODUK', (produk + ': ' + anggota.map(a => a.kode).join(', ') + (lepas.length ? ' | dilepas: ' + lepas.join(', ') : '')).slice(0, 500));
    return { success: true, message: anggota.length ? produk + ': ' + anggota.length + ' varian tersimpan' : 'Varian dilepas dari kelompoknya' };
  });
}

function updateBarang(token, kodeBarang, data) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };

  const at = data.atribut !== undefined ? _validasiAtribut(data.atribut) : null;
  if (at && at.error) return { success: false, message: at.error };
  const kemasan = data.kemasan === undefined ? null : _validasiKemasan(data.kemasan, data.satuan);
  if (kemasan && kemasan.error) return { success: false, message: kemasan.error };

  const sheet = getSheet(SHEETS.BARANG);
  if (data.deskripsi !== undefined) _pastikanKolom(sheet, BARANG_KOLOM_WEB);
  if (at || kemasan) _pastikanKolom(sheet, BARANG_KOLOM_VARIAN);
  const values = sheet.getDataRange().getValues();
  const headers = values[0];

  for (let i = 1; i < values.length; i++) {
    if (String(values[i][0]) === String(kodeBarang)) {
      // Anggota produk: nama lengkap disusun dari produk + varian
      const iProduk = headers.indexOf('Produk'), produk = iProduk < 0 ? '' : _rapikanNama(values[i][iProduk]);
      let nama = data.namaBarang, tanda = {};
      if (produk) {
        // Halaman versi lama tidak mengirim varian: ambil dari sisa nama, atau lepas dari produk
        const baru = _rapikanNama(nama), depan = produk.toLowerCase() + ' ';
        const varian = at ? at.varian : data.varian !== undefined ? _rapikanNama(data.varian) : baru.toLowerCase().indexOf(depan) === 0 ? baru.slice(depan.length) : '';
        if (data.varian !== undefined && !varian) return { success: false, message: 'Nama varian tidak boleh kosong' };
        const kunciBaru = _kunciNilai(varian), sama = kunciBaru === _kunciNilai(values[i][headers.indexOf('Varian')]);
        if (varian) {
          nama = produk + ' ' + varian;
          const lain = _anggotaLain(values, produk, [i]), beda = _jenisBeda([at], lain);
          if (beda) return { success: false, message: beda };
          if (!sama && lain.varian[kunciBaru]) return { success: false, message: 'Varian "' + varian + '" sudah ada di ' + produk };
        }
        tanda = { Produk: varian ? undefined : '', Varian: _teksSel(varian),
          Atribut: at ? _teksSel(JSON.stringify(at.atribut)) : sama ? undefined : '' };
      }
      if (!_rapikanNama(nama)) return { success: false, message: 'Nama barang wajib diisi' };
      if (_kunciNama(nama) !== _kunciNama(values[i][1]) && values.some((v, n) => n > 0 && n !== i && _kunciNama(v[1]) === _kunciNama(nama))) {
        return { success: false, message: 'Barang bernama "' + _rapikanNama(nama) + '" sudah ada' };
      }
      const updates = {
        NamaBarang: _teksSel(_rapikanNama(nama)),
        Produk: tanda.Produk,
        Varian: tanda.Varian,
        Atribut: tanda.Atribut,
        Kemasan: kemasan ? _teksSel(kemasan.teks) : undefined,
        Kategori: data.kategori,
        Satuan: data.satuan,
        HargaJual: Number(data.hargaJual) || 0,
        StokMinimum: Number(data.stokMinimum) || 0,
        Status: data.status || 'Aktif',
        Deskripsi: data.deskripsi === undefined ? undefined : _teksSel(data.deskripsi),
        TampilWeb: data.tampilWeb === undefined ? undefined : (data.tampilWeb ? '' : 'Tidak'),
        PreOrder: data.preOrder === undefined ? undefined : (data.preOrder ? '' : 'Tidak')
      };
      Object.keys(updates).forEach(key => {
        const idx = headers.indexOf(key);
        if (idx >= 0 && updates[key] !== undefined) {
          sheet.getRange(i + 1, idx + 1).setValue(updates[key]);
        }
      });
      // Satuan besar bisa diterapkan juga ke varian lain dari produk yang sama
      const untuk = kemasan && Array.isArray(data.kemasanUntuk) ? data.kemasanUntuk.map(k => String(k).trim()) : [];
      const iP = headers.indexOf('Produk'), kP = iP < 0 ? '' : _kunciNama(values[i][iP]);
      if (untuk.length && kP) values.forEach((v, n) => {
        if (n && n !== i && _kunciNama(v[iP]) === kP && untuk.indexOf(String(v[0]).trim()) !== -1) {
          sheet.getRange(n + 1, headers.indexOf('Kemasan') + 1).setValue(_teksSel(kemasan.teks));
        }
      });
      _buangKonfigPoin();
      logActivity(auth.user.username, 'UPDATE_BARANG', kodeBarang);
      return { success: true, message: 'Barang berhasil diupdate' };
    }
  }
  return { success: false, message: 'Barang tidak ditemukan' };
}

function deleteBarang(token, kodeBarang) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };

  // Cek apakah masih ada stok
  const lots = getActiveLots();
  const totalStok = lots
    .filter(l => String(l.KodeBarang).trim() === String(kodeBarang).trim())
    .reduce((s, l) => s + Number(l.SisaQty || 0), 0);
  if (totalStok > 0) {
    return { success: false, message: 'Tidak bisa hapus, masih ada stok ' + totalStok };
  }

  const sheet = getSheet(SHEETS.BARANG);
  const values = sheet.getDataRange().getValues();
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][0]) === String(kodeBarang)) {
      const gIdx = values[0].indexOf('Gambar');
      if (gIdx >= 0 && values[i][gIdx]) trashGambarFile_(values[i][gIdx]);
      sheet.deleteRow(i + 1);
      logActivity(auth.user.username, 'DELETE_BARANG', kodeBarang);
      return { success: true, message: 'Barang berhasil dihapus' };
    }
  }
  return { success: false, message: 'Barang tidak ditemukan' };
}

// ====== GAMBAR PRODUK & FOTO USER (Google Drive) ======
const PRODUK_FOLDER_NAME = 'FazaMart-Produk';
const USER_FOLDER_NAME = 'FazaMart-User';

function getOrCreateFolder_(name) {
  const it = DriveApp.getFoldersByName(name);
  return it.hasNext() ? it.next() : DriveApp.createFolder(name);
}

function validateImageUpload_(base64Data, mimeType) {
  if (['image/jpeg', 'image/png', 'image/webp'].indexOf(mimeType) < 0) {
    return 'Format gambar harus JPEG, PNG, atau WebP';
  }
  if (!base64Data || base64Data.length > 400000) return 'Ukuran gambar terlalu besar';
  return '';
}

function imageExt_(mimeType) {
  return mimeType === 'image/png' ? '.png' : (mimeType === 'image/webp' ? '.webp' : '.jpg');
}

// URL thumbnail dibuat di server: string URL di JavaScript.html sempat membuat
// halaman web app gagal dimuat (SyntaxError di sandbox HtmlService).
function gambarUrl_(id, lebar) {
  return id ? 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(String(id)) + '&sz=w' + (lebar || 200) : '';
}

function trashGambarFile_(fileId) {
  try { DriveApp.getFileById(String(fileId)).setTrashed(true); } catch (e) { /* best-effort */ }
}

/**
 * Upload foto produk (base64 JPEG/PNG/WebP, sudah dikecilkan di browser).
 * Menyimpan ID file Drive ke kolom Gambar di sheet Barang.
 */
function uploadGambarBarang(token, kodeBarang, base64Data, mimeType, sumber) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };

  const invalid = validateImageUpload_(base64Data, mimeType);
  if (invalid) return { success: false, message: invalid };

  // Sumber hanya untuk foto dari Open Food Facts (lisensinya wajib mencantumkan asal).
  const asal = String(sumber || '');
  if (asal && !/^https:\/\/world\.openfoodfacts\.org\/product\/\d+$/.test(asal)) {
    return { success: false, message: 'Sumber foto tidak dikenali' };
  }

  const sheet = getSheet(SHEETS.BARANG);
  _pastikanKolom(sheet, ['GambarSumber']);
  const values = sheet.getDataRange().getValues();
  const headers = values[0];
  const gIdx = headers.indexOf('Gambar');
  if (gIdx < 0) return { success: false, message: 'Kolom Gambar belum ada. Jalankan initialSetup() terlebih dahulu.' };

  for (let i = 1; i < values.length; i++) {
    if (String(values[i][0]) !== String(kodeBarang)) continue;

    const blob = Utilities.newBlob(Utilities.base64Decode(base64Data), mimeType, kodeBarang + imageExt_(mimeType));
    const file = getOrCreateFolder_(PRODUK_FOLDER_NAME).createFile(blob);
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

    const oldId = values[i][gIdx];
    sheet.getRange(i + 1, gIdx + 1).setValue(file.getId());
    sheet.getRange(i + 1, headers.indexOf('GambarSumber') + 1).setValue(asal);
    if (oldId) trashGambarFile_(oldId);
    _buangToko();

    logActivity(auth.user.username, 'UPLOAD_GAMBAR_BARANG', kodeBarang);
    return { success: true, message: 'Foto produk tersimpan', id: file.getId() };
  }
  return { success: false, message: 'Barang tidak ditemukan' };
}

function hapusGambarBarang(token, kodeBarang) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };

  const sheet = getSheet(SHEETS.BARANG);
  const values = sheet.getDataRange().getValues();
  const gIdx = values[0].indexOf('Gambar');
  if (gIdx < 0) return { success: false, message: 'Kolom Gambar belum ada' };
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][0]) === String(kodeBarang)) {
      if (values[i][gIdx]) trashGambarFile_(values[i][gIdx]);
      sheet.getRange(i + 1, gIdx + 1).setValue('');
      const sIdx = values[0].indexOf('GambarSumber');
      if (sIdx >= 0) sheet.getRange(i + 1, sIdx + 1).setValue('');
      _buangToko();
      logActivity(auth.user.username, 'HAPUS_GAMBAR_BARANG', kodeBarang);
      return { success: true, message: 'Foto produk dihapus' };
    }
  }
  return { success: false, message: 'Barang tidak ditemukan' };
}

/** Cari baris user yang sedang login di sheet Users. */
function findUserRow_(username) {
  const sheet = getSheet(SHEETS.USERS);
  const values = sheet.getDataRange().getValues();
  const headers = values[0];
  const uIdx = headers.indexOf('Username');
  const fIdx = headers.indexOf('Foto');
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][uIdx]).toLowerCase() === String(username).toLowerCase()) {
      return { sheet: sheet, row: i + 1, fIdx: fIdx, foto: fIdx >= 0 ? values[i][fIdx] : '', nama: String(values[i][headers.indexOf('NamaLengkap')] || '') };
    }
  }
  return { sheet: sheet, row: -1, fIdx: fIdx, foto: '' };
}

function getMyFoto(token) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  const u = findUserRow_(auth.user.username);
  return { success: true, fotoUrl: gambarUrl_(u.foto) };
}

/** Upload foto profil user yang sedang login (base64, sudah dikecilkan di browser). */
function uploadFotoProfil(token, base64Data, mimeType) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  if (!base64Data) return { success: false, message: 'Foto kosong' };
  return _simpanFotoUser(auth.user.username, auth.user.username, base64Data, mimeType);
}

function hapusFotoProfil(token) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  return _simpanFotoUser(auth.user.username, auth.user.username, '');
}

/** Jalankan SEKALI dari editor Apps Script untuk menyetujui izin Drive. */
function authorizeDrive() {
  getOrCreateFolder_(PRODUK_FOLDER_NAME);
  Logger.log('Izin Drive OK. Folder: ' + PRODUK_FOLDER_NAME);
}

// ====== PEMBELIAN ======
function addPembelian(token, data) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };

  const { tanggal, supplier, items, biayaLain, totalBayar, metodeBayar, catatan } = data;
  const errItem = _validasiItems(items, 'hargaBeli') || _validasiNominal({ 'Biaya lain': biayaLain, 'Total bayar': totalBayar });
  if (errItem) return { success: false, message: errItem };

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);

    const headerSheet = getSheet(SHEETS.PEMBELIAN);
    const cid = _idDariKlien(data, 'PB');
    const lama = _hasilSebelumnya(auth.user.username, cid, data, headerSheet, 'idPembelian');
    if (lama) return lama;

    // Hitung total - gunakan subTotal dari frontend kalau ada untuk presisi
    const subtotal = items.reduce((s, it) => s + _subTotalItem(it, 'hargaBeli'), 0);
    const biaya = Number(biayaLain) || 0;
    const total = subtotal + biaya;
    const bayar = Number(totalBayar) || 0;
    const sisa = total - bayar;

    const idPembelian = cid || ('PB-' + Utilities.formatDate(new Date(), 'Asia/Makassar', 'yyyyMMdd-HHmmss') + '-' + _rnd3());
    const tgl = tanggal ? new Date(tanggal) : new Date();
    const dibuatPada = new Date();

    // Semua baris tujuan dihitung SEBELUM ada tulisan → tulisan ter-buffer dan dikirim sekali
    const detailSheet = getSheet(SHEETS.PEMBELIAN_DETAIL);
    const lotSheet = getSheet(SHEETS.INVENTORY_LOT);
    const hpSheet = getSheet(SHEETS.HUTANG_PIUTANG);
    const headerStart = headerSheet.getLastRow() + 1;
    const detailStart = detailSheet.getLastRow() + 1;
    const lotStart = lotSheet.getLastRow() + 1;
    const hpStart = sisa > 0 ? hpSheet.getLastRow() + 1 : 0;
    const kolSatuan = _kolomSatuan(detailSheet, items);

    // Header pembelian (dengan kolom status soft-delete) — urutan kolom = Setup.gs → Pembelian
    const header = {
      IDPembelian: idPembelian, Tanggal: tgl, Supplier: supplier || '', Subtotal: subtotal,
      BiayaLain: biaya, Total: total, TotalBayar: bayar, SisaTagihan: sisa,
      StatusBayar: sisa > 0 ? 'Belum Lunas' : 'Lunas', MetodeBayar: metodeBayar || 'Tunai',
      Catatan: catatan || '', DibuatOleh: auth.user.username, DibuatPada: dibuatPada,
      StatusRecord: 'Aktif', DiubahOleh: '', DiubahPada: '', DihapusOleh: '', DihapusPada: ''
    };
    _appendRows(headerSheet, [[
      header.IDPembelian, header.Tanggal, header.Supplier, header.Subtotal, header.BiayaLain,
      header.Total, header.TotalBayar, header.SisaTagihan, header.StatusBayar, header.MetodeBayar,
      header.Catatan, header.DibuatOleh, header.DibuatPada, 'Aktif', '', '', '', ''
    ]], headerStart);

    // Detail + Inventory Lot — ditulis sekaligus (1 round-trip per sheet, bukan per item)
    const lotStamp = Utilities.formatDate(new Date(), 'Asia/Makassar', 'yyyyMMddHHmmss');
    const detailRows = [], lotRows = [];
    items.forEach((it, idx) => {
      const subTotalItem = _subTotalItem(it, 'hargaBeli');
      detailRows.push(_denganSatuan([
        idPembelian, idx + 1, it.kodeBarang, it.namaBarang,
        Number(it.qty), Number(it.hargaBeli), subTotalItem
      ], it, kolSatuan));
      // Lot baru untuk FIFO
      const idLot = 'LOT-' + lotStamp + '-' + _rnd3() + '-' + idx;
      lotRows.push([
        idLot, it.kodeBarang, it.namaBarang, tgl,
        Number(it.qty), Number(it.qty), Number(it.hargaBeli), idPembelian, 'Aktif'
      ]);
    });
    _appendRows(detailSheet, detailRows, detailStart);
    _appendRows(lotSheet, lotRows, lotStart);

    // Hutang ke supplier jika belum lunas
    if (sisa > 0) {
      _appendRows(hpSheet, [[
        'HT-' + idPembelian, 'Hutang', tgl, supplier || '-', idPembelian,
        total, bayar, sisa, 'Belum Lunas', '', auth.user.username, new Date()
      ]], hpStart);
    }

    logActivity(auth.user.username, 'ADD_PEMBELIAN', idPembelian + ' Total: ' + total);
    // Baris baru dikirim balik → frontend memperbarui daftar tanpa getPembelian
    const hasil = { success: true, message: 'Pembelian berhasil dicatat', idPembelian: idPembelian, row: _barisPembelian(header) };
    _ingatHasil(auth.user.username, cid, hasil, hasil);
    return hasil;
  } catch (err) {
    return { success: false, message: 'Error: ' + err.message };
  } finally {
    lock.releaseLock();
  }
}

function getPembelian(token, filterDari, filterSampai, showDeleted) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };

  let data = getAllData(SHEETS.PEMBELIAN);
  // Filter soft-delete: default hanya tampilkan 'Aktif'
  data = data.filter(d => {
    const status = String(d.StatusRecord || 'Aktif');
    if (showDeleted) return true;
    return status === 'Aktif';
  });
  if (filterDari || filterSampai) {
    data = data.filter(d => _inRangeStr(d.Tanggal, filterDari, filterSampai));
  }
  // Sort terbaru dulu
  data.sort((a, b) => new Date(b.Tanggal) - new Date(a.Tanggal));
  data = data.map(_barisPembelian);
  return { success: true, data: data };
}

/** Satu baris daftar Pembelian (bentuk elemen getPembelian().data). Dipakai juga oleh addPembelian. */
function _barisPembelian(d) {
  return {
    ...d,
    Tanggal: formatDate(d.Tanggal),
    DibuatPada: formatDateTime(d.DibuatPada),
    DiubahPada: d.DiubahPada ? formatDateTime(d.DiubahPada) : '',
    DihapusPada: d.DihapusPada ? formatDateTime(d.DihapusPada) : '',
    StatusRecord: String(d.StatusRecord || 'Aktif')
  };
}

function getPembelianDetail(token, idPembelian) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };

  try {
    const id = String(idPembelian || '').trim();
    const allHeaders = getAllData(SHEETS.PEMBELIAN);
    const header = allHeaders.find(p => String(p.IDPembelian).trim() === id);
    if (!header) return { success: false, message: 'Pembelian tidak ditemukan: ' + id };
    const allDetail = getAllData(SHEETS.PEMBELIAN_DETAIL);
    const detail = allDetail.filter(d => String(d.IDPembelian).trim() === id);

    // Normalisasi semua field agar aman dipindah ke client
    const safeHeader = {
      IDPembelian: String(header.IDPembelian || ''),
      Tanggal: formatDate(header.Tanggal),
      Supplier: String(header.Supplier || ''),
      Subtotal: Number(header.Subtotal || 0),
      BiayaLain: Number(header.BiayaLain || 0),
      Total: Number(header.Total || 0),
      TotalBayar: Number(header.TotalBayar || 0),
      SisaTagihan: Number(header.SisaTagihan || 0),
      StatusBayar: String(header.StatusBayar || ''),
      MetodeBayar: String(header.MetodeBayar || ''),
      Catatan: String(header.Catatan || ''),
      DibuatOleh: String(header.DibuatOleh || ''),
      DibuatPada: formatDateTime(header.DibuatPada)
    };
    const safeDetail = detail.map(d => ({
      IDPembelian: String(d.IDPembelian || ''),
      NoUrut: Number(d.NoUrut || 0),
      KodeBarang: String(d.KodeBarang || ''),
      NamaBarang: String(d.NamaBarang || ''),
      Qty: Number(d.Qty || 0),
      HargaBeli: Number(d.HargaBeli || 0),
      SubTotal: Number(d.SubTotal || 0),
      SatuanNama: String(d.SatuanNama || ''),
      SatuanIsi: Number(d.SatuanIsi || 0)
    }));
    return { success: true, header: safeHeader, detail: safeDetail };
  } catch (e) {
    return { success: false, message: 'Error ambil detail pembelian: ' + (e && e.message ? e.message : e) };
  }
}

// ====== PENJUALAN (FIFO) ======
/**
 * Alokasi FIFO untuk daftar item penjualan. Sheet lot dibaca sekali, alokasi di memori.
 * Stok divalidasi AGREGAT per barang (barang sama di beberapa baris dijumlah).
 * Return { error } bila stok kurang, atau
 *   { items: [{...it, subTotalItem, hpp, lotsUsed}], tulis() } — tulis() menyimpan SisaQty lot yang berubah.
 * Tidak menulis apa pun sebelum tulis() dipanggil.
 */
function _alokasiFifo(items) {
  const EPS = 1e-9;
  const lotSheet = getSheet(SHEETS.INVENTORY_LOT);
  const lotData = lotSheet.getDataRange().getValues();
  const h = lotData[0];
  const iId = h.indexOf('IDLot'), iKode = h.indexOf('KodeBarang'), iTgl = h.indexOf('Tanggal');
  const iSisa = h.indexOf('SisaQty'), iHarga = h.indexOf('HargaBeli'), iSt = h.indexOf('Status');

  // Baris lot aktif per barang, urut tanggal (FIFO); bila tanggal sama, urut baris
  const lotsPerKode = {};
  for (let r = 1; r < lotData.length; r++) {
    const st = iSt !== -1 ? String(lotData[r][iSt] || 'Aktif') : 'Aktif';
    if (st !== 'Aktif' || !(Number(lotData[r][iSisa]) > 0)) continue;
    const k = String(lotData[r][iKode]).trim();
    (lotsPerKode[k] = lotsPerKode[k] || []).push(r);
  }
  Object.keys(lotsPerKode).forEach(k => lotsPerKode[k].sort((a, b) =>
    (new Date(lotData[a][iTgl]) - new Date(lotData[b][iTgl])) || (a - b)));

  const diminta = {}, nama = {};
  items.forEach(it => {
    const k = String(it.kodeBarang).trim();
    diminta[k] = (diminta[k] || 0) + Number(it.qty);
    nama[k] = it.namaBarang || k;
  });
  for (const k in diminta) {
    const tersedia = (lotsPerKode[k] || []).reduce((s, r) => s + Number(lotData[r][iSisa]), 0);
    if (tersedia + EPS < diminta[k]) {
      return { error: 'Stok tidak cukup untuk ' + nama[k] + '. Tersedia: ' + tersedia + ', diminta: ' + diminta[k] };
    }
  }

  const changed = {};
  const hasil = items.map(it => {
    let sisa = Number(it.qty), hpp = 0;
    const used = [];
    for (const r of (lotsPerKode[String(it.kodeBarang).trim()] || [])) {
      if (sisa <= EPS) break;
      const ada = Number(lotData[r][iSisa]);
      if (ada <= EPS) continue;
      const ambil = Math.min(ada, sisa);
      hpp += ambil * Number(lotData[r][iHarga]);
      sisa -= ambil;
      const baru = ada - ambil;
      lotData[r][iSisa] = Math.abs(baru) < EPS ? 0 : baru;
      changed[r] = true;
      used.push(lotData[r][iId] + ':' + ambil);
    }
    return Object.assign({}, it, { subTotalItem: _subTotalItem(it, 'hargaJual'), hpp: hpp, lotsUsed: used.join(',') });
  });

  // Stok tersisa per barang yang terjual (Σ SisaQty lot aktif setelah alokasi) — dikirim ke frontend
  // supaya stok di form langsung benar tanpa panggil getBarang lagi.
  const stokBaru = {};
  for (const k in diminta) {
    const s = (lotsPerKode[k] || []).reduce((t, r) => t + Number(lotData[r][iSisa]), 0);
    stokBaru[k] = Math.abs(s) < EPS ? 0 : s;
  }

  return {
    items: hasil,
    stokBaru: stokBaru,
    // Satu blok setValues kolom SisaQty dari lot terkecil s.d. terbesar yang berubah (1 round-trip,
    // bukan setValue per lot). Baris di antaranya ditulis ulang dengan nilai yang dibaca di bawah
    // lock yang sama, jadi tidak berubah. Bila blok terlalu renggang, kembali tulis per sel.
    tulis: function() {
      const rows = Object.keys(changed).map(Number).sort((a, b) => a - b);
      if (!rows.length) return;
      const first = rows[0], last = rows[rows.length - 1];
      if (last - first + 1 <= Math.max(50, rows.length * 20)) {
        const block = [];
        for (let r = first; r <= last; r++) block.push([lotData[r][iSisa]]);
        lotSheet.getRange(first + 1, iSisa + 1, block.length, 1).setValues(block);
      } else {
        rows.forEach(r => lotSheet.getRange(r + 1, iSisa + 1).setValue(lotData[r][iSisa]));
      }
    }
  };
}

function addPenjualan(token, data) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };

  const { tanggal, pelanggan, items, diskon, biayaLain, totalBayar, metodeBayar, catatan } = data;
  // Tanpa baca sheet Barang: kode tak dikenal pasti tidak punya lot aktif → ditolak _alokasiFifo
  const errItem = _validasiItems(items, 'hargaJual', { cekKode: false }) ||
    _validasiNominal({ 'Diskon': diskon, 'Biaya lain': biayaLain, 'Total bayar': totalBayar });
  if (errItem) return { success: false, message: errItem };

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);

    const headerSheet = getSheet(SHEETS.PENJUALAN);
    const cid = _idDariKlien(data, 'PJ');
    const lama = _hasilSebelumnya(auth.user.username, cid, data, headerSheet, 'idPenjualan');
    if (lama) return lama;
    // Menyelesaikan pesanan toko online: satu pesanan hanya boleh menjadi satu transaksi
    const order = data.idOrder ? _orderUntukJual(data.idOrder, data.sisaPre) : null;
    if (order && order.error) return { success: false, message: order.error };

    // Baris tujuan dihitung SEBELUM ada tulisan: getLastRow setelah appendRow akan memaksa
    // flush di tengah proses. Dengan ini semua tulisan ter-buffer dan dikirim sekali di akhir.
    const detailSheet = getSheet(SHEETS.PENJUALAN_DETAIL);
    const hpSheet = getSheet(SHEETS.HUTANG_PIUTANG);
    const kolSatuan = _kolomSatuan(detailSheet, items);
    const detailStartRow = detailSheet.getLastRow() + 1;
    const headerStartRow = headerSheet.getLastRow() + 1;
    const hpStartRow = hpSheet.getLastRow() + 1;

    // Validasi stok (agregat per barang) + hitung HPP via FIFO, semuanya di memori
    const fifo = _alokasiFifo(items);
    if (fifo.error) return { success: false, message: fifo.error };
    const itemsWithHPP = fifo.items;
    const subtotal = itemsWithHPP.reduce((s, it) => s + it.subTotalItem, 0);
    const totalHPP = itemsWithHPP.reduce((s, it) => s + it.hpp, 0);
    // Poin member: dihitung & diperiksa di sini (nilai dari frontend hanya perkiraan)
    const konfig = _konfigPoin();
    const pakai = _pakaiPoin(data, konfig, '');
    if (pakai.error) return { success: false, message: pakai.error };
    // Kolom Diskon sudah termasuk potongan poin → semua rumus laporan tidak berubah
    const dsk = (Number(diskon) || 0) + pakai.diskon;
    if (dsk > subtotal + (Number(biayaLain) || 0)) {
      return { success: false, message: 'Diskon melebihi total penjualan' };
    }

    const biaya = Number(biayaLain) || 0;
    const total = subtotal - dsk + biaya;
    const bayar = Number(totalBayar) || 0;
    const sisaTagihan = total - bayar;
    const labaKotor = total - totalHPP;  // setelah diskon & biaya

    const idPenjualan = cid || ('PJ-' + Utilities.formatDate(new Date(), 'Asia/Makassar', 'yyyyMMdd-HHmmss') + '-' + _rnd3());
    const tgl = tanggal ? new Date(tanggal) : new Date();
    const dibuatPada = new Date();
    const dapat = _dapatPoin(data, konfig, tgl, sisaTagihan, pakai.poin);

    // Header (dengan kolom status soft-delete) — urutan kolom = Setup.gs → Penjualan
    const header = {
      IDPenjualan: idPenjualan, Tanggal: tgl, Pelanggan: pelanggan || 'Umum',
      Subtotal: subtotal, Diskon: dsk, BiayaLain: biaya, Total: total,
      TotalHPP: totalHPP, LabaKotor: labaKotor, TotalBayar: bayar, SisaTagihan: sisaTagihan,
      StatusBayar: sisaTagihan > 0 ? 'Belum Lunas' : 'Lunas',
      MetodeBayar: metodeBayar || 'Tunai', Catatan: catatan || '',
      DibuatOleh: auth.user.username, DibuatPada: dibuatPada,
      StatusRecord: 'Aktif', DiubahOleh: '', DiubahPada: '', DihapusOleh: '', DihapusPada: '',
      Poin: dapat.poin, PoinRinci: _teksRinci(dapat.rinci), PoinDipakai: pakai.poin, DiskonPoin: pakai.diskon
    };
    const barisHeader = [
      header.IDPenjualan, header.Tanggal, header.Pelanggan, header.Subtotal, header.Diskon,
      header.BiayaLain, header.Total, header.TotalHPP, header.LabaKotor, header.TotalBayar,
      header.SisaTagihan, header.StatusBayar, header.MetodeBayar, header.Catatan,
      header.DibuatOleh, header.DibuatPada, 'Aktif', '', '', '', ''
    ];
    // Kolom poin baru ada setelah fitur poin dipakai; letaknya mengikuti judul kolom
    if (konfig.kolom) {
      const lebar = Math.max.apply(null, Object.keys(konfig.kolom).map(k => konfig.kolom[k])) + 1;
      while (barisHeader.length < lebar) barisHeader.push('');
      Object.keys(konfig.kolom).forEach(k => { barisHeader[konfig.kolom[k]] = k === 'PoinRinci' ? _teksSel(header[k]) : header[k]; });
    }
    _appendRows(headerSheet, [barisHeader], headerStartRow);

    // Detail — ditulis sekaligus (1 round-trip) — urutan kolom = Setup.gs → PenjualanDetail
    const detail = itemsWithHPP.map((it, idx) => ({
      IDPenjualan: idPenjualan, NoUrut: idx + 1, KodeBarang: it.kodeBarang, NamaBarang: it.namaBarang,
      Qty: Number(it.qty), HargaJual: Number(it.hargaJual), SubTotal: it.subTotalItem,
      HPP: it.hpp, Laba: it.subTotalItem - it.hpp, LotsUsed: it.lotsUsed,
      SatuanNama: it.satuanIsi ? _rapikanNama(it.satuanNama) : '', SatuanIsi: Number(it.satuanIsi) || 0
    }));
    _appendRows(detailSheet, detail.map((d, i) => _denganSatuan([
      d.IDPenjualan, d.NoUrut, d.KodeBarang, d.NamaBarang, d.Qty, d.HargaJual,
      d.SubTotal, d.HPP, d.Laba, d.LotsUsed
    ], itemsWithHPP[i], kolSatuan)), detailStartRow);

    // Update lot (FIFO)
    fifo.tulis();

    // Piutang jika belum lunas
    if (sisaTagihan > 0) {
      _appendRows(hpSheet, [[
        'PT-' + idPenjualan, 'Piutang', tgl, pelanggan || 'Umum', idPenjualan,
        total, bayar, sisaTagihan, 'Belum Lunas', '', auth.user.username, new Date()
      ]], hpStartRow);
    }

    if (order) order.selesai(header, detail, auth.user.username);

    logActivity(auth.user.username, 'ADD_PENJUALAN',
      idPenjualan + ' Total: ' + total + ' Laba: ' + labaKotor);
    // Semua yang dibutuhkan UI sesudah simpan ikut dikirim di sini (dibangun dari nilai yang baru
    // ditulis, tanpa baca ulang): resi tampil tanpa getPenjualanDetail, baris baru langsung masuk
    // daftar tanpa menunggu getPenjualan, stok form diperbarui tanpa getBarang.
    const hasil = {
      success: true,
      message: 'Penjualan berhasil dicatat',
      idPenjualan: idPenjualan,
      total: total,
      laba: labaKotor,
      resi: _resiPenjualan(header, detail),
      row: _barisPenjualan(header),
      stokBaru: fifo.stokBaru
    };
    // Sebelum lock dilepas: kasir lain harus membaca saldo poin terbaru
    if (pakai.poin) SpreadsheetApp.flush();
    _ingatHasil(auth.user.username, cid, hasil, {
      success: true, message: hasil.message, idPenjualan: idPenjualan, total: total, laba: labaKotor,
      row: hasil.row, stokBaru: hasil.stokBaru
    });
    return hasil;
  } catch (err) {
    return { success: false, message: 'Error: ' + err.message };
  } finally {
    lock.releaseLock();
  }
}

function getPenjualan(token, filterDari, filterSampai, showDeleted) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };

  let data = getAllData(SHEETS.PENJUALAN);
  // Filter soft-delete: default hanya 'Aktif'
  data = data.filter(d => {
    const status = String(d.StatusRecord || 'Aktif');
    if (showDeleted) return true;
    return status === 'Aktif';
  });
  if (filterDari || filterSampai) {
    data = data.filter(d => _inRangeStr(d.Tanggal, filterDari, filterSampai));
  }
  data.sort((a, b) => new Date(b.Tanggal) - new Date(a.Tanggal));
  data = data.map(_barisPenjualan);
  return { success: true, data: data };
}

/** Satu baris daftar Penjualan (bentuk elemen getPenjualan().data). Dipakai juga oleh addPenjualan. */
function _barisPenjualan(d) {
  return {
    ...d,
    LabaKotor: _labaKotorPenjualan(d),
    Tanggal: formatDate(d.Tanggal),
    DibuatPada: formatDateTime(d.DibuatPada),
    DiubahPada: d.DiubahPada ? formatDateTime(d.DiubahPada) : '',
    DihapusPada: d.DihapusPada ? formatDateTime(d.DihapusPada) : '',
    StatusRecord: String(d.StatusRecord || 'Aktif')
  };
}

function getPenjualanDetail(token, idPenjualan) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };

  try {
    const id = String(idPenjualan || '').trim();
    const allHeaders = getAllData(SHEETS.PENJUALAN);
    const header = allHeaders.find(p => String(p.IDPenjualan).trim() === id);
    if (!header) {
      return { success: false, message: 'Resi tidak ditemukan: ' + id };
    }
    const allDetail = getAllData(SHEETS.PENJUALAN_DETAIL);
    const detail = allDetail.filter(d => String(d.IDPenjualan).trim() === id);
    const resi = _resiPenjualan(header, detail);
    return {
      success: true,
      header: resi.header,
      detail: resi.detail,
      settings: getSettings()
    };
  } catch (e) {
    return { success: false, message: 'Error ambil resi: ' + (e && e.message ? e.message : e) };
  }
}

/**
 * Data resi { header, detail } dari objek baris Penjualan + PenjualanDetail (keyed nama kolom).
 * Dipakai getPenjualanDetail (tombol resi) dan addPenjualan (resi langsung setelah simpan) agar
 * bentuknya selalu sama. Normalisasi: Date → string, angka → number (aman diserialisasi ke client).
 */
function _resiPenjualan(header, detail) {
  const safeHeader = {
    IDPenjualan: String(header.IDPenjualan || ''),
    Tanggal: formatDate(header.Tanggal),
    Pelanggan: String(header.Pelanggan || ''),
    Subtotal: Number(header.Subtotal || 0),
    Diskon: Number(header.Diskon || 0),
    BiayaLain: Number(header.BiayaLain || 0),
    Total: Number(header.Total || 0),
    TotalHPP: Number(header.TotalHPP || 0),
    LabaKotor: _labaKotorPenjualan(header),
    TotalBayar: Number(header.TotalBayar || 0),
    SisaTagihan: Number(header.SisaTagihan || 0),
    StatusBayar: String(header.StatusBayar || ''),
    MetodeBayar: String(header.MetodeBayar || ''),
    Catatan: String(header.Catatan || ''),
    DibuatOleh: String(header.DibuatOleh || ''),
    DibuatPada: formatDateTime(header.DibuatPada),
    Poin: Number(header.Poin || 0),
    TanpaPoin: header.Poin === '' || header.Poin === undefined,  // nota sebelum fitur poin
    PoinDipakai: Number(header.PoinDipakai || 0),
    DiskonPoin: Number(header.DiskonPoin || 0)
  };
  const safeDetail = detail.map(d => ({
    IDPenjualan: String(d.IDPenjualan || ''),
    NoUrut: Number(d.NoUrut || 0),
    KodeBarang: String(d.KodeBarang || ''),
    NamaBarang: String(d.NamaBarang || ''),
    Qty: Number(d.Qty || 0),
    HargaJual: Number(d.HargaJual || 0),
    SubTotal: Number(d.SubTotal || 0),
    HPP: Number(d.HPP || 0),
    Laba: Number(d.Laba || 0),
    LotsUsed: String(d.LotsUsed || ''),
    SatuanNama: String(d.SatuanNama || ''),
    SatuanIsi: Number(d.SatuanIsi || 0)
  }));
  return { header: safeHeader, detail: safeDetail };
}

// ====== PENJUALAN LOT FIFO DETAIL ======
function getPenjualanLotDetail(token, idPenjualan) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };

  try {
    const id = String(idPenjualan || '').trim();
    const allDetail = getAllData(SHEETS.PENJUALAN_DETAIL);
    const detail = allDetail.filter(d => String(d.IDPenjualan).trim() === id);
    if (detail.length === 0) {
      return { success: false, message: 'Detail penjualan tidak ditemukan: ' + id };
    }

    // Build lot lookup map — include ALL statuses (consumed lots have SisaQty=0, not Aktif)
    const allLots = getAllData(SHEETS.INVENTORY_LOT);
    const lotMap = {};
    allLots.forEach(function(l) {
      lotMap[String(l.IDLot).trim()] = l;
    });

    const data = detail.map(function(d) {
      const lotsUsedStr = String(d.LotsUsed || '').trim();
      const lots = [];

      if (lotsUsedStr) {
        var parts = lotsUsedStr.split(',');
        parts.forEach(function(part) {
          part = part.trim();
          var colonIdx = part.lastIndexOf(':');
          if (colonIdx === -1) return;
          var idLot = part.substring(0, colonIdx).trim();
          var qtyPakai = Number(part.substring(colonIdx + 1).trim()) || 0;
          var lotRow = lotMap[idLot];

          if (lotRow) {
            var hargaBeli = Number(lotRow.HargaBeli || 0);
            lots.push({
              idLot: idLot,
              qtyPakai: qtyPakai,
              hargaBeli: hargaBeli,
              tanggal: formatDate(lotRow.Tanggal),
              idPembelian: String(lotRow.IDPembelian || ''),
              totalHPP: qtyPakai * hargaBeli
            });
          } else {
            lots.push({
              idLot: idLot,
              qtyPakai: qtyPakai,
              hargaBeli: null,
              tanggal: null,
              idPembelian: null,
              totalHPP: null,
              notFound: true
            });
          }
        });
      }

      return {
        noUrut: Number(d.NoUrut || 0),
        kodeBarang: String(d.KodeBarang || ''),
        namaBarang: String(d.NamaBarang || ''),
        qty: Number(d.Qty || 0),
        hargaJual: Number(d.HargaJual || 0),
        subTotal: Number(d.SubTotal || 0),
        hpp: Number(d.HPP || 0),
        laba: Number(d.Laba || 0),
        lots: lots
      };
    });

    data.sort(function(a, b) { return a.noUrut - b.noUrut; });

    return { success: true, data: data };
  } catch (e) {
    return { success: false, message: 'Error lot detail: ' + (e && e.message ? e.message : e) };
  }
}

// ====== HUTANG / PIUTANG + ANGSURAN ======
function getHutangPiutang(token, jenis) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };

  let data = getAllData(SHEETS.HUTANG_PIUTANG);
  if (jenis) data = data.filter(d => d.Jenis === jenis);
  data.sort((a, b) => new Date(b.Tanggal) - new Date(a.Tanggal));
  data = data.map(d => ({
    ...d,
    Tanggal: formatDate(d.Tanggal),
    DibuatPada: formatDateTime(d.DibuatPada)
  }));
  return { success: true, data: data };
}

function addAngsuran(token, idHutangPiutang, jumlah, tanggal, catatan) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };

  const jumlahNum = Number(jumlah);
  if (!jumlahNum || jumlahNum <= 0) {
    return { success: false, message: 'Jumlah angsuran tidak valid' };
  }

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    const sheet = getSheet(SHEETS.HUTANG_PIUTANG);
    const data = sheet.getDataRange().getValues();
    const headers = data[0];
    const idxId = headers.indexOf('IDHutangPiutang');
    const idxTotal = headers.indexOf('Total');
    const idxTerbayar = headers.indexOf('Terbayar');
    const idxSisa = headers.indexOf('Sisa');
    const idxStatus = headers.indexOf('Status');

    for (let i = 1; i < data.length; i++) {
      if (String(data[i][idxId]) === String(idHutangPiutang)) {
        const statusLama = String(data[i][idxStatus] || '');
        if (statusLama === 'Dihapus') {
          return { success: false, message: 'Transaksi asal sudah dihapus, tidak bisa dibayar.' };
        }
        if (statusLama === 'Lunas') {
          return { success: false, message: 'Sudah lunas.' };
        }
        const total = Number(data[i][idxTotal]);
        const terbayarLama = Number(data[i][idxTerbayar]) || 0;
        const sisaLama = Number(data[i][idxSisa]) || 0;
        if (jumlahNum > sisaLama) {
          return { success: false, message: 'Angsuran melebihi sisa: ' + sisaLama };
        }
        const terbayarBaru = terbayarLama + jumlahNum;
        const sisaBaru = total - terbayarBaru;
        const statusBaru = sisaBaru <= 0 ? 'Lunas' : 'Belum Lunas';

        sheet.getRange(i + 1, idxTerbayar + 1).setValue(terbayarBaru);
        sheet.getRange(i + 1, idxSisa + 1).setValue(sisaBaru);
        sheet.getRange(i + 1, idxStatus + 1).setValue(statusBaru);

        // Catat angsuran
        const idAngsuran = 'AG-' + Utilities.formatDate(new Date(), 'Asia/Makassar', 'yyyyMMddHHmmss') + '-' + _rnd3();
        getSheet(SHEETS.ANGSURAN).appendRow([
          idAngsuran, idHutangPiutang, tanggal ? new Date(tanggal) : new Date(),
          jumlahNum, sisaBaru, catatan || '', auth.user.username, new Date()
        ]);

        // Update referensi di header pembelian/penjualan jika ada
        const ref = data[i][headers.indexOf('IDReferensi')];
        if (ref) updateLunasReferensi(ref, jumlahNum);

        logActivity(auth.user.username, 'ADD_ANGSURAN', idHutangPiutang + ' Rp ' + jumlahNum);
        return { success: true, message: 'Angsuran berhasil dicatat', sisa: sisaBaru };
      }
    }
    return { success: false, message: 'Hutang/Piutang tidak ditemukan' };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Satu uang untuk beberapa nota belum lunas milik satu nama: dibagi ke nota TERLAMA dulu, tiap nota
 * yang kebagian mendapat satu baris Angsuran biasa.
 * data = { jenis, nama, jumlah, sisaTotal (yang dilihat pengguna), tanggal, catatan, clientId, ulang }
 */
function addAngsuranGabungan(token, data) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  const d = data || {};
  const jumlah = Number(d.jumlah);
  if (!jumlah || jumlah <= 0) return { success: false, message: 'Jumlah pembayaran tidak valid' };
  const kunci = _kunciNama(d.nama);
  if (!kunci || (d.jenis !== 'Piutang' && d.jenis !== 'Hutang')) return { success: false, message: 'Permintaan tidak valid' };

  return _denganLock(() => {
    const agSheet = getSheet(SHEETS.ANGSURAN);
    const cid = _idDariKlien(d, 'AG');
    if (!cid) return { success: false, message: 'Nomor pembayaran tidak valid' };
    const lama = _hasilSebelumnya(auth.user.username, cid, d, agSheet, 'id');
    if (lama) return lama;

    const sheet = getSheet(SHEETS.HUTANG_PIUTANG);
    const values = sheet.getDataRange().getValues();
    const headers = values[0];
    const nota = values.slice(1).map((row, i) => {
      const o = { baris: i + 2, nilai: row };
      headers.forEach((h, k) => { o[h] = row[k]; });
      return o;
    }).filter(h => h.Jenis === d.jenis && String(h.Status) === 'Belum Lunas' && _kunciNama(h.Pihak) === kunci)
      .sort((a, b) => formatDate(a.Tanggal).localeCompare(formatDate(b.Tanggal)) ||
        formatDateTime(a.DibuatPada).localeCompare(formatDateTime(b.DibuatPada)));

    const sisaTotal = nota.reduce((s, h) => s + Number(h.Sisa || 0), 0);
    if (Math.abs(sisaTotal - Number(d.sisaTotal)) > 0.01) {
      return { success: false, berubah: true, message: 'Data ' + d.jenis.toLowerCase() + ' sudah berubah. Periksa lagi pembagiannya.' };
    }
    if (jumlah > sisaTotal + 0.01) return { success: false, message: 'Pembayaran melebihi total sisa: ' + sisaTotal };

    const tgl = d.tanggal ? new Date(d.tanggal) : new Date();
    const catatan = 'Bayar gabungan Rp ' + Math.round(jumlah).toLocaleString('id-ID') + (d.catatan ? ' · ' + d.catatan : '');
    const barisAngsuran = [];
    const dibayar = [];
    let uang = jumlah;
    nota.forEach(h => {
      const sisaLama = Number(h.Sisa || 0);
      const bayar = Math.min(uang, sisaLama);
      if (bayar <= 0.01) return;
      uang -= bayar;
      const terbayar = (Number(h.Terbayar) || 0) + bayar;
      const sisa = Number(h.Total || 0) - terbayar;
      barisAngsuran.push([
        barisAngsuran.length ? cid + '-' + (barisAngsuran.length + 1) : cid,
        h.IDHutangPiutang, tgl, bayar, sisa, catatan, auth.user.username, new Date()
      ]);
      dibayar.push({ h: h, bayar: bayar, terbayar: terbayar, sisa: sisa });
    });
    // Baris Angsuran ditulis lebih dulu: ulangan sesudah gagal di tengah jalan menemukan ID-nya
    _appendRows(agSheet, barisAngsuran);
    dibayar.forEach(x => {
      _tulisKolomBaris(sheet, x.h.baris, headers, x.h.nilai,
        { Terbayar: x.terbayar, Sisa: x.sisa, Status: x.sisa <= 0.01 ? 'Lunas' : 'Belum Lunas' });
      if (x.h.IDReferensi) updateLunasReferensi(x.h.IDReferensi, x.bayar);
    });

    logActivity(auth.user.username, 'ADD_ANGSURAN_GABUNGAN', d.nama + ' Rp ' + jumlah + ' (' + dibayar.length + ' nota)');
    const hasil = { success: true, id: cid, message: 'Pembayaran dibagi ke ' + dibayar.length + ' nota' };
    SpreadsheetApp.flush();
    _ingatHasil(auth.user.username, cid, hasil, hasil);
    return hasil;
  });
}

function updateLunasReferensi(idRef, jumlahBayar) {
  // Update di Pembelian atau Penjualan
  const idTrimmed = String(idRef || '').trim();
  const targetSheet = idTrimmed.startsWith('PB') ? SHEETS.PEMBELIAN : SHEETS.PENJUALAN;
  const sheet = getSheet(targetSheet);
  const data = sheet.getDataRange().getValues();
  const headers = data[0];
  const idCol = headers.indexOf(idTrimmed.startsWith('PB') ? 'IDPembelian' : 'IDPenjualan');
  const idxBayar = headers.indexOf('TotalBayar');
  const idxSisa = headers.indexOf('SisaTagihan');
  const idxStatus = headers.indexOf('StatusBayar');

  for (let i = 1; i < data.length; i++) {
    if (String(data[i][idCol]).trim() === idTrimmed) {
      const bayarBaru = Number(data[i][idxBayar]) + Number(jumlahBayar);
      const sisaBaru = Number(data[i][idxSisa]) - Number(jumlahBayar);
      sheet.getRange(i + 1, idxBayar + 1).setValue(bayarBaru);
      sheet.getRange(i + 1, idxSisa + 1).setValue(sisaBaru);
      // Floating point safe: sisa < 0.01 anggap lunas
      sheet.getRange(i + 1, idxStatus + 1).setValue(sisaBaru < 0.01 ? 'Lunas' : 'Belum Lunas');
      return;
    }
  }
}

/**
 * Semua pembayaran satu nota hutang/piutang, urut waktu. Uang yang dibayar saat transaksi hanya
 * tersimpan di HutangPiutang.Terbayar (tanpa baris Angsuran), jadi baris 'Bayar awal' dihitung di
 * sini: Terbayar − Σ angsuran. angsuranNota = baris sheet Angsuran milik nota ini.
 */
function _pembayaranHp(hp, angsuranNota) {
  const cicilan = angsuranNota.map(a => ({
    tipe: 'Angsuran', tanggal: formatDate(a.Tanggal), dibuat: formatDateTime(a.DibuatPada),
    jumlah: Number(a.Jumlah || 0), sisa: Number(a.SisaSetelahnya || 0),
    catatan: String(a.Catatan || ''), oleh: String(a.DibuatOleh || '')
  })).sort((a, b) => a.tanggal.localeCompare(b.tanggal) || a.dibuat.localeCompare(b.dibuat));
  const awal = Number(hp.Terbayar || 0) - cicilan.reduce((s, c) => s + c.jumlah, 0);
  if (awal <= 0.01) return cicilan;
  return [{
    tipe: 'Bayar awal', tanggal: formatDate(hp.Tanggal), dibuat: formatDateTime(hp.DibuatPada),
    jumlah: awal, sisa: Number(hp.Total || 0) - awal,
    catatan: 'Bayar awal saat transaksi', oleh: String(hp.DibuatOleh || '')
  }].concat(cicilan);
}

/** Riwayat pembayaran satu nota (tombol Riwayat). */
function getAngsuran(token, idHutangPiutang) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  return _readOnly(() => {
    const id = String(idHutangPiutang);
    const hp = getAllData(SHEETS.HUTANG_PIUTANG).find(h => String(h.IDHutangPiutang) === id);
    const angsuran = getAllData(SHEETS.ANGSURAN).filter(a => String(a.IDHutangPiutang) === id);
    const data = (hp ? _pembayaranHp(hp, angsuran) : []).map(p => ({
      Tanggal: p.tanggal, Jumlah: p.jumlah, SisaSetelahnya: p.sisa, Catatan: p.catatan, DibuatOleh: p.oleh
    }));
    return { success: true, data: data };
  });
}

/** Daftar pembayaran semua nota satu jenis ('Hutang' | 'Piutang') pada rentang tanggal, terbaru di atas. */
function getPembayaran(token, jenis, dari, sampai) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  return _readOnly(() => {
    const angsuran = {};
    getAllData(SHEETS.ANGSURAN).forEach(a => {
      const k = String(a.IDHutangPiutang);
      (angsuran[k] = angsuran[k] || []).push(a);
    });
    const data = [];
    getAllData(SHEETS.HUTANG_PIUTANG).forEach(h => {
      if (h.Jenis !== jenis || String(h.Status) === 'Dihapus') return;
      _pembayaranHp(h, angsuran[String(h.IDHutangPiutang)] || []).forEach(p => {
        if (!_inRangeStr(p.tanggal, dari, sampai)) return;
        data.push(Object.assign(p, { pihak: String(h.Pihak || ''), ref: String(h.IDReferensi || '') }));
      });
    });
    data.sort((a, b) => b.tanggal.localeCompare(a.tanggal) || b.dibuat.localeCompare(a.dibuat));
    return { success: true, data: data };
  });
}

// ====== MODAL ======
function addModal(token, data) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };

  const { tanggal, jenis, jumlah, sumber, catatan } = data;
  if (!['Modal Awal', 'Tambahan Modal', 'Pengambilan Modal'].includes(jenis)) {
    return { success: false, message: 'Jenis modal tidak valid' };
  }
  const jumlahNum = Number(jumlah);
  if (!jumlahNum || jumlahNum <= 0) {
    return { success: false, message: 'Jumlah modal tidak valid' };
  }
  // Pengambilan modal disimpan sebagai negatif
  const tandaJumlah = jenis === 'Pengambilan Modal' ? -jumlahNum : jumlahNum;

  const id = 'MD-' + Utilities.formatDate(new Date(), 'Asia/Makassar', 'yyyyMMddHHmmss') + '-' + _rnd3();
  getSheet(SHEETS.MODAL).appendRow([
    id, tanggal ? new Date(tanggal) : new Date(),
    jenis, tandaJumlah, sumber || '', catatan || '', auth.user.username, new Date()
  ]);
  logActivity(auth.user.username, 'ADD_MODAL', jenis + ' Rp ' + tandaJumlah);
  return { success: true, message: 'Modal berhasil dicatat' };
}

function getModal(token) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  const data = getAllData(SHEETS.MODAL)
    .map(d => ({ ...d, Tanggal: formatDate(d.Tanggal), DibuatPada: formatDateTime(d.DibuatPada) }))
    .sort((a, b) => new Date(b.Tanggal) - new Date(a.Tanggal));
  const total = data.reduce((s, d) => s + Number(d.Jumlah || 0), 0);
  return { success: true, data: data, total: total };
}

// ====== PEMASUKAN / PENGELUARAN LAIN ======
function addPemasukanLain(token, data) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };

  const { tanggal, kategori, jumlah, sumber, catatan } = data;
  const jumlahNum = Number(jumlah);
  if (!jumlahNum || jumlahNum <= 0) {
    return { success: false, message: 'Jumlah tidak valid' };
  }
  const id = 'PI-' + Utilities.formatDate(new Date(), 'Asia/Makassar', 'yyyyMMddHHmmss') + '-' + _rnd3();
  getSheet(SHEETS.PEMASUKAN_LAIN).appendRow([
    id, tanggal ? new Date(tanggal) : new Date(),
    kategori || 'Umum', jumlahNum, sumber || '', catatan || '',
    auth.user.username, new Date()
  ]);
  logActivity(auth.user.username, 'ADD_PEMASUKAN_LAIN', kategori + ' Rp ' + jumlahNum);
  return { success: true, message: 'Pemasukan berhasil dicatat' };
}

function addPengeluaranLain(token, data) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };

  const { tanggal, kategori, jumlah, penerima, catatan } = data;
  const jumlahNum = Number(jumlah);
  if (!jumlahNum || jumlahNum <= 0) {
    return { success: false, message: 'Jumlah tidak valid' };
  }
  const id = 'PE-' + Utilities.formatDate(new Date(), 'Asia/Makassar', 'yyyyMMddHHmmss') + '-' + _rnd3();
  getSheet(SHEETS.PENGELUARAN_LAIN).appendRow([
    id, tanggal ? new Date(tanggal) : new Date(),
    kategori || 'Umum', jumlahNum, penerima || '', catatan || '',
    auth.user.username, new Date()
  ]);
  logActivity(auth.user.username, 'ADD_PENGELUARAN_LAIN', kategori + ' Rp ' + jumlahNum);
  return { success: true, message: 'Pengeluaran berhasil dicatat' };
}

function getPemasukanLain(token) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  const data = getAllData(SHEETS.PEMASUKAN_LAIN)
    .map(d => ({ ...d, Tanggal: formatDate(d.Tanggal), DibuatPada: formatDateTime(d.DibuatPada) }))
    .sort((a, b) => new Date(b.Tanggal) - new Date(a.Tanggal));
  return { success: true, data: data };
}

function getPengeluaranLain(token) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  const data = getAllData(SHEETS.PENGELUARAN_LAIN)
    .map(d => ({ ...d, Tanggal: formatDate(d.Tanggal), DibuatPada: formatDateTime(d.DibuatPada) }))
    .sort((a, b) => new Date(b.Tanggal) - new Date(a.Tanggal));
  return { success: true, data: data };
}

function deletePemasukanLain(token, id) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  const sheet = getSheet(SHEETS.PEMASUKAN_LAIN);
  const data = sheet.getDataRange().getValues();
  const headers = data[0];
  const idIdx = headers.indexOf('IDPemasukan');
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][idIdx]).trim() === String(id).trim()) {
      sheet.deleteRow(i + 1);
      logActivity(auth.user.username, 'DELETE_PEMASUKAN_LAIN', id);
      return { success: true, message: 'Pemasukan berhasil dihapus' };
    }
  }
  return { success: false, message: 'Data tidak ditemukan' };
}

function deletePengeluaranLain(token, id) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  const sheet = getSheet(SHEETS.PENGELUARAN_LAIN);
  const data = sheet.getDataRange().getValues();
  const headers = data[0];
  const idIdx = headers.indexOf('IDPengeluaran');
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][idIdx]).trim() === String(id).trim()) {
      sheet.deleteRow(i + 1);
      logActivity(auth.user.username, 'DELETE_PENGELUARAN_LAIN', id);
      return { success: true, message: 'Pengeluaran berhasil dihapus' };
    }
  }
  return { success: false, message: 'Data tidak ditemukan' };
}

function updatePemasukanLain(token, id, data) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  const jumlahNum = Number(data.jumlah);
  if (!jumlahNum || jumlahNum <= 0) return { success: false, message: 'Jumlah tidak valid' };
  const sheet = getSheet(SHEETS.PEMASUKAN_LAIN);
  const rows = sheet.getDataRange().getValues();
  const headers = rows[0];
  const idIdx = headers.indexOf('IDPemasukan');
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][idIdx]).trim() === String(id).trim()) {
      const set = (col, val) => { const c = headers.indexOf(col); if (c >= 0) sheet.getRange(i + 1, c + 1).setValue(val); };
      set('Tanggal', data.tanggal ? new Date(data.tanggal) : rows[i][headers.indexOf('Tanggal')]);
      set('Kategori', data.kategori || rows[i][headers.indexOf('Kategori')]);
      set('Jumlah', jumlahNum);
      set('Sumber', data.sumber || '');
      set('Catatan', data.catatan || '');
      logActivity(auth.user.username, 'UPDATE_PEMASUKAN_LAIN', id);
      return { success: true, message: 'Pemasukan berhasil diupdate' };
    }
  }
  return { success: false, message: 'Data tidak ditemukan' };
}

function updatePengeluaranLain(token, id, data) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  const jumlahNum = Number(data.jumlah);
  if (!jumlahNum || jumlahNum <= 0) return { success: false, message: 'Jumlah tidak valid' };
  const sheet = getSheet(SHEETS.PENGELUARAN_LAIN);
  const rows = sheet.getDataRange().getValues();
  const headers = rows[0];
  const idIdx = headers.indexOf('IDPengeluaran');
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][idIdx]).trim() === String(id).trim()) {
      const set = (col, val) => { const c = headers.indexOf(col); if (c >= 0) sheet.getRange(i + 1, c + 1).setValue(val); };
      set('Tanggal', data.tanggal ? new Date(data.tanggal) : rows[i][headers.indexOf('Tanggal')]);
      set('Kategori', data.kategori || rows[i][headers.indexOf('Kategori')]);
      set('Jumlah', jumlahNum);
      set('Penerima', data.penerima || '');
      set('Catatan', data.catatan || '');
      logActivity(auth.user.username, 'UPDATE_PENGELUARAN_LAIN', id);
      return { success: true, message: 'Pengeluaran berhasil diupdate' };
    }
  }
  return { success: false, message: 'Data tidak ditemukan' };
}

// ====== ASET TETAP ======
// Aset tetap (mobil, peralatan) dibeli dari modal. Pembeliannya BUKAN beban (tidak mengurangi laba)
// dan BUKAN persediaan. Dicatat sebesar harga beli (tanpa penyusutan).
// Saat dijual: kas bertambah sebesar harga jual, laba/rugi = harga jual − harga beli
// dilaporkan terpisah dari laba usaha.

function _asetFind(sheet, id) {
  const rows = sheet.getDataRange().getValues();
  const headers = rows[0];
  const idIdx = headers.indexOf('IDAset');
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][idIdx]).trim() === String(id || '').trim()) {
      const obj = {};
      headers.forEach((h, j) => { obj[h] = rows[i][j]; });
      return {
        row: i + 1, data: obj,
        set: (col, val) => { const c = headers.indexOf(col); if (c >= 0) sheet.getRange(i + 1, c + 1).setValue(val); }
      };
    }
  }
  return null;
}

function getAsetTetap(token) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  const data = getAllData(SHEETS.ASET_TETAP)
    .filter(a => String(a.Status || '') !== 'Dihapus')
    .map(a => ({
      IDAset: String(a.IDAset || ''),
      Nama: String(a.Nama || ''),
      Kategori: String(a.Kategori || ''),
      TanggalBeli: formatDate(a.TanggalBeli),
      HargaBeli: Number(a.HargaBeli || 0),
      Status: String(a.Status || 'Dimiliki'),
      TanggalJual: a.TanggalJual ? formatDate(a.TanggalJual) : '',
      HargaJual: a.TanggalJual ? Number(a.HargaJual || 0) : 0,
      LabaRugiJual: a.TanggalJual ? Number(a.LabaRugiJual || 0) : 0,
      Pembeli: String(a.Pembeli || ''),
      Catatan: String(a.Catatan || ''),
      DibuatOleh: String(a.DibuatOleh || '')
    }))
    .sort((a, b) => (b.TanggalBeli > a.TanggalBeli ? 1 : -1));
  const dimiliki = data.filter(a => a.Status === 'Dimiliki');
  const terjual = data.filter(a => a.Status === 'Terjual');
  return {
    success: true,
    data: data,
    summary: {
      nilaiDimiliki: dimiliki.reduce((s, a) => s + a.HargaBeli, 0),
      jumlahDimiliki: dimiliki.length,
      hasilJual: terjual.reduce((s, a) => s + a.HargaJual, 0),
      labaRugiJual: terjual.reduce((s, a) => s + a.LabaRugiJual, 0)
    }
  };
}

function addAsetTetap(token, data) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  const nama = String(data.nama || '').trim();
  const harga = Number(data.hargaBeli);
  if (!nama) return { success: false, message: 'Nama aset wajib diisi' };
  if (!harga || harga <= 0) return { success: false, message: 'Harga beli tidak valid' };
  const id = generateId('AT');
  getSheet(SHEETS.ASET_TETAP).appendRow([
    id, nama, String(data.kategori || 'Kendaraan').trim(),
    data.tanggal ? new Date(data.tanggal) : new Date(), harga, 'Dimiliki',
    '', '', '', '', String(data.catatan || ''), auth.user.username, new Date()
  ]);
  logActivity(auth.user.username, 'ADD_ASET', id + ' ' + nama + ' Rp ' + harga);
  return { success: true, message: 'Aset berhasil dicatat', idAset: id };
}

function jualAsetTetap(token, idAset, data) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  const hargaJual = Number(data.hargaJual);
  if (isNaN(hargaJual) || hargaJual < 0) return { success: false, message: 'Harga jual tidak valid' };
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    const f = _asetFind(getSheet(SHEETS.ASET_TETAP), idAset);
    if (!f) return { success: false, message: 'Aset tidak ditemukan' };
    if (String(f.data.Status) !== 'Dimiliki') return { success: false, message: 'Aset ini tidak berstatus Dimiliki' };
    const tglJual = data.tanggal ? new Date(data.tanggal) : new Date();
    if (formatDate(tglJual) < formatDate(f.data.TanggalBeli)) {
      return { success: false, message: 'Tanggal jual tidak boleh sebelum tanggal beli (' + formatDate(f.data.TanggalBeli) + ')' };
    }
    const labaRugi = hargaJual - Number(f.data.HargaBeli || 0);
    f.set('Status', 'Terjual');
    f.set('TanggalJual', tglJual);
    f.set('HargaJual', hargaJual);
    f.set('LabaRugiJual', labaRugi);
    f.set('Pembeli', String(data.pembeli || ''));
    if (data.catatan) f.set('Catatan', String(data.catatan));
    logActivity(auth.user.username, 'JUAL_ASET', idAset + ' Rp ' + hargaJual + ' L/R ' + labaRugi);
    return { success: true, message: 'Penjualan aset dicatat. ' + (labaRugi >= 0 ? 'Laba' : 'Rugi') + ' penjualan aset: Rp ' + Math.abs(labaRugi).toLocaleString('id-ID'), labaRugi: labaRugi };
  } finally {
    lock.releaseLock();
  }
}

function batalJualAset(token, idAset) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    const f = _asetFind(getSheet(SHEETS.ASET_TETAP), idAset);
    if (!f) return { success: false, message: 'Aset tidak ditemukan' };
    if (String(f.data.Status) !== 'Terjual') return { success: false, message: 'Aset ini belum dijual' };
    ['TanggalJual', 'HargaJual', 'LabaRugiJual', 'Pembeli'].forEach(c => f.set(c, ''));
    f.set('Status', 'Dimiliki');
    logActivity(auth.user.username, 'BATAL_JUAL_ASET', idAset);
    return { success: true, message: 'Penjualan aset dibatalkan' };
  } finally {
    lock.releaseLock();
  }
}

function deleteAsetTetap(token, idAset) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    const f = _asetFind(getSheet(SHEETS.ASET_TETAP), idAset);
    if (!f) return { success: false, message: 'Aset tidak ditemukan' };
    f.set('Status', 'Dihapus');
    logActivity(auth.user.username, 'DELETE_ASET', idAset);
    return { success: true, message: 'Aset dihapus' };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Pindahkan satu baris Pengeluaran Lain (yang sebenarnya pembelian aset, mis. mobil)
 * menjadi Aset Tetap dengan tanggal & jumlah yang sama, lalu hapus baris pengeluarannya.
 * Efek: beban berkurang (laba naik sebesar harga aset), kas tidak berubah, aset tetap bertambah.
 */
function pengeluaranKeAset(token, idPengeluaran, data) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    const sheet = getSheet(SHEETS.PENGELUARAN_LAIN);
    const rows = sheet.getDataRange().getValues();
    const headers = rows[0];
    const idIdx = headers.indexOf('IDPengeluaran');
    for (let i = 1; i < rows.length; i++) {
      if (String(rows[i][idIdx]).trim() !== String(idPengeluaran || '').trim()) continue;
      const get = col => rows[i][headers.indexOf(col)];
      const jumlah = Number(get('Jumlah') || 0);
      const nama = String((data && data.nama) || get('Kategori') || 'Aset').trim();
      const idAset = generateId('AT');
      const catatanLama = String(get('Catatan') || '');
      getSheet(SHEETS.ASET_TETAP).appendRow([
        idAset, nama, String((data && data.kategori) || 'Kendaraan').trim(),
        get('Tanggal'), jumlah, 'Dimiliki', '', '', '', '',
        ('Dipindah dari Pengeluaran Lain ' + idPengeluaran + (catatanLama ? ' — ' + catatanLama : '')),
        auth.user.username, new Date()
      ]);
      sheet.deleteRow(i + 1);
      logActivity(auth.user.username, 'PENGELUARAN_KE_ASET', idPengeluaran + ' → ' + idAset + ' Rp ' + jumlah);
      return { success: true, message: 'Pengeluaran dipindah menjadi aset "' + nama + '"', idAset: idAset };
    }
    return { success: false, message: 'Pengeluaran tidak ditemukan' };
  } finally {
    lock.releaseLock();
  }
}

// ====== LAPORAN KEUANGAN ======
// Semua laporan direkonstruksi dari transaksi (bukan snapshot), sehingga neraca bisa per tanggal tertentu.
// Aturan akuntansi yang dipakai:
//  - Persediaan = Σ Subtotal Pembelian − Σ HPP Penjualan (BiayaLain pembelian diakui sebagai beban)
//  - Kas = modal + pemasukan lain − pengeluaran lain + pembayaran awal & angsuran (masuk) − pembayaran awal & angsuran (keluar)
//  - Pembayaran awal transaksi = TotalBayar − Σ Angsuran (karena updateLunasReferensi menambah TotalBayar)
//  - Aset tetap: beli = kas keluar (investasi), bukan beban; jual = kas masuk; laba/rugi jual aset
//    (harga jual − harga beli) dipisah dari laba usaha. Tanpa penyusutan.
//  - Ini SATU-SATUNYA sumber rumus kas — Cek Harian & Dashboard memakai fungsi _lk* yang sama.
function _lkAddDays(str, n) {
  const p = String(str).split('-');
  return new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + n)).toISOString().slice(0, 10);
}

function _lkDaysBetween(a, b) {
  const pa = String(a).split('-'), pb = String(b).split('-');
  return Math.round((Date.UTC(+pb[0], +pb[1] - 1, +pb[2]) - Date.UTC(+pa[0], +pa[1] - 1, +pa[2])) / 86400000);
}

// Di dalam _readOnly (mis. getBatch: Dashboard ×2 + Cek Harian + Laporan Keuangan) hasilnya identik,
// jadi dibangun sekali per request. Hasil hanya dibaca (_lk* tidak mengubahnya). Di luar _readOnly
// (jalur tulis) tidak ada memo.
function _lkLoad() {
  if (_readMemo && _readMemo.__lkLoad) return _readMemo.__lkLoad;
  const hasil = _lkLoadBaru();
  if (_readMemo) _readMemo.__lkLoad = hasil;
  return hasil;
}

function _lkLoadBaru() {
  const jual = getActivePenjualan();
  const beli = getActivePembelian();
  const aktif = {};
  jual.forEach(function(p) { aktif[String(p.IDPenjualan)] = true; });
  beli.forEach(function(p) { aktif[String(p.IDPembelian)] = true; });

  const hpMap = {};
  getAllData(SHEETS.HUTANG_PIUTANG).forEach(function(h) {
    hpMap[String(h.IDHutangPiutang)] = { jenis: String(h.Jenis || ''), ref: String(h.IDReferensi || '').trim() };
  });

  const angsuran = [];
  const angByRef = {};
  getAllData(SHEETS.ANGSURAN).forEach(function(a) {
    const h = hpMap[String(a.IDHutangPiutang)];
    if (!h) return;
    if (h.ref && !aktif[h.ref]) return;
    const jml = Number(a.Jumlah || 0);
    angsuran.push({ tgl: formatDate(a.Tanggal), jumlah: jml, jenis: h.jenis, ref: h.ref });
    if (h.ref) angByRef[h.ref] = (angByRef[h.ref] || 0) + jml;
  });

  const penjualan = jual.map(function(p) {
    const id = String(p.IDPenjualan);
    const total = Number(p.Total || 0);
    return {
      id: id,
      tgl: formatDate(p.Tanggal), subtotal: Number(p.Subtotal || 0), diskon: Number(p.Diskon || 0),
      biaya: Number(p.BiayaLain || 0), total: total, hpp: Number(p.TotalHPP || 0),
      bayarAwal: Math.min(total, Math.max(0, Number(p.TotalBayar || 0) - (angByRef[id] || 0)))
    };
  });
  const pembelian = beli.map(function(p) {
    const id = String(p.IDPembelian);
    const total = Number(p.Total || 0);
    return {
      tgl: formatDate(p.Tanggal), subtotal: Number(p.Subtotal || 0), biaya: Number(p.BiayaLain || 0), total: total,
      bayarAwal: Math.min(total, Math.max(0, Number(p.TotalBayar || 0) - (angByRef[id] || 0)))
    };
  });
  const modal = getAllData(SHEETS.MODAL).map(function(m) {
    const j = Number(m.Jumlah || 0);
    return { tgl: formatDate(m.Tanggal), jenis: String(m.Jenis || ''), jumlah: String(m.Jenis) === 'Pengambilan Modal' ? -Math.abs(j) : j };
  });
  const pemasukan = getAllData(SHEETS.PEMASUKAN_LAIN).map(function(m) {
    return { tgl: formatDate(m.Tanggal), kategori: String(m.Kategori || 'Lainnya'), jumlah: Number(m.Jumlah || 0) };
  });
  // Pengeluaran Lain berkategori 'Bagi Hasil' = pembagian laba ke partner (distribusi laba, BUKAN beban):
  // mengurangi kas & ekuitas, tetapi tidak masuk laba rugi.
  const pengeluaran = [];
  const bagiHasil = [];
  getAllData(SHEETS.PENGELUARAN_LAIN).forEach(function(m) {
    const row = { tgl: formatDate(m.Tanggal), kategori: String(m.Kategori || 'Lainnya'), jumlah: Number(m.Jumlah || 0) };
    (_isBagiHasil(m.Kategori) ? bagiHasil : pengeluaran).push(row);
  });
  // Aset tetap: tglBeli/tglJual dalam yyyy-MM-dd ('' bila belum dijual)
  const aset = getAllData(SHEETS.ASET_TETAP)
    .filter(function(a) { return String(a.Status || '') !== 'Dihapus' && a.TanggalBeli; })
    .map(function(a) {
      const terjual = String(a.Status) === 'Terjual' && a.TanggalJual;
      const beli = Number(a.HargaBeli || 0);
      const jual = terjual ? Number(a.HargaJual || 0) : 0;
      return {
        nama: String(a.Nama || ''), tglBeli: formatDate(a.TanggalBeli), hargaBeli: beli,
        tglJual: terjual ? formatDate(a.TanggalJual) : '', hargaJual: jual,
        labaRugi: terjual ? jual - beli : 0
      };
    });
  return { penjualan: penjualan, pembelian: pembelian, angsuran: angsuran, modal: modal, pemasukan: pemasukan, pengeluaran: pengeluaran, bagiHasil: bagiHasil, aset: aset };
}

const KATEGORI_BAGI_HASIL = 'Bagi Hasil';
function _isBagiHasil(kategori) {
  return String(kategori || '').trim().toLowerCase() === KATEGORI_BAGI_HASIL.toLowerCase();
}

// Aset yang dibeli dalam [from,to] (kas keluar) dan yang dijual dalam [from,to] (kas masuk)
function _lkAsetBeli(d, from, to) {
  return (d.aset || []).reduce(function(s, a) { return s + (a.tglBeli >= from && a.tglBeli <= to ? a.hargaBeli : 0); }, 0);
}
function _lkAsetJual(d, from, to, fn) {
  return (d.aset || []).reduce(function(s, a) { return s + (a.tglJual && a.tglJual >= from && a.tglJual <= to ? fn(a) : 0); }, 0);
}

function _lkSum(arr, from, to, fn) {
  let s = 0;
  arr.forEach(function(r) { if (r.tgl >= from && r.tgl <= to) s += fn(r); });
  return s;
}

function _lkGroup(arr, from, to) {
  const map = {};
  arr.forEach(function(r) { if (r.tgl >= from && r.tgl <= to) map[r.kategori] = (map[r.kategori] || 0) + r.jumlah; });
  return Object.keys(map).map(function(k) { return { kategori: k, jumlah: map[k] }; })
    .sort(function(a, b) { return b.jumlah - a.jumlah; });
}

function _lkLabaRugi(d, from, to) {
  const penjualanKotor = _lkSum(d.penjualan, from, to, function(r) { return r.subtotal; });
  const diskon = _lkSum(d.penjualan, from, to, function(r) { return r.diskon; });
  const biayaJual = _lkSum(d.penjualan, from, to, function(r) { return r.biaya; });
  const penjualanBersih = penjualanKotor - diskon + biayaJual;
  const hpp = _lkSum(d.penjualan, from, to, function(r) { return r.hpp; });
  const labaKotor = penjualanBersih - hpp;
  const pendapatanLain = _lkGroup(d.pemasukan, from, to);
  const totalPendapatanLain = pendapatanLain.reduce(function(s, r) { return s + r.jumlah; }, 0);
  const beban = _lkGroup(d.pengeluaran, from, to);
  const biayaPembelian = _lkSum(d.pembelian, from, to, function(r) { return r.biaya; });
  if (biayaPembelian > 0) beban.push({ kategori: 'Biaya Pembelian (ongkos/biaya lain)', jumlah: biayaPembelian });
  const totalBeban = beban.reduce(function(s, r) { return s + r.jumlah; }, 0);
  // Laba usaha = hasil berdagang (tanpa jual-beli aset tetap)
  const labaUsaha = labaKotor + totalPendapatanLain - totalBeban;
  // Laba/rugi penjualan aset tetap — dipisah dari laba usaha
  const labaRugiAset = _lkAsetJual(d, from, to, function(a) { return a.labaRugi; });
  const labaBersih = labaUsaha + labaRugiAset;
  return {
    dari: from, sampai: to,
    penjualanKotor: penjualanKotor, diskon: diskon, biayaJual: biayaJual, penjualanBersih: penjualanBersih,
    hpp: hpp, labaKotor: labaKotor,
    pendapatanLain: pendapatanLain, totalPendapatanLain: totalPendapatanLain,
    beban: beban, totalBeban: totalBeban,
    labaUsaha: labaUsaha, labaRugiAset: labaRugiAset,
    labaBersih: labaBersih,
    jumlahTransaksi: d.penjualan.filter(function(r) { return r.tgl >= from && r.tgl <= to; }).length
  };
}

// Arus kas untuk rentang [from,to]
function _lkArusKas(d, from, to) {
  const penerimaanPenjualan = _lkSum(d.penjualan, from, to, function(r) { return r.bayarAwal; });
  const pelunasanPiutang = _lkSum(d.angsuran, from, to, function(r) { return r.jenis === 'Piutang' ? r.jumlah : 0; });
  const pemasukanLain = _lkSum(d.pemasukan, from, to, function(r) { return r.jumlah; });
  const pembayaranPembelian = _lkSum(d.pembelian, from, to, function(r) { return r.bayarAwal; });
  const pelunasanHutang = _lkSum(d.angsuran, from, to, function(r) { return r.jenis === 'Hutang' ? r.jumlah : 0; });
  const bebanLain = _lkSum(d.pengeluaran, from, to, function(r) { return r.jumlah; });
  const modalMasuk = _lkSum(d.modal, from, to, function(r) { return r.jumlah > 0 ? r.jumlah : 0; });
  const prive = _lkSum(d.modal, from, to, function(r) { return r.jumlah < 0 ? -r.jumlah : 0; });
  const kasOperasi = penerimaanPenjualan + pelunasanPiutang + pemasukanLain - pembayaranPembelian - pelunasanHutang - bebanLain;
  const pembelianAset = _lkAsetBeli(d, from, to);
  const penjualanAset = _lkAsetJual(d, from, to, function(a) { return a.hargaJual; });
  const kasInvestasi = penjualanAset - pembelianAset;
  const bagiHasil = _lkSum(d.bagiHasil || [], from, to, function(r) { return r.jumlah; });
  const kasPendanaan = modalMasuk - prive - bagiHasil;
  return {
    penerimaanPenjualan: penerimaanPenjualan, pelunasanPiutang: pelunasanPiutang, pemasukanLain: pemasukanLain,
    pembayaranPembelian: pembayaranPembelian, pelunasanHutang: pelunasanHutang, bebanLain: bebanLain,
    kasOperasi: kasOperasi,
    pembelianAset: pembelianAset, penjualanAset: penjualanAset, kasInvestasi: kasInvestasi,
    modalMasuk: modalMasuk, prive: prive, bagiHasil: bagiHasil, kasPendanaan: kasPendanaan,
    kenaikanBersih: kasOperasi + kasInvestasi + kasPendanaan
  };
}

// Posisi keuangan kumulatif sampai tanggal asOf (inklusif)
function _lkPosisi(d, asOf) {
  const AWAL = '0000-00-00';
  const ak = _lkArusKas(d, AWAL, asOf);
  const kas = ak.kenaikanBersih;
  const piutang = _lkSum(d.penjualan, AWAL, asOf, function(r) { return r.total - r.bayarAwal; })
    - _lkSum(d.angsuran, AWAL, asOf, function(r) { return r.jenis === 'Piutang' ? r.jumlah : 0; });
  const hutang = _lkSum(d.pembelian, AWAL, asOf, function(r) { return r.total - r.bayarAwal; })
    - _lkSum(d.angsuran, AWAL, asOf, function(r) { return r.jenis === 'Hutang' ? r.jumlah : 0; });
  const persediaan = _lkSum(d.pembelian, AWAL, asOf, function(r) { return r.subtotal; })
    - _lkSum(d.penjualan, AWAL, asOf, function(r) { return r.hpp; });
  const modalNet = _lkSum(d.modal, AWAL, asOf, function(r) { return r.jumlah; });
  const modalDisetor = _lkSum(d.modal, AWAL, asOf, function(r) { return r.jumlah > 0 ? r.jumlah : 0; });
  const prive = _lkSum(d.modal, AWAL, asOf, function(r) { return r.jumlah < 0 ? -r.jumlah : 0; });
  const lrKumulatif = _lkLabaRugi(d, AWAL, asOf);
  const labaDitahan = lrKumulatif.labaBersih;
  // Aset tetap yang masih dimiliki per asOf (dibeli ≤ asOf dan belum dijual ≤ asOf), sebesar harga beli
  const asetTetap = (d.aset || []).reduce(function(s, a) {
    const dimiliki = a.tglBeli <= asOf && !(a.tglJual && a.tglJual <= asOf);
    return s + (dimiliki ? a.hargaBeli : 0);
  }, 0);
  const totalAset = kas + piutang + persediaan + asetTetap;
  const bagiHasilKum = ak.bagiHasil;
  const totalEkuitas = modalNet + labaDitahan - bagiHasilKum;
  // Uang berputar (dana yang dialokasikan untuk berdagang) = modal net − uang yang dipakai beli aset
  // + uang yang kembali dari jual aset. Selisih posisi berputar dengan dana ini = laba usaha akumulasi.
  const asetDibeli = _lkAsetBeli(d, AWAL, asOf);
  const asetHasilJual = _lkAsetJual(d, AWAL, asOf, function(a) { return a.hargaJual; });
  const uangBerputar = modalNet - asetDibeli + asetHasilJual;
  const posisiBerputar = kas + persediaan + piutang - hutang;
  // Rincian piutang: porsi laba (margin belum tertagih) vs porsi modal (HPP).
  // Cicilan dianggap mengembalikan modal dulu → laba yang masih di piutang = min(sisa, margin) per nota.
  // Hanya rincian — labaRealisasi tetap memotong SELURUH piutang (konservatif).
  const angPiutangRef = {};
  d.angsuran.forEach(function(a) {
    if (a.jenis === 'Piutang' && a.ref && a.tgl <= asOf) angPiutangRef[a.ref] = (angPiutangRef[a.ref] || 0) + a.jumlah;
  });
  let labaPiutang = 0;
  d.penjualan.forEach(function(r) {
    if (r.tgl > asOf) return;
    const sisa = Math.max(0, r.total - r.bayarAwal - (angPiutangRef[r.id] || 0));
    labaPiutang += Math.min(sisa, Math.max(0, r.total - r.hpp));
  });
  labaPiutang = Math.max(0, Math.min(labaPiutang, piutang));
  const modalPiutang = piutang - labaPiutang;
  return {
    tanggal: asOf,
    kas: kas, piutang: piutang, labaPiutang: labaPiutang, modalPiutang: modalPiutang,
    persediaan: persediaan, asetTetap: asetTetap, totalAset: totalAset,
    uangBerputar: uangBerputar, asetDibeli: asetDibeli, asetHasilJual: asetHasilJual,
    posisiBerputar: posisiBerputar, labaUsahaAkumulasi: lrKumulatif.labaUsaha, labaRealisasi: posisiBerputar - piutang - uangBerputar, labaRugiAsetAkumulasi: lrKumulatif.labaRugiAset,
    hutang: hutang, totalKewajiban: hutang,
    modalDisetor: modalDisetor, prive: prive, bagiHasil: bagiHasilKum, labaDitahan: labaDitahan, totalEkuitas: totalEkuitas,
    totalKewajibanEkuitas: hutang + totalEkuitas,
    selisih: Math.round((totalAset - (hutang + totalEkuitas)) * 100) / 100
  };
}

// Endpoint baca-saja: memo per-request agar tiap sheet dibaca sekali (lihat _readOnly)
function getLaporanKeuangan(token, dari, sampai) {
  return _readOnly(() => _getLaporanKeuangan(token, dari, sampai));
}

function _getLaporanKeuangan(token, dari, sampai) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  try {
    if (!dari || !sampai) return { success: false, message: 'Periode wajib diisi' };
    if (dari > sampai) return { success: false, message: 'Tanggal awal tidak boleh setelah tanggal akhir' };

    const d = _lkLoad();
    const labaRugi = _lkLabaRugi(d, dari, sampai);

    const hari = _lkDaysBetween(dari, sampai) + 1;
    const prevSampai = _lkAddDays(dari, -1);
    const prevDari = _lkAddDays(prevSampai, -(hari - 1));
    const labaRugiPembanding = _lkLabaRugi(d, prevDari, prevSampai);

    const neraca = _lkPosisi(d, sampai);
    const neracaAwal = _lkPosisi(d, prevSampai);
    const arusKas = _lkArusKas(d, dari, sampai);
    arusKas.saldoAwal = neracaAwal.kas;
    arusKas.saldoAkhir = neracaAwal.kas + arusKas.kenaikanBersih;

    const perubahanModal = {
      saldoAwal: neracaAwal.totalEkuitas,
      tambahanModal: arusKas.modalMasuk,
      labaBersih: labaRugi.labaBersih,
      prive: arusKas.prive,
      bagiHasil: arusKas.bagiHasil,
      saldoAkhir: neraca.totalEkuitas
    };

    // Tren bulanan (maks. 12 bulan terakhir dalam periode)
    const trend = [];
    let cur = dari.slice(0, 7) + '-01';
    while (cur <= sampai) {
      const p = cur.split('-');
      const nextMonth = new Date(Date.UTC(+p[0], +p[1], 1)).toISOString().slice(0, 10);
      const mEnd = _lkAddDays(nextMonth, -1);
      const lr = _lkLabaRugi(d, cur < dari ? dari : cur, mEnd > sampai ? sampai : mEnd);
      trend.push({ bulan: cur.slice(0, 7), penjualan: lr.penjualanBersih, labaKotor: lr.labaKotor, labaBersih: lr.labaBersih });
      cur = nextMonth;
    }
    const trendBulanan = trend.slice(-12);

    // Stok aktual dari lot (sebagai kontrol terhadap persediaan hasil rekonstruksi)
    const persediaanAktual = getActiveLots().reduce(function(s, l) {
      return s + Number(l.SisaQty || 0) * Number(l.HargaBeli || 0);
    }, 0);

    const pb = labaRugi.penjualanBersih;
    const ringkasan = {
      omzet: pb, labaKotor: labaRugi.labaKotor, labaBersih: labaRugi.labaBersih,
      marginKotor: pb > 0 ? labaRugi.labaKotor / pb * 100 : 0,
      marginBersih: pb > 0 ? labaRugi.labaUsaha / pb * 100 : 0,  // dari laba usaha (tanpa jual aset)
      currentRatio: neraca.hutang > 0.5 ? (neraca.totalAset - neraca.asetTetap) / neraca.hutang : null,  // aset lancar saja
      perputaranPersediaan: neraca.persediaan > 0 ? labaRugi.hpp / neraca.persediaan : null,
      dso: pb > 0 ? neraca.piutang / pb * hari : null,
      hari: hari,
      persediaanAktual: persediaanAktual
    };

    return {
      success: true,
      data: {
        periode: { dari: dari, sampai: sampai, dariPembanding: prevDari, sampaiPembanding: prevSampai },
        labaRugi: labaRugi, labaRugiPembanding: labaRugiPembanding,
        neraca: neraca, arusKas: arusKas, perubahanModal: perubahanModal,
        ringkasan: ringkasan, trendBulanan: trendBulanan
      }
    };
  } catch (err) {
    return { success: false, message: 'Error: ' + err.message };
  }
}

// Aging hutang & piutang per tanggal (umur dihitung dari JatuhTempo, atau tanggal transaksi bila kosong)
// Endpoint baca-saja: memo per-request agar tiap sheet dibaca sekali (lihat _readOnly)
function getLaporanAging(token, tanggal) {
  return _readOnly(() => _getLaporanAging(token, tanggal));
}

function _getLaporanAging(token, tanggal) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  try {
    const asOf = tanggal || formatDate(new Date());
    const aktif = {};
    getActivePenjualan().forEach(function(p) { aktif[String(p.IDPenjualan)] = true; });
    getActivePembelian().forEach(function(p) { aktif[String(p.IDPembelian)] = true; });

    const BUCKETS = ['Belum Jatuh Tempo', '1-30 hari', '31-60 hari', '> 60 hari'];
    function bucketOf(days) { return days <= 0 ? 0 : days <= 30 ? 1 : days <= 60 ? 2 : 3; }

    const hasil = { Hutang: { rows: [], total: [0, 0, 0, 0] }, Piutang: { rows: [], total: [0, 0, 0, 0] } };
    getAllData(SHEETS.HUTANG_PIUTANG).forEach(function(h) {
      const jenis = String(h.Jenis || '');
      if (!hasil[jenis]) return;
      const ref = String(h.IDReferensi || '').trim();
      if (ref && !aktif[ref]) return;
      const sisa = Number(h.Sisa || 0);
      if (sisa <= 0.01 || String(h.Status) === 'Lunas') return;
      const basis = formatDate(h.JatuhTempo) || formatDate(h.Tanggal);
      const hari = _lkDaysBetween(basis, asOf);
      const b = bucketOf(hari);
      const pihak = String(h.Pihak || '-');
      let row = hasil[jenis].rows.filter(function(r) { return r.pihak === pihak; })[0];
      if (!row) { row = { pihak: pihak, bucket: [0, 0, 0, 0], total: 0 }; hasil[jenis].rows.push(row); }
      row.bucket[b] += sisa; row.total += sisa;
      hasil[jenis].total[b] += sisa;
    });
    ['Hutang', 'Piutang'].forEach(function(j) {
      hasil[j].rows.sort(function(a, b) { return b.total - a.total; });
      hasil[j].jumlah = hasil[j].total.reduce(function(s, v) { return s + v; }, 0);
    });
    return { success: true, data: { tanggal: asOf, buckets: BUCKETS, hutang: hasil.Hutang, piutang: hasil.Piutang } };
  } catch (err) {
    return { success: false, message: 'Error: ' + err.message };
  }
}

// ====== INVENTORY ======
function getInventory(token) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };

  const barang = getAllData(SHEETS.BARANG);
  const lots = getActiveLots();

  // Satu pass atas lots → agregat per KodeBarang (hindari nested filter O(barang × lots))
  const lotAgg = {};
  lots.forEach(l => {
    const sisa = Number(l.SisaQty || 0);
    if (sisa <= 0) return;
    const kode = l.KodeBarang;
    if (!lotAgg[kode]) lotAgg[kode] = { stok: 0, nilai: 0, jumlahLot: 0 };
    lotAgg[kode].stok += sisa;
    lotAgg[kode].nilai += sisa * Number(l.HargaBeli || 0);
    lotAgg[kode].jumlahLot += 1;
  });

  const result = barang.map(b => {
    const agg = lotAgg[b.KodeBarang] || { stok: 0, nilai: 0, jumlahLot: 0 };
    const totalStok = agg.stok;
    const nilaiStok = agg.nilai;
    const hppRata = totalStok > 0 ? nilaiStok / totalStok : 0;
    return {
      KodeBarang: b.KodeBarang,
      NamaBarang: b.NamaBarang,
      Kategori: b.Kategori,
      Satuan: b.Satuan,
      HargaJual: Number(b.HargaJual || 0),
      StokMinimum: Number(b.StokMinimum || 0),
      StokSekarang: totalStok,
      NilaiStok: nilaiStok,
      HPPRataRata: hppRata,
      JumlahLot: agg.jumlahLot,
      Status: b.Status,
      Gambar: b.Gambar || '',
      GambarUrl: gambarUrl_(b.Gambar),
      Alert: totalStok <= Number(b.StokMinimum || 0)
    };
  });
  return { success: true, data: result };
}

function getInventoryLots(token, kodeBarang) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };

  const lots = getActiveLots()
    .filter(l => !kodeBarang || l.KodeBarang === kodeBarang)
    .map(l => ({ ...l, Tanggal: formatDate(l.Tanggal) }))
    .sort((a, b) => new Date(a.Tanggal) - new Date(b.Tanggal));
  return { success: true, data: lots };
}

// ====== ANALISA (Admin) ======
/**
 * Agregat bulanan per barang untuk menu Analisa. Semua turunan (tren, musiman, ABC, stok lambat)
 * dihitung di frontend dari respons ini, jadi cukup satu panggilan per rentang tahun.
 * Return data:
 *  bulan : ['yyyy-MM', …] semua bulan dalam rentang (s/d bulan ini bila tahunSampai = tahun ini)
 *  barang: [{ k, n, kat, sat, stok, nilaiStok, lotTertua, jualTerakhir }]
 *  jual  : { kode: { 'yyyy-MM': [qty, omzet, hpp, jmlNota] } }  — omzet = SubTotal baris (sebelum diskon nota)
 *  beli  : { kode: { 'yyyy-MM': [qty, nilaiBeli] } }
 *  hariIni: 'yyyy-MM-dd'
 */
function getAnalisa(token, tahunDari, tahunSampai) {
  return _readOnly(() => _getAnalisa(token, tahunDari, tahunSampai));
}

function _getAnalisa(token, tahunDari, tahunSampai) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  try {
    const hariIni = formatDate(new Date());
    const thIni = Number(hariIni.substring(0, 4));
    let th2 = parseInt(tahunSampai, 10);
    let th1 = parseInt(tahunDari, 10);
    if (!(th2 >= 2000 && th2 <= 2100)) th2 = thIni;
    if (!(th1 >= 2000 && th1 <= 2100)) th1 = th2 - 2;
    if (th1 > th2) { const t = th1; th1 = th2; th2 = t; }
    if (th2 - th1 > 9) th1 = th2 - 9;
    const dari = th1 + '-01-01', sampai = th2 + '-12-31';
    const ymAkhir = th2 >= thIni ? hariIni.substring(0, 7) : th2 + '-12';

    const bulan = [];
    for (let y = th1; y <= th2; y++) {
      for (let m = 1; m <= 12; m++) {
        const ym = y + '-' + (m < 10 ? '0' : '') + m;
        if (ym > ymAkhir) break;
        bulan.push(ym);
      }
    }

    const r2 = n => Math.round(n * 100) / 100;
    const namaDetail = {};

    // Penjualan: tanggal header aktif → bulan; jualTerakhir dari seluruh riwayat
    const tglJual = {};
    getActivePenjualan().forEach(p => { tglJual[String(p.IDPenjualan)] = formatDate(p.Tanggal); });
    const jual = {}, jualTerakhir = {}, notaSeen = {};
    getAllData(SHEETS.PENJUALAN_DETAIL).forEach(d => {
      const id = String(d.IDPenjualan);
      const tgl = tglJual[id];
      if (!tgl) return;
      const kode = String(d.KodeBarang || '').trim();
      if (!kode) return;
      if (!namaDetail[kode]) namaDetail[kode] = d.NamaBarang;
      if (!jualTerakhir[kode] || tgl > jualTerakhir[kode]) jualTerakhir[kode] = tgl;
      if (tgl < dari || tgl > sampai) return;
      const ym = tgl.substring(0, 7);
      const per = jual[kode] || (jual[kode] = {});
      const c = per[ym] || (per[ym] = [0, 0, 0, 0]);
      c[0] += Number(d.Qty || 0);
      c[1] += Number(d.SubTotal || 0);
      c[2] += Number(d.HPP || 0);
      const nk = kode + '|' + id;
      if (!notaSeen[nk]) { notaSeen[nk] = true; c[3] += 1; }
    });

    // Pembelian
    const tglBeli = {};
    getActivePembelian().forEach(p => { tglBeli[String(p.IDPembelian)] = formatDate(p.Tanggal); });
    const beli = {};
    getAllData(SHEETS.PEMBELIAN_DETAIL).forEach(d => {
      const tgl = tglBeli[String(d.IDPembelian)];
      if (!tgl || tgl < dari || tgl > sampai) return;
      const kode = String(d.KodeBarang || '').trim();
      if (!kode) return;
      if (!namaDetail[kode]) namaDetail[kode] = d.NamaBarang;
      const qty = Number(d.Qty || 0);
      const nilai = (d.SubTotal !== '' && d.SubTotal != null && !isNaN(d.SubTotal))
        ? Number(d.SubTotal) : qty * Number(d.HargaBeli || 0);
      const per = beli[kode] || (beli[kode] = {});
      const c = per[tgl.substring(0, 7)] || (per[tgl.substring(0, 7)] = [0, 0]);
      c[0] += qty;
      c[1] += nilai;
    });

    // Stok sekarang & umur lot tertua
    const stok = {};
    getActiveLots().forEach(l => {
      const sisa = Number(l.SisaQty || 0);
      if (sisa <= 0) return;
      const kode = String(l.KodeBarang || '').trim();
      const s = stok[kode] || (stok[kode] = { stok: 0, nilai: 0, tertua: '' });
      s.stok += sisa;
      s.nilai += sisa * Number(l.HargaBeli || 0);
      const t = formatDate(l.Tanggal);
      if (t && (!s.tertua || t < s.tertua)) s.tertua = t;
    });

    const barang = [];
    const ada = {};
    const tambah = (kode, nama, kat, sat) => {
      if (!kode || ada[kode]) return;
      ada[kode] = true;
      const s = stok[kode] || { stok: 0, nilai: 0, tertua: '' };
      barang.push({
        k: kode, n: String(nama || kode), kat: String(kat || ''), sat: String(sat || ''),
        stok: r2(s.stok), nilaiStok: Math.round(s.nilai), lotTertua: s.tertua,
        jualTerakhir: jualTerakhir[kode] || ''
      });
    };
    getAllData(SHEETS.BARANG).forEach(b =>
      tambah(String(b.KodeBarang || '').trim(), b.NamaBarang, b.Kategori, b.Satuan));
    // Barang yang sudah dihapus dari master tetap tampil bila punya riwayat
    Object.keys(namaDetail).forEach(k => tambah(k, namaDetail[k], '', ''));

    // Bulatkan agar payload kecil
    [jual, beli].forEach(obj => Object.keys(obj).forEach(k => Object.keys(obj[k]).forEach(ym => {
      obj[k][ym] = obj[k][ym].map(r2);
    })));

    return {
      success: true,
      data: { tahunDari: th1, tahunSampai: th2, hariIni: hariIni, bulan: bulan, barang: barang, jual: jual, beli: beli }
    };
  } catch (err) {
    return { success: false, message: 'Error: ' + err.message };
  }
}

// ====== DASHBOARD ======
/**
 * Data awal setelah login dalam SATU panggilan server (dulu 3: getMyFoto, getSettingsForUser,
 * getDashboard). Return { success, settings, fotoUrl, dashboard } — dashboard berbentuk sama
 * dengan respons getDashboard.
 */
function getBootstrap(token, period) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  return _readOnly(() => {
    const u = findUserRow_(auth.user.username);
    return {
      success: true,
      settings: getSettings(),
      fotoUrl: gambarUrl_(u.foto),
      user: { namaLengkap: u.nama || '', role: auth.user.role },  // identitas bisa diubah Admin kapan saja
      dashboard: _getDashboard(token, period || 'today')
    };
  });
}

/**
 * Ambil data banyak halaman dalam SATU eksekusi server (prefetch semua menu setelah login).
 * requests = [{ fn, args }] — fn wajib ada di whitelist BATCH_FNS (fungsi baca-saja).
 * Semua fungsi berjalan di dalam satu _readOnly → setiap sheet dibaca sekali untuk semua halaman.
 * Return { success, results: [respons per request, urutan sama] }.
 */
const BATCH_FNS = {
  getDashboard: getDashboard, getBarang: getBarang, getInventory: getInventory,
  getPenjualan: getPenjualan, getPembelian: getPembelian, getHutangPiutang: getHutangPiutang,
  getModal: getModal, getPemasukanLain: getPemasukanLain, getPengeluaranLain: getPengeluaranLain,
  getAsetTetap: getAsetTetap, getLaporanKeuangan: getLaporanKeuangan,
  getKondisiSaatIni: getKondisiSaatIni, getCekHarianHistory: getCekHarianHistory,
  getUsers: getUsers, getSettingsForUser: getSettingsForUser, getKontak: getKontak,
  getPoinInfo: getPoinInfo, getPenukaran: getPenukaran, getOrders: getOrders
};
function getBatch(token, requests) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  if (!Array.isArray(requests)) return { success: false, message: 'Request tidak valid' };
  return _readOnly(() => ({
    success: true,
    results: requests.slice(0, 30).map(r => {
      const fn = r && Object.prototype.hasOwnProperty.call(BATCH_FNS, r.fn) ? BATCH_FNS[r.fn] : null;
      if (!fn) return { success: false, message: 'Fungsi tidak diizinkan: ' + (r && r.fn) };
      try {
        return fn.apply(null, [token].concat(Array.isArray(r.args) ? r.args : []));
      } catch (err) {
        return { success: false, message: 'Error: ' + err.message };
      }
    })
  }));
}

// Endpoint baca-saja: memo per-request agar tiap sheet dibaca sekali (lihat _readOnly)
function getDashboard(token, period, customDari, customSampai) {
  return _readOnly(() => _getDashboard(token, period, customDari, customSampai));
}

function _getDashboard(token, period, customDari, customSampai) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };

  // Tentukan range tanggal
  const now = new Date();
  let dari, sampai;
  if (period === 'today') {
    dari = new Date(now); dari.setHours(0, 0, 0, 0);
    sampai = new Date(now); sampai.setHours(23, 59, 59, 999);
  } else if (period === 'week') {
    dari = new Date(now); dari.setDate(now.getDate() - 6); dari.setHours(0, 0, 0, 0);
    sampai = new Date(now); sampai.setHours(23, 59, 59, 999);
  } else if (period === 'month') {
    dari = new Date(now.getFullYear(), now.getMonth(), 1);
    sampai = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    sampai.setHours(23, 59, 59, 999);
  } else if (period === 'year') {
    dari = new Date(now.getFullYear(), 0, 1);
    sampai = new Date(now.getFullYear(), 11, 31, 23, 59, 59, 999);
  } else {
    dari = customDari ? new Date(customDari) : new Date(now.getFullYear(), now.getMonth(), 1);
    sampai = customSampai ? new Date(customSampai) : new Date(now);
    sampai.setHours(23, 59, 59, 999);
  }

  // Perbandingan string yyyy-MM-dd (WITA) — sama dengan _lkLabaRugi di bawah,
  // supaya entri bercap jam (mis. sebelum 08:00) tidak terlewat di hari pertama periode
  const isPreset = ['today', 'week', 'month', 'year'].includes(period);
  const dariStr = !isPreset && customDari ? String(customDari) : formatDate(dari);
  const sampaiStr = !isPreset && customSampai ? String(customSampai) : formatDate(sampai);
  const inRange = (d) => _inRangeStr(d, dariStr, sampaiStr);

  // Penjualan
  const penjualan = getActivePenjualan().filter(p => inRange(p.Tanggal));
  const totalPenjualan = penjualan.reduce((s, p) => s + Number(p.Total || 0), 0);
  const totalHPP = penjualan.reduce((s, p) => s + Number(p.TotalHPP || 0), 0);
  const totalLaba = penjualan.reduce((s, p) => s + _labaKotorPenjualan(p), 0);
  const jumlahTransaksi = penjualan.length;

  // Pembelian
  const pembelian = getActivePembelian().filter(p => inRange(p.Tanggal));
  const totalPembelian = pembelian.reduce((s, p) => s + Number(p.Total || 0), 0);

  // Pemasukan & Pengeluaran lain
  const pemasukanLain = getAllData(SHEETS.PEMASUKAN_LAIN).filter(p => inRange(p.Tanggal));
  const totalPemasukanLain = pemasukanLain.reduce((s, p) => s + Number(p.Jumlah || 0), 0);
  const pengeluaranLain = getAllData(SHEETS.PENGELUARAN_LAIN).filter(p => inRange(p.Tanggal));
  // Bagi hasil = distribusi laba, bukan pengeluaran: dijumlah terpisah
  const jumlahKas = list => list.reduce((s, p) => s + Number(p.Jumlah || 0), 0);
  const totalPengeluaranLain = jumlahKas(pengeluaranLain.filter(p => !_isBagiHasil(p.Kategori)));
  const totalBagiHasil = jumlahKas(pengeluaranLain.filter(p => _isBagiHasil(p.Kategori)));

  // Laba usaha & laba bersih memakai rumus yang SAMA dengan Laporan Keuangan
  // (termasuk biaya lain pembelian sebagai beban; laba/rugi jual aset dipisah).
  const lk = _lkLoad();
  const lr = _lkLabaRugi(lk, dariStr, sampaiStr);
  const labaUsaha = lr.labaUsaha;
  const labaRugiAset = lr.labaRugiAset;
  const labaBersih = lr.labaBersih;
  const posisi = _lkPosisi(lk, formatDate(now));

  // Hutang & Piutang outstanding (semua waktu)
  const hp = getAllData(SHEETS.HUTANG_PIUTANG);
  const totalHutang = hp.filter(h => h.Jenis === 'Hutang' && h.Status === 'Belum Lunas')
    .reduce((s, h) => s + Number(h.Sisa || 0), 0);
  const totalPiutang = hp.filter(h => h.Jenis === 'Piutang' && h.Status === 'Belum Lunas')
    .reduce((s, h) => s + Number(h.Sisa || 0), 0);

  // Modal total
  const modal = getAllData(SHEETS.MODAL);
  const totalModal = modal.reduce((s, m) => s + Number(m.Jumlah || 0), 0);

  // Inventory
  const lots = getActiveLots();
  const nilaiStokTotal = lots.reduce((s, l) =>
    s + Number(l.SisaQty || 0) * Number(l.HargaBeli || 0), 0);

  // Trend harian (untuk chart)
  const trend = {};
  const trendKeys = [];
  let cur = new Date(dari);
  while (cur <= sampai) {
    const key = formatDate(cur);
    trend[key] = { tanggal: key, penjualan: 0, pembelian: 0, laba: 0 };
    trendKeys.push(key);
    cur.setDate(cur.getDate() + 1);
  }
  penjualan.forEach(p => {
    const key = formatDate(new Date(p.Tanggal));
    if (trend[key]) {
      trend[key].penjualan += Number(p.Total || 0);
      trend[key].laba += _labaKotorPenjualan(p);
    }
  });
  pembelian.forEach(p => {
    const key = formatDate(new Date(p.Tanggal));
    if (trend[key]) trend[key].pembelian += Number(p.Total || 0);
  });
  const trendArr = trendKeys.map(k => trend[k]);

  // Top barang terjual
  const detail = getAllData(SHEETS.PENJUALAN_DETAIL);
  const penjualanIDs = new Set(penjualan.map(p => p.IDPenjualan));
  const detailFiltered = detail.filter(d => penjualanIDs.has(d.IDPenjualan));
  const topMap = {};
  detailFiltered.forEach(d => {
    if (!topMap[d.KodeBarang]) {
      topMap[d.KodeBarang] = {
        kode: d.KodeBarang, nama: d.NamaBarang,
        qty: 0, total: 0, laba: 0
      };
    }
    topMap[d.KodeBarang].qty += Number(d.Qty || 0);
    topMap[d.KodeBarang].total += Number(d.SubTotal || 0);
    topMap[d.KodeBarang].laba += Number(d.Laba || 0);
  });
  // Master barang dibaca sekali: untuk gambar Top Barang dan daftar stok alert.
  const barangAll = getAllData(SHEETS.BARANG);
  const gambarMap = {};
  barangAll.forEach(b => { gambarMap[b.KodeBarang] = b.Gambar || ''; });
  const topBarang = Object.values(topMap)
    .sort((a, b) => b.qty - a.qty).slice(0, 10)
    .map(t => Object.assign(t, { Gambar: gambarMap[t.kode] || '', GambarUrl: gambarUrl_(gambarMap[t.kode]) }));

  // Stok alert — pakai ulang `lots` yang sudah dibaca di atas (hindari getInventory
  // yang membaca ulang sheet Barang + InventoryLot).
  const stokMap = {};
  lots.forEach(l => {
    const sisa = Number(l.SisaQty || 0);
    if (sisa <= 0) return;
    stokMap[l.KodeBarang] = (stokMap[l.KodeBarang] || 0) + sisa;
  });
  const stokAlert = barangAll
    .map(b => {
      const totalStok = stokMap[b.KodeBarang] || 0;
      return {
        KodeBarang: b.KodeBarang,
        NamaBarang: b.NamaBarang,
        Satuan: b.Satuan,
        StokMinimum: Number(b.StokMinimum || 0),
        StokSekarang: totalStok,
        Status: b.Status,
        Gambar: b.Gambar || '',
        GambarUrl: gambarUrl_(b.Gambar),
        Alert: totalStok <= Number(b.StokMinimum || 0)
      };
    })
    .filter(i => i.Alert && i.Status === 'Aktif');

  return {
    success: true,
    data: {
      period: period,
      dari: formatDate(dari),
      sampai: formatDate(sampai),
      totalPenjualan: totalPenjualan,
      totalHPP: totalHPP,
      totalLaba: totalLaba,
      labaBersih: labaBersih,
      labaUsaha: labaUsaha,
      labaRugiAset: labaRugiAset,
      biayaPembelian: lr.beban.filter(b => b.kategori.indexOf('Biaya Pembelian') === 0).reduce((s, b) => s + b.jumlah, 0),
      uangBerputar: posisi.uangBerputar,
      posisiBerputar: posisi.posisiBerputar,
      labaUsahaAkumulasi: posisi.posisiBerputar - posisi.uangBerputar,  // sisa setelah bagi hasil
      asetTetap: posisi.asetTetap,
      jumlahTransaksi: jumlahTransaksi,
      totalPembelian: totalPembelian,
      totalPemasukanLain: totalPemasukanLain,
      totalPengeluaranLain: totalPengeluaranLain,
      totalBagiHasil: totalBagiHasil,
      totalHutang: totalHutang,
      totalPiutang: totalPiutang,
      dasarBatasPiutang: posisi.kas + posisi.persediaan,
      totalModal: totalModal,
      nilaiStokTotal: nilaiStokTotal,
      trend: trendArr,
      topBarang: topBarang,
      stokAlert: stokAlert,
      insight: _insight(period, dariStr, sampaiStr, lk, posisi, lots)
    }
  };
}

// ====== BAGI HASIL LABA REALISASI ======
// Konfigurasi di Settings key 'bagiHasil' = JSON [{nama, persen}, ...] (diatur admin di Pengaturan).
function _bagiHasilConfig() {
  let arr = [];
  try { arr = JSON.parse(String(getSettings().bagiHasil || '[]')); } catch (e) { arr = []; }
  if (!Array.isArray(arr)) arr = [];
  return arr
    .map(function(r) { return { nama: String((r && r.nama) || '').trim(), persen: Number(r && r.persen) || 0 }; })
    .filter(function(r) { return r.nama && r.persen > 0; });
}

// Laba dibulatkan ke rupiah terdekat (bukan floor, agar sisa pecahan < 0,5 dan tampil Rp 0); porsi = floor(laba × persen); sisa pembulatan masuk ke penerima pertama agar total pas.
function _hitungBagiHasil(labaRealisasi) {
  const config = _bagiHasilConfig();
  const totalPersen = Math.round(config.reduce(function(s, r) { return s + r.persen; }, 0) * 100) / 100;
  const laba = Math.round(Math.max(0, Number(labaRealisasi) || 0));
  const porsi = config.map(function(r) { return { nama: r.nama, persen: r.persen, jumlah: Math.floor(laba * r.persen / 100) }; });
  const total = porsi.reduce(function(s, r) { return s + r.jumlah; }, 0);
  if (porsi.length && totalPersen === 100) porsi[0].jumlah += (laba - total);
  return {
    config: config, totalPersen: totalPersen, valid: porsi.length > 0 && totalPersen === 100,
    laba: laba, porsi: porsi
  };
}

/**
 * Pindahkan pembagian laba realisasi ke Pengeluaran Lain (kategori 'Bagi Hasil', satu baris per penerima).
 * Laporan memperlakukannya sebagai distribusi laba (bukan beban). Kas turun → Laba Realisasi kembali 0.
 * Angka dihitung ulang di server.
 */
function bagiLabaRealisasi(token, labaDiharapkan) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    const pos = _lkPosisi(_lkLoad(), formatDate(new Date()));
    const hasil = _hitungBagiHasil(pos.labaRealisasi);
    if (!hasil.valid) {
      return { success: false, message: 'Pembagian belum valid: total persen harus tepat 100% (sekarang ' + hasil.totalPersen + '%). Atur di menu Pengaturan.' };
    }
    if (hasil.laba <= 0) return { success: false, message: 'Laba realisasi belum ada (Rp 0 atau negatif), tidak ada yang dibagi.' };
    // Angka yang dikonfirmasi user harus sama dengan hitungan server saat ini
    if (labaDiharapkan != null && Number(labaDiharapkan) !== hasil.laba) {
      return { success: false, message: 'Laba realisasi berubah sejak halaman dibuka (sekarang Rp ' + hasil.laba.toLocaleString('id-ID') + '). Muat ulang lalu ulangi.' };
    }
    if (pos.kas + 0.5 < hasil.laba) {
      return { success: false, message: 'Kas tidak cukup untuk dibagikan: kas Rp ' + Math.round(pos.kas).toLocaleString('id-ID') + ', bagi hasil Rp ' + hasil.laba.toLocaleString('id-ID') + '.' };
    }
    const tgl = new Date();
    const sheet = getSheet(SHEETS.PENGELUARAN_LAIN);
    hasil.porsi.forEach(function(r) {
      if (r.jumlah <= 0) return;
      sheet.appendRow([
        generateId('PE'), tgl, KATEGORI_BAGI_HASIL, r.jumlah, r.nama,
        'Bagi hasil laba realisasi ' + formatDate(tgl) + ' (' + r.persen + '%)',
        auth.user.username, new Date()
      ]);
    });
    logActivity(auth.user.username, 'BAGI_HASIL', 'Rp ' + hasil.laba + ' → ' +
      hasil.porsi.map(function(r) { return r.nama + ' ' + r.jumlah; }).join(', '));
    return { success: true, message: 'Bagi hasil Rp ' + hasil.laba.toLocaleString('id-ID') + ' dipindahkan ke pengeluaran', porsi: hasil.porsi };
  } finally {
    lock.releaseLock();
  }
}

// ====== SETTINGS ======
function getSettings() {
  const data = getAllData(SHEETS.SETTINGS);
  const result = {};
  data.forEach(d => { result[d.Key] = d.Value; });
  return result;
}

function getSettingsForUser(token) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  return { success: true, data: getSettings() };
}

function updateSettings(token, settings) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };

  const sheet = getSheet(SHEETS.SETTINGS);
  const data = sheet.getDataRange().getValues();
  Object.keys(settings).forEach(key => {
    let found = false;
    for (let i = 1; i < data.length; i++) {
      if (data[i][0] === key) {
        sheet.getRange(i + 1, 2).setValue(settings[key]);
        found = true;
        break;
      }
    }
    if (!found) {
      sheet.appendRow([key, settings[key]]);
    }
  });
  _buangToko();
  logActivity(auth.user.username, 'UPDATE_SETTINGS', JSON.stringify(settings));
  return { success: true, message: 'Pengaturan berhasil disimpan' };
}

// ====== CEK HARIAN — Snapshot kondisi saat ini ======

/**
 * Hitung kondisi saat ini menurut LAPORAN/sistem.
 * Return: stok per barang, hutang outstanding, piutang outstanding,
 *         saldo kas teoretis (akumulasi modal + transaksi tunai).
 */
// Endpoint baca-saja: memo per-request agar tiap sheet dibaca sekali (lihat _readOnly)
function getKondisiSaatIni(token) {
  return _readOnly(() => _getKondisiSaatIni(token));
}

function _getKondisiSaatIni(token) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };

  // 1. INVENTORY (semua barang yang masih punya stok)
  const barang = getAllData(SHEETS.BARANG);
  const lots = getActiveLots();
  const stokMap = {};
  const nilaiMap = {};
  lots.forEach(lot => {
    const sisa = Number(lot.SisaQty || 0);
    if (sisa <= 0) return;
    if (!stokMap[lot.KodeBarang]) {
      stokMap[lot.KodeBarang] = 0;
      nilaiMap[lot.KodeBarang] = 0;
    }
    stokMap[lot.KodeBarang] += sisa;
    nilaiMap[lot.KodeBarang] += sisa * Number(lot.HargaBeli || 0);
  });
  const inventoryList = barang
    .filter(b => (stokMap[b.KodeBarang] || 0) > 0)
    .map(b => ({
      kode: b.KodeBarang,
      nama: b.NamaBarang,
      satuan: b.Satuan,
      stokLaporan: stokMap[b.KodeBarang] || 0,
      nilaiLaporan: nilaiMap[b.KodeBarang] || 0,
      hargaBeliRata: stokMap[b.KodeBarang] > 0 ?
        (nilaiMap[b.KodeBarang] / stokMap[b.KodeBarang]) : 0
    }))
    .sort((a, b) => a.nama.localeCompare(b.nama));
  const totalNilaiStok = inventoryList.reduce((s, i) => s + i.nilaiLaporan, 0);

  // 2. HUTANG OUTSTANDING (per record)
  const hp = getAllData(SHEETS.HUTANG_PIUTANG);
  const hutangList = hp
    .filter(d => d.Jenis === 'Hutang' && d.Status === 'Belum Lunas' && Number(d.Sisa) > 0)
    .map(d => ({
      id: d.IDHutangPiutang,
      tanggal: formatDate(d.Tanggal),
      pihak: d.Pihak,
      ref: d.IDReferensi,
      sisaLaporan: Number(d.Sisa)
    }))
    .sort((a, b) => new Date(a.tanggal) - new Date(b.tanggal));
  const totalHutang = hutangList.reduce((s, h) => s + h.sisaLaporan, 0);

  const piutangList = hp
    .filter(d => d.Jenis === 'Piutang' && d.Status === 'Belum Lunas' && Number(d.Sisa) > 0)
    .map(d => ({
      id: d.IDHutangPiutang,
      tanggal: formatDate(d.Tanggal),
      pihak: d.Pihak,
      ref: d.IDReferensi,
      sisaLaporan: Number(d.Sisa)
    }))
    .sort((a, b) => new Date(a.tanggal) - new Date(b.tanggal));
  const totalPiutang = piutangList.reduce((s, p) => s + p.sisaLaporan, 0);

  // 3. SALDO KAS & UANG BERPUTAR — dihitung dengan rumus yang SAMA dengan Laporan Keuangan
  // (_lkPosisi): kas = modal net + uang penjualan diterima (DP + angsuran piutang) + pemasukan lain
  //   − uang dibayar ke supplier (DP + angsuran hutang, termasuk biaya lain/ongkir) − pengeluaran lain
  //   − beli aset tetap + hasil jual aset tetap.
  // Rumus lama (modal − stok + laba − sisa piutang) salah bila ada hutang supplier belum lunas
  // atau biaya lain di pembelian.
  const today = formatDate(new Date());
  const lk = _lkLoad();
  const pos = _lkPosisi(lk, today);
  const ak = _lkArusKas(lk, '0000-00-00', today);
  const saldoKasLaporan = pos.kas;

  return {
    success: true,
    data: {
      tanggalCek: today,
      inventory: inventoryList,
      totalNilaiStok: totalNilaiStok,
      hutang: hutangList,
      totalHutang: totalHutang,
      piutang: piutangList,
      totalPiutang: totalPiutang,
      saldoKasLaporan: saldoKasLaporan,
      asetTetap: pos.asetTetap,
      breakdownKas: {
        modalNet: ak.modalMasuk - ak.prive,
        penerimaanPenjualan: ak.penerimaanPenjualan + ak.pelunasanPiutang,
        pemasukanLain: ak.pemasukanLain,
        pembayaranPembelian: ak.pembayaranPembelian + ak.pelunasanHutang,
        pengeluaranLain: ak.bebanLain,
        bagiHasil: ak.bagiHasil,
        pembelianAset: ak.pembelianAset,
        penjualanAset: ak.penjualanAset
      },
      uangBerputar: {
        modalNet: ak.modalMasuk - ak.prive,
        asetDibeli: pos.asetDibeli,
        asetHasilJual: pos.asetHasilJual,
        uangBerputar: pos.uangBerputar,
        kas: pos.kas,
        persediaan: pos.persediaan,
        piutang: pos.piutang,
        labaPiutang: pos.labaPiutang,
        modalPiutang: pos.modalPiutang,
        hutang: pos.hutang,
        posisiBerputar: pos.posisiBerputar,
        labaUsahaAkumulasi: pos.posisiBerputar - pos.uangBerputar,  // sisa setelah bagi hasil
        labaUsahaSebelumBagi: pos.posisiBerputar - pos.uangBerputar + pos.bagiHasil,
        labaTanpaPiutang: pos.labaRealisasi,
        bagiHasilSudahDibagi: pos.bagiHasil,
        labaRugiAsetAkumulasi: pos.labaRugiAsetAkumulasi,
        persediaanLot: totalNilaiStok,
        bagiHasil: _hitungBagiHasil(pos.labaRealisasi)
      }
    }
  };
}

/**
 * Simpan hasil cek harian (snapshot laporan + aktual yang diisi user).
 * data berisi:
 *   tanggal, catatan,
 *   saldoKasLaporan, saldoKasAktual,
 *   totalNilaiStokLaporan, totalNilaiStokAktual,
 *   totalHutangLaporan, totalHutangAktual,
 *   totalPiutangLaporan, totalPiutangAktual,
 *   inventoryDetail: [{kode, nama, stokLaporan, stokAktual, nilaiLaporan, nilaiAktual}],
 *   hutangDetail:    [{id, pihak, sisaLaporan, sisaAktual}],
 *   piutangDetail:   [{id, pihak, sisaLaporan, sisaAktual}]
 */
function saveCekHarian(token, data) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);

    const headerSheet = getSheet(SHEETS.CEK_HARIAN);
    const cid = _idDariKlien(data, 'CK');
    const lama = _hasilSebelumnya(auth.user.username, cid, data, headerSheet, 'idCek');
    if (lama) return lama;

    const idCek = cid || ('CK-' + Utilities.formatDate(new Date(), 'Asia/Makassar', 'yyyyMMdd-HHmmss') + '-' + _rnd3());
    const tgl = data.tanggal ? new Date(data.tanggal) : new Date();

    const selisihKas = Number(data.saldoKasAktual || 0) - Number(data.saldoKasLaporan || 0);
    const selisihStok = Number(data.totalNilaiStokAktual || 0) - Number(data.totalNilaiStokLaporan || 0);
    const selisihHutang = Number(data.totalHutangAktual || 0) - Number(data.totalHutangLaporan || 0);
    const selisihPiutang = Number(data.totalPiutangAktual || 0) - Number(data.totalPiutangLaporan || 0);

    // Baris tujuan dihitung sebelum menulis → semua tulisan dikirim sekali
    const detailSheet = getSheet(SHEETS.CEK_HARIAN_DETAIL);
    const headerStart = headerSheet.getLastRow() + 1;
    const detailStart = detailSheet.getLastRow() + 1;

    // Header — urutan kolom = Setup.gs → CekHarian
    const header = {
      IDCek: idCek, Tanggal: tgl,
      SaldoKasLaporan: Number(data.saldoKasLaporan || 0), SaldoKasAktual: Number(data.saldoKasAktual || 0), SelisihKas: selisihKas,
      NilaiStokLaporan: Number(data.totalNilaiStokLaporan || 0), NilaiStokAktual: Number(data.totalNilaiStokAktual || 0), SelisihStok: selisihStok,
      TotalHutangLaporan: Number(data.totalHutangLaporan || 0), TotalHutangAktual: Number(data.totalHutangAktual || 0), SelisihHutang: selisihHutang,
      TotalPiutangLaporan: Number(data.totalPiutangLaporan || 0), TotalPiutangAktual: Number(data.totalPiutangAktual || 0), SelisihPiutang: selisihPiutang,
      Catatan: data.catatan || '', DibuatOleh: auth.user.username, DibuatPada: new Date()
    };
    _appendRows(headerSheet, [[
      header.IDCek, header.Tanggal,
      header.SaldoKasLaporan, header.SaldoKasAktual, header.SelisihKas,
      header.NilaiStokLaporan, header.NilaiStokAktual, header.SelisihStok,
      header.TotalHutangLaporan, header.TotalHutangAktual, header.SelisihHutang,
      header.TotalPiutangLaporan, header.TotalPiutangAktual, header.SelisihPiutang,
      header.Catatan, header.DibuatOleh, header.DibuatPada
    ]], headerStart);

    // Detail
    // Semua baris detail dikumpulkan lalu ditulis sekaligus (1 round-trip, dulu 1 per baris)
    const detailRows = [];
    if (data.inventoryDetail && data.inventoryDetail.length) {
      data.inventoryDetail.forEach(it => {
        detailRows.push([
          idCek, 'Inventory', it.kode || '', it.nama || '',
          Number(it.stokLaporan || 0), Number(it.stokAktual || 0),
          Number(it.stokAktual || 0) - Number(it.stokLaporan || 0),
          Number(it.nilaiLaporan || 0), Number(it.nilaiAktual || 0),
          Number(it.nilaiAktual || 0) - Number(it.nilaiLaporan || 0),
          it.catatan || ''
        ]);
      });
    }
    if (data.hutangDetail && data.hutangDetail.length) {
      data.hutangDetail.forEach(it => {
        detailRows.push([
          idCek, 'Hutang', it.id || '', it.pihak || '',
          1, 1, 0,
          Number(it.sisaLaporan || 0), Number(it.sisaAktual || 0),
          Number(it.sisaAktual || 0) - Number(it.sisaLaporan || 0),
          it.catatan || ''
        ]);
      });
    }
    if (data.piutangDetail && data.piutangDetail.length) {
      data.piutangDetail.forEach(it => {
        detailRows.push([
          idCek, 'Piutang', it.id || '', it.pihak || '',
          1, 1, 0,
          Number(it.sisaLaporan || 0), Number(it.sisaAktual || 0),
          Number(it.sisaAktual || 0) - Number(it.sisaLaporan || 0),
          it.catatan || ''
        ]);
      });
    }
    _appendRows(detailSheet, detailRows, detailStart);

    logActivity(auth.user.username, 'CEK_HARIAN', idCek +
      ' selisih kas: ' + selisihKas + ', stok: ' + selisihStok);
    // Baris riwayat (bentuk elemen getCekHarianHistory().data) → frontend tanpa baca ulang
    const hasil = {
      success: true, message: 'Cek harian berhasil disimpan', idCek: idCek,
      row: Object.assign({}, header, { Tanggal: formatDate(header.Tanggal), DibuatPada: formatDateTime(header.DibuatPada) })
    };
    _ingatHasil(auth.user.username, cid, hasil, hasil);
    return hasil;
  } finally {
    lock.releaseLock();
  }
}

function getCekHarianHistory(token) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };

  const data = getAllData(SHEETS.CEK_HARIAN)
    .map(d => ({ ...d, Tanggal: formatDate(d.Tanggal), DibuatPada: formatDateTime(d.DibuatPada) }))
    .sort((a, b) => new Date(b.Tanggal) - new Date(a.Tanggal));
  return { success: true, data: data };
}

function getCekHarianDetail(token, idCek) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };

  const header = getAllData(SHEETS.CEK_HARIAN).find(d => d.IDCek === idCek);
  const detail = getAllData(SHEETS.CEK_HARIAN_DETAIL).filter(d => d.IDCek === idCek);
  return {
    success: true,
    header: header ? { ...header, Tanggal: formatDate(header.Tanggal), DibuatPada: formatDateTime(header.DibuatPada) } : null,
    detail: detail
  };
}

// ====== EDIT / DELETE TRANSAKSI (ADMIN ONLY) ======
// Logika utama: rollback efek transaksi lama, lalu apply transaksi baru.

/**
 * Cek apakah lot-lot dari sebuah pembelian masih bisa dimodifikasi.
 * Lot tidak bisa dimodifikasi kalau SisaQty < QtyAwal (artinya sudah ada penjualan yang pakai).
 */
/** True bila hutang/piutang yang mereferensikan transaksi ini sudah punya angsuran. */
function _refPunyaAngsuran(idRef) {
  const ref = String(idRef || '').trim();
  const hpIds = {};
  getAllData(SHEETS.HUTANG_PIUTANG).forEach(h => {
    if (String(h.IDReferensi || '').trim() === ref) hpIds[String(h.IDHutangPiutang).trim()] = true;
  });
  if (Object.keys(hpIds).length === 0) return false;
  return getAllData(SHEETS.ANGSURAN).some(a => hpIds[String(a.IDHutangPiutang).trim()]);
}

/**
 * StatusRecord transaksi (Pembelian/Penjualan) berdasarkan ID.
 * Return 'Aktif' / 'Dihapus' / null (tidak ditemukan).
 */
function _statusRecord(sheetName, idColName, id) {
  const data = getSheet(sheetName).getDataRange().getValues();
  const headers = data[0];
  const idIdx = headers.indexOf(idColName);
  const stIdx = headers.indexOf('StatusRecord');
  const target = String(id || '').trim();
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][idIdx]).trim() === target) {
      return String((stIdx >= 0 && data[i][stIdx]) || 'Aktif');
    }
  }
  return null;
}

/** Pesan error bila transaksi tidak ada / bukan Aktif; '' bila boleh diproses. */
function _tolakBilaTidakAktif(sheetName, idColName, id, label) {
  const st = _statusRecord(sheetName, idColName, id);
  if (st === null) return label + ' tidak ditemukan';
  if (st !== 'Aktif') return label + ' ini sudah dihapus. Muat ulang halaman.';
  return '';
}

function _pembelianLotsAdaPenjualan(idPembelian) {
  const allLots = getAllData(SHEETS.INVENTORY_LOT);
  const myLots = allLots.filter(l => String(l.IDPembelian).trim() === String(idPembelian).trim()
    && String(l.Status || 'Aktif') === 'Aktif');
  for (let i = 0; i < myLots.length; i++) {
    if (Number(myLots[i].SisaQty) < Number(myLots[i].QtyAwal)) {
      return true; // ada qty yang sudah keluar
    }
  }
  return false;
}

/**
 * Soft-delete pembelian. Rollback efek: tandai lot terkait sebagai 'Dihapus',
 * hapus hutang terkait (kalau ada), update status pembelian.
 */
function deletePembelian(token, idPembelian) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);

    const id = String(idPembelian || '').trim();
    const tolak = _tolakBilaTidakAktif(SHEETS.PEMBELIAN, 'IDPembelian', id, 'Pembelian');
    if (tolak) return { success: false, message: tolak };
    if (_pembelianLotsAdaPenjualan(id)) {
      return { success: false, message: 'Tidak bisa hapus: lot dari pembelian ini sudah dipakai untuk penjualan. Hapus penjualan terkait dulu.' };
    }
    if (_refPunyaAngsuran(id)) {
      return { success: false, message: 'Tidak bisa hapus: hutang pembelian ini sudah punya angsuran. Menghapus akan menghilangkan pembayaran ke supplier dari kas.' };
    }

    const pembelianSheet = getSheet(SHEETS.PEMBELIAN);
    const pbData = pembelianSheet.getDataRange().getValues();
    const pbHeaders = pbData[0];
    const pbIdIdx = pbHeaders.indexOf('IDPembelian');
    const pbStatusIdx = pbHeaders.indexOf('StatusRecord');
    const pbDelByIdx = pbHeaders.indexOf('DihapusOleh');
    const pbDelOnIdx = pbHeaders.indexOf('DihapusPada');

    let foundRow = -1;
    for (let i = 1; i < pbData.length; i++) {
      if (String(pbData[i][pbIdIdx]).trim() === id) { foundRow = i + 1; break; }
    }
    if (foundRow === -1) return { success: false, message: 'Pembelian tidak ditemukan' };

    pembelianSheet.getRange(foundRow, pbStatusIdx + 1).setValue('Dihapus');
    pembelianSheet.getRange(foundRow, pbDelByIdx + 1).setValue(auth.user.username);
    pembelianSheet.getRange(foundRow, pbDelOnIdx + 1).setValue(new Date());

    // Tandai lot AKTIF dari pembelian ini sebagai 'Dihapus' (lot 'Diganti' hasil edit dibiarkan)
    const lotSheet = getSheet(SHEETS.INVENTORY_LOT);
    const lotData = lotSheet.getDataRange().getValues();
    const lotHeaders = lotData[0];
    const lotPbIdx = lotHeaders.indexOf('IDPembelian');
    const lotStatusIdx = lotHeaders.indexOf('Status');
    for (let i = 1; i < lotData.length; i++) {
      if (String(lotData[i][lotPbIdx]).trim() === id && String(lotData[i][lotStatusIdx] || 'Aktif') === 'Aktif') {
        lotSheet.getRange(i + 1, lotStatusIdx + 1).setValue('Dihapus');
      }
    }

    // Hapus juga record Hutang terkait
    const hpSheet = getSheet(SHEETS.HUTANG_PIUTANG);
    const hpData = hpSheet.getDataRange().getValues();
    const hpHeaders = hpData[0];
    const hpRefIdx = hpHeaders.indexOf('IDReferensi');
    const hpStatusIdx = hpHeaders.indexOf('Status');
    for (let i = 1; i < hpData.length; i++) {
      if (String(hpData[i][hpRefIdx]).trim() === id) {
        hpSheet.getRange(i + 1, hpStatusIdx + 1).setValue('Dihapus');
      }
    }

    logActivity(auth.user.username, 'DELETE_PEMBELIAN', id);
    return { success: true, message: 'Pembelian berhasil dihapus' };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Update pembelian. Strategi: rollback efek lama (hapus lot, hutang lama),
 * lalu apply data baru (insert lot baru, hutang baru jika perlu).
 * Sama batasan dengan delete: lot tidak boleh sudah dipakai untuk penjualan.
 */
function updatePembelian(token, idPembelian, data) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);

    const id = String(idPembelian || '').trim();
    const tolak = _tolakBilaTidakAktif(SHEETS.PEMBELIAN, 'IDPembelian', id, 'Pembelian');
    if (tolak) return { success: false, message: tolak };
    if (_pembelianLotsAdaPenjualan(id)) {
      return { success: false, message: 'Tidak bisa edit: lot dari pembelian ini sudah dipakai untuk penjualan. Hapus/edit penjualan terkait dulu.' };
    }
    if (_refPunyaAngsuran(id)) {
      return { success: false, message: 'Tidak bisa edit: hutang pembelian ini sudah punya angsuran. Edit akan merusak riwayat pembayaran.' };
    }

    const { tanggal, supplier, items, biayaLain, totalBayar, metodeBayar, catatan } = data;
    const errItem = _validasiItems(items, 'hargaBeli') || _validasiNominal({ 'Biaya lain': biayaLain, 'Total bayar': totalBayar });
    if (errItem) return { success: false, message: errItem };

    // ROLLBACK: tandai lot lama sebagai 'Diganti' (BUKAN 'Dihapus', supaya restore
    // setelah hapus tidak ikut menghidupkan lot versi lama → stok dobel)
    const lotSheet = getSheet(SHEETS.INVENTORY_LOT);
    const lotData = lotSheet.getDataRange().getValues();
    const lotHeaders = lotData[0];
    const lotPbIdx = lotHeaders.indexOf('IDPembelian');
    const lotStatusIdx = lotHeaders.indexOf('Status');
    const digantiRows = [];
    for (let i = 1; i < lotData.length; i++) {
      if (String(lotData[i][lotPbIdx]).trim() === id && String(lotData[i][lotStatusIdx] || 'Aktif') === 'Aktif') {
        lotData[i][lotStatusIdx] = 'Diganti';
        digantiRows.push(i);
      }
    }
    // Lot satu pembelian biasanya berurutan -> tulis kolom Status sebagai 1 blok
    if (digantiRows.length) {
      const first = digantiRows[0], last = digantiRows[digantiRows.length - 1];
      if (last - first + 1 <= Math.max(50, digantiRows.length * 20)) {
        const block = [];
        for (let i = first; i <= last; i++) block.push([lotData[i][lotStatusIdx]]);
        lotSheet.getRange(first + 1, lotStatusIdx + 1, block.length, 1).setValues(block);
      } else {
        digantiRows.forEach(i => lotSheet.getRange(i + 1, lotStatusIdx + 1).setValue('Diganti'));
      }
    }

    // ROLLBACK: hapus detail lama (hard-delete row, karena akan di-reinsert)
    const detailSheet = getSheet(SHEETS.PEMBELIAN_DETAIL);
    const kolSatuan = _kolomSatuan(detailSheet, items);
    const detailData = detailSheet.getDataRange().getValues();
    const detailHeaders = detailData[0];
    const detailPbIdx = detailHeaders.indexOf('IDPembelian');
    // Hapus dari bawah ke atas agar index tidak shift
    for (let i = detailData.length - 1; i >= 1; i--) {
      if (String(detailData[i][detailPbIdx]).trim() === id) {
        detailSheet.deleteRow(i + 1);
      }
    }

    // ROLLBACK: hapus hutang terkait lama
    const hpSheet = getSheet(SHEETS.HUTANG_PIUTANG);
    const hpData = hpSheet.getDataRange().getValues();
    const hpHeaders = hpData[0];
    const hpRefIdx = hpHeaders.indexOf('IDReferensi');
    for (let i = hpData.length - 1; i >= 1; i--) {
      if (String(hpData[i][hpRefIdx]).trim() === id) {
        hpSheet.deleteRow(i + 1);
      }
    }

    // RECOMPUTE: data baru
    const subtotal = items.reduce((s, it) => s + _subTotalItem(it, 'hargaBeli'), 0);
    const biaya = Number(biayaLain) || 0;
    const total = subtotal + biaya;
    const bayar = Number(totalBayar) || 0;
    const sisa = total - bayar;
    const tgl = tanggal ? new Date(tanggal) : new Date();

    // Update header pembelian
    const pembelianSheet = getSheet(SHEETS.PEMBELIAN);
    const pbData = pembelianSheet.getDataRange().getValues();
    const pbHeaders = pbData[0];
    const pbIdIdx = pbHeaders.indexOf('IDPembelian');
    let pbRow = -1;
    for (let i = 1; i < pbData.length; i++) {
      if (String(pbData[i][pbIdIdx]).trim() === id) { pbRow = i + 1; break; }
    }
    if (pbRow === -1) return { success: false, message: 'Pembelian tidak ditemukan' };

    // Header: semua kolom diubah dalam 1 round-trip
    _tulisKolomBaris(pembelianSheet, pbRow, pbHeaders, pbData[pbRow - 1], {
      Tanggal: tgl,
      Supplier: supplier || '',
      Subtotal: subtotal,
      BiayaLain: biaya,
      Total: total,
      TotalBayar: bayar,
      SisaTagihan: sisa,
      StatusBayar: sisa > 0 ? 'Belum Lunas' : 'Lunas',
      MetodeBayar: metodeBayar || 'Tunai',
      Catatan: catatan || '',
      DiubahOleh: auth.user.username,
      DiubahPada: new Date()
    });

    // Insert detail baru + lot baru — sekaligus (1 round-trip per sheet)
    const lotStamp = Utilities.formatDate(new Date(), 'Asia/Makassar', 'yyyyMMddHHmmss');
    const detailRows = [], lotRows = [];
    items.forEach((it, idx) => {
      const qty = Number(it.qty);
      const hargaBeli = Number(it.hargaBeli);
      const subTotalItem = _subTotalItem(it, 'hargaBeli');
      detailRows.push(_denganSatuan([id, idx + 1, it.kodeBarang, it.namaBarang, qty, hargaBeli, subTotalItem], it, kolSatuan));
      const idLot = 'LOT-' + lotStamp + '-' + _rnd3() + '-' + idx + '-E';
      lotRows.push([idLot, it.kodeBarang, it.namaBarang, tgl, qty, qty, hargaBeli, id, 'Aktif']);
    });
    _appendRows(detailSheet, detailRows);
    _appendRows(lotSheet, lotRows);

    // Insert hutang baru jika ada sisa
    if (sisa > 0) {
      hpSheet.appendRow([
        'HT-' + id, 'Hutang', tgl, supplier || '-', id,
        total, bayar, sisa, 'Belum Lunas', '', auth.user.username, new Date()
      ]);
    }

    logActivity(auth.user.username, 'UPDATE_PEMBELIAN', id + ' Total baru: ' + total);
    return { success: true, message: 'Pembelian berhasil diupdate' };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Soft-delete penjualan. Rollback efek:
 *   - kembalikan stok ke lot asal (SisaQty += jumlah yang diambil)
 *   - hapus piutang terkait
 *   - tandai header sebagai 'Dihapus'
 */
function deletePenjualan(token, idPenjualan) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);

    const id = String(idPenjualan || '').trim();
    // Guard: hapus dua kali akan mengembalikan stok dua kali
    const tolak = _tolakBilaTidakAktif(SHEETS.PENJUALAN, 'IDPenjualan', id, 'Penjualan');
    if (tolak) return { success: false, message: tolak };
    if (_refPunyaAngsuran(id)) {
      return { success: false, message: 'Tidak bisa hapus: piutang penjualan ini sudah punya angsuran. Menghapus akan menghilangkan riwayat pembayaran pelanggan dari kas.' };
    }
    const result = _rollbackPenjualanEffects(id);
    if (!result.success) return result;

    // Tandai header
    const sheet = getSheet(SHEETS.PENJUALAN);
    const data = sheet.getDataRange().getValues();
    const headers = data[0];
    const idIdx = headers.indexOf('IDPenjualan');
    const statusIdx = headers.indexOf('StatusRecord');
    const delByIdx = headers.indexOf('DihapusOleh');
    const delOnIdx = headers.indexOf('DihapusPada');
    for (let i = 1; i < data.length; i++) {
      if (String(data[i][idIdx]).trim() === id) {
        sheet.getRange(i + 1, statusIdx + 1).setValue('Dihapus');
        sheet.getRange(i + 1, delByIdx + 1).setValue(auth.user.username);
        sheet.getRange(i + 1, delOnIdx + 1).setValue(new Date());
        break;
      }
    }

    _orderNotaDihapus(id, auth.user.username);
    logActivity(auth.user.username, 'DELETE_PENJUALAN', id);
    return { success: true, message: 'Penjualan berhasil dihapus' };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Helper: rollback efek penjualan ke inventory (kembalikan lot consumption)
 * dan hapus piutang/angsuran terkait.
 */
function _rollbackPenjualanEffects(idPenjualan) {
  const id = String(idPenjualan || '').trim();

  // Baca detail penjualan untuk tahu lot mana yang dipakai dan berapa
  const detail = getAllData(SHEETS.PENJUALAN_DETAIL)
    .filter(d => String(d.IDPenjualan).trim() === id);

  // Restore lot SisaQty
  const lotSheet = getSheet(SHEETS.INVENTORY_LOT);
  const lotData = lotSheet.getDataRange().getValues();
  const lotHeaders = lotData[0];
  const lotIdIdx = lotHeaders.indexOf('IDLot');
  const lotSisaIdx = lotHeaders.indexOf('SisaQty');

  detail.forEach(d => {
    const lotsUsed = String(d.LotsUsed || '').trim();
    if (!lotsUsed) return;
    // Format: "IDLOT1:qty1,IDLOT2:qty2" (atau ';' untuk versi lama)
    const parts = lotsUsed.split(/[,;]/);
    parts.forEach(pair => {
      const [lotId, qtyStr] = pair.split(':');
      if (!lotId || !qtyStr) return;
      const qtyReturn = Number(qtyStr) || 0;
      for (let i = 1; i < lotData.length; i++) {
        if (String(lotData[i][lotIdIdx]).trim() === lotId.trim()) {
          const sisaLama = Number(lotData[i][lotSisaIdx]) || 0;
          lotSheet.getRange(i + 1, lotSisaIdx + 1).setValue(sisaLama + qtyReturn);
          lotData[i][lotSisaIdx] = sisaLama + qtyReturn; // update in-memory juga
          break;
        }
      }
    });
  });

  // Hapus piutang & angsuran terkait
  const hpSheet = getSheet(SHEETS.HUTANG_PIUTANG);
  const hpData = hpSheet.getDataRange().getValues();
  const hpHeaders = hpData[0];
  const hpRefIdx = hpHeaders.indexOf('IDReferensi');
  const hpIdIdx = hpHeaders.indexOf('IDHutangPiutang');
  const hpIdsToDelete = [];
  for (let i = hpData.length - 1; i >= 1; i--) {
    if (String(hpData[i][hpRefIdx]).trim() === id) {
      hpIdsToDelete.push(String(hpData[i][hpIdIdx]).trim());
      hpSheet.deleteRow(i + 1);
    }
  }

  // Hapus angsuran-angsuran yang terkait dengan hutang/piutang yang dihapus
  if (hpIdsToDelete.length > 0) {
    const agSheet = getSheet(SHEETS.ANGSURAN);
    const agData = agSheet.getDataRange().getValues();
    const agHeaders = agData[0];
    const agHpIdx = agHeaders.indexOf('IDHutangPiutang');
    for (let i = agData.length - 1; i >= 1; i--) {
      if (hpIdsToDelete.indexOf(String(agData[i][agHpIdx]).trim()) !== -1) {
        agSheet.deleteRow(i + 1);
      }
    }
  }

  return { success: true };
}

/**
 * Update penjualan. Strategi: rollback efek lama (restore lot, hapus piutang),
 * hapus detail lama, lalu jalankan ulang FIFO untuk items baru.
 */
function updatePenjualan(token, idPenjualan, data) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);

    const id = String(idPenjualan || '').trim();
    const { tanggal, pelanggan, items, diskon, biayaLain, totalBayar, metodeBayar, catatan } = data;
    const errItem = _validasiItems(items, 'hargaJual') ||
      _validasiNominal({ 'Diskon': diskon, 'Biaya lain': biayaLain, 'Total bayar': totalBayar });
    if (errItem) return { success: false, message: errItem };
    const subtotalBaru = items.reduce((s, it) => s + _subTotalItem(it, 'hargaJual'), 0);
    // Poin yang dulu dipakai nota ini dihitung tersedia lagi (nota ini dikecualikan dari saldo)
    const konfig = _konfigPoin();
    const pakai = _pakaiPoin(data, konfig, id);
    if (pakai.error) return { success: false, message: pakai.error };
    const dsk = (Number(diskon) || 0) + pakai.diskon;
    if (dsk > subtotalBaru + (Number(biayaLain) || 0)) {
      return { success: false, message: 'Diskon melebihi total penjualan' };
    }

    // Guard: edit penjualan yang sudah dihapus akan mengembalikan stok untuk kedua kalinya
    const tolak = _tolakBilaTidakAktif(SHEETS.PENJUALAN, 'IDPenjualan', id, 'Penjualan');
    if (tolak) return { success: false, message: tolak };

    if (_refPunyaAngsuran(id)) {
      return { success: false, message: 'Tidak bisa edit: piutang penjualan ini sudah punya angsuran. Edit akan menghapus riwayat pembayaran pelanggan.' };
    }

    // VALIDASI STOK SEBELUM MENULIS APA PUN.
    // Stok tersedia = sisa lot aktif + qty yang dikembalikan oleh rollback penjualan ini sendiri.
    const lotsSekarang = getAllData(SHEETS.INVENTORY_LOT);
    const lotInfo = {};
    const stokTersedia = {};
    lotsSekarang.forEach(l => {
      const aktif = String(l.Status || 'Aktif') === 'Aktif';
      lotInfo[String(l.IDLot).trim()] = { kode: String(l.KodeBarang).trim(), aktif: aktif };
      if (aktif) {
        const k = String(l.KodeBarang).trim();
        stokTersedia[k] = (stokTersedia[k] || 0) + (Number(l.SisaQty) || 0);
      }
    });
    getAllData(SHEETS.PENJUALAN_DETAIL)
      .filter(d => String(d.IDPenjualan).trim() === id)
      .forEach(d => {
        String(d.LotsUsed || '').split(/[,;]/).forEach(pair => {
          const parts = pair.split(':');
          const info = lotInfo[String(parts[0] || '').trim()];
          if (!info || !info.aktif) return;
          stokTersedia[info.kode] = (stokTersedia[info.kode] || 0) + (Number(parts[1]) || 0);
        });
      });
    const qtyDiminta = {};
    items.forEach(it => {
      const k = String(it.kodeBarang).trim();
      qtyDiminta[k] = (qtyDiminta[k] || 0) + (Number(it.qty) || 0);
    });
    for (const it of items) {
      const k = String(it.kodeBarang).trim();
      if ((stokTersedia[k] || 0) < qtyDiminta[k]) {
        return { success: false, message: 'Stok tidak cukup untuk ' + it.namaBarang + ' (tersedia ' + (stokTersedia[k] || 0) + ', butuh ' + qtyDiminta[k] + '). Data lama tidak diubah.' };
      }
    }

    // ROLLBACK efek lama
    _rollbackPenjualanEffects(id);

    // Hapus detail lama
    const detailSheet = getSheet(SHEETS.PENJUALAN_DETAIL);
    const kolSatuan = _kolomSatuan(detailSheet, items);
    const detailData = detailSheet.getDataRange().getValues();
    const detailHeaders = detailData[0];
    const detailPjIdx = detailHeaders.indexOf('IDPenjualan');
    for (let i = detailData.length - 1; i >= 1; i--) {
      if (String(detailData[i][detailPjIdx]).trim() === id) {
        detailSheet.deleteRow(i + 1);
      }
    }

    // RUN FIFO LAGI untuk items baru — satu kali baca sheet lot, alokasi di memori,
    // lalu tulis hanya lot yang berubah (sebelumnya sheet dibaca ulang per lot).
    const tgl = tanggal ? new Date(tanggal) : new Date();
    const fifo = _alokasiFifo(items);
    if (fifo.error) {
      // Seharusnya tidak terjadi (sudah divalidasi di atas sebelum rollback)
      throw new Error(fifo.error + ' — data penjualan perlu dicek ulang.');
    }
    fifo.tulis();

    let subtotal = 0, totalHPP = 0;
    const detailRows = fifo.items.map((it, i) => {
      subtotal += it.subTotalItem;
      totalHPP += it.hpp;
      return _denganSatuan([id, i + 1, it.kodeBarang, it.namaBarang, Number(it.qty), Number(it.hargaJual),
        it.subTotalItem, it.hpp, it.subTotalItem - it.hpp, it.lotsUsed], it, kolSatuan);
    });

    const biaya = Number(biayaLain) || 0;
    const total = subtotal - dsk + biaya;
    const labaKotor = total - totalHPP;  // sama dengan addPenjualan: setelah diskon & biaya
    const bayar = Number(totalBayar) || 0;
    const sisaTagihan = total - bayar;

    // Update header
    const pjSheet = getSheet(SHEETS.PENJUALAN);
    const pjData = pjSheet.getDataRange().getValues();
    const pjHeaders = pjData[0];
    const pjIdIdx = pjHeaders.indexOf('IDPenjualan');
    let pjRow = -1;
    for (let i = 1; i < pjData.length; i++) {
      if (String(pjData[i][pjIdIdx]).trim() === id) { pjRow = i + 1; break; }
    }
    if (pjRow === -1) return { success: false, message: 'Penjualan tidak ditemukan' };

    // Nota dari sebelum fitur poin (kolom Poin kosong) tetap tanpa poin walaupun diedit
    const poinLama = pjData[pjRow - 1][pjHeaders.indexOf('Poin')];
    const dapat = poinLama === '' || poinLama === undefined
      ? { poin: '', rinci: [] } : _dapatPoin(data, konfig, tgl, sisaTagihan, pakai.poin);

    // Header: semua kolom diubah dalam 1 round-trip
    _tulisKolomBaris(pjSheet, pjRow, pjHeaders, pjData[pjRow - 1], {
      Poin: dapat.poin, PoinRinci: _teksSel(_teksRinci(dapat.rinci)),
      PoinDipakai: pakai.poin, DiskonPoin: pakai.diskon,
      Tanggal: tgl,
      Pelanggan: pelanggan || 'Umum',
      Subtotal: subtotal,
      Diskon: dsk,
      BiayaLain: biaya,
      Total: total,
      TotalHPP: totalHPP,
      LabaKotor: labaKotor,
      TotalBayar: bayar,
      SisaTagihan: sisaTagihan,
      StatusBayar: sisaTagihan > 0 ? 'Belum Lunas' : 'Lunas',
      MetodeBayar: metodeBayar || 'Tunai',
      Catatan: catatan || '',
      DiubahOleh: auth.user.username,
      DiubahPada: new Date()
    });

    // Insert detail baru — sekaligus
    _appendRows(detailSheet, detailRows);

    // Insert piutang baru jika ada sisa tagihan
    if (sisaTagihan > 0) {
      getSheet(SHEETS.HUTANG_PIUTANG).appendRow([
        'PT-' + id, 'Piutang', tgl, pelanggan || 'Umum', id,
        total, bayar, sisaTagihan, 'Belum Lunas', '', auth.user.username, new Date()
      ]);
    }

    logActivity(auth.user.username, 'UPDATE_PENJUALAN', id + ' Total baru: ' + total);
    if (pakai.poin) SpreadsheetApp.flush();
    return { success: true, message: 'Penjualan berhasil diupdate', laba: labaKotor };
  } catch (err) {
    return { success: false, message: 'Error: ' + err.message };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Restore (undelete) transaksi yang sudah di-soft-delete.
 * Hanya bisa untuk record yang status='Dihapus' dan tidak conflict dengan data sekarang.
 */
function restoreTransaksi(token, type, id) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    const idTrimmed = String(id || '').trim();

    if (type === 'pembelian') {
      // Restore pembelian: tandai Status=Aktif, lot terkait juga Aktif
      const sheet = getSheet(SHEETS.PEMBELIAN);
      const data = sheet.getDataRange().getValues();
      const headers = data[0];
      const idIdx = headers.indexOf('IDPembelian');
      const statusIdx = headers.indexOf('StatusRecord');
      let row = -1;
      for (let i = 1; i < data.length; i++) {
        if (String(data[i][idIdx]).trim() === idTrimmed) { row = i; break; }
      }
      if (row === -1) return { success: false, message: 'Pembelian tidak ditemukan' };
      if (String(data[row][statusIdx] || 'Aktif') !== 'Dihapus') {
        return { success: false, message: 'Pembelian ini tidak berstatus Dihapus' };
      }
      sheet.getRange(row + 1, statusIdx + 1).setValue('Aktif');
      ['DihapusOleh', 'DihapusPada'].forEach(c => {
        const ci = headers.indexOf(c);
        if (ci >= 0) sheet.getRange(row + 1, ci + 1).setValue('');
      });

      // Aktifkan hanya lot versi TERAKHIR: sebanyak baris PembelianDetail sekarang, diambil dari
      // lot 'Dihapus' paling bawah. Lot versi lama (sebelum edit) bisa ikut berstatus 'Dihapus'
      // pada data lama — mengaktifkannya membuat stok dobel.
      const jumlahDetail = getAllData(SHEETS.PEMBELIAN_DETAIL)
        .filter(d => String(d.IDPembelian).trim() === idTrimmed).length;
      const lotSheet = getSheet(SHEETS.INVENTORY_LOT);
      const lotData = lotSheet.getDataRange().getValues();
      const lotHeaders = lotData[0];
      const lotPbIdx = lotHeaders.indexOf('IDPembelian');
      const lotStatusIdx = lotHeaders.indexOf('Status');
      const barisDihapus = [];
      for (let i = 1; i < lotData.length; i++) {
        if (String(lotData[i][lotPbIdx]).trim() === idTrimmed && String(lotData[i][lotStatusIdx]) === 'Dihapus') {
          barisDihapus.push(i);
        }
      }
      barisDihapus.forEach((i, n) => {
        const status = n >= barisDihapus.length - jumlahDetail ? 'Aktif' : 'Diganti';
        lotSheet.getRange(i + 1, lotStatusIdx + 1).setValue(status);
      });
      // Kembalikan status hutang terkait (deletePembelian menandainya 'Dihapus')
      const hpSheet = getSheet(SHEETS.HUTANG_PIUTANG);
      const hpData = hpSheet.getDataRange().getValues();
      const hpHeaders = hpData[0];
      const hpRefIdx = hpHeaders.indexOf('IDReferensi');
      const hpStatusIdx = hpHeaders.indexOf('Status');
      const hpSisaIdx = hpHeaders.indexOf('Sisa');
      for (let i = 1; i < hpData.length; i++) {
        if (String(hpData[i][hpRefIdx]).trim() === idTrimmed && String(hpData[i][hpStatusIdx]) === 'Dihapus') {
          const sisa = Number(hpData[i][hpSisaIdx]) || 0;
          hpSheet.getRange(i + 1, hpStatusIdx + 1).setValue(sisa > 0.01 ? 'Belum Lunas' : 'Lunas');
        }
      }
      logActivity(auth.user.username, 'RESTORE_PEMBELIAN', idTrimmed);
      return { success: true, message: 'Pembelian berhasil direstore' };
    } else if (type === 'penjualan') {
      // Saat dihapus, stok sudah dikembalikan ke lot dan piutang/angsuran dihapus permanen.
      // Mengaktifkan header saja akan membuat stok & kas dobel, jadi restore ditolak.
      return { success: false, message: 'Penjualan yang sudah dihapus tidak bisa direstore (stok sudah dikembalikan & piutang dihapus). Silakan input ulang sebagai penjualan baru.' };
    }
    return { success: false, message: 'Tipe transaksi tidak valid' };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Sync status semua transaksi berdasarkan data angsuran.
 * Untuk fix data lama yang inkonsisten antara Penjualan/Pembelian dan HutangPiutang.
 */
function syncSemuaStatus(token) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    let fixed = 0;
    const log = [];

    // Loop HutangPiutang, untuk yang IDReferensi ada, sync ke Pembelian/Penjualan
    const hpAll = getAllData(SHEETS.HUTANG_PIUTANG);
    const angsuranAll = getAllData(SHEETS.ANGSURAN);

    hpAll.forEach(hp => {
      if (!hp.IDReferensi) return;
      const refId = String(hp.IDReferensi).trim();
      if (String(hp.Status) === 'Dihapus') return;
      // Hitung total terbayar dari angsuran
      const angsuranHp = angsuranAll
        .filter(a => String(a.IDHutangPiutang).trim() === String(hp.IDHutangPiutang).trim());
      const totalAngsuran = angsuranHp.reduce((s, a) => s + Number(a.Jumlah || 0), 0);

      const targetSheetName = refId.startsWith('PB') ? SHEETS.PEMBELIAN : SHEETS.PENJUALAN;
      const targetSheet = getSheet(targetSheetName);
      const data = targetSheet.getDataRange().getValues();
      const headers = data[0];
      const idCol = headers.indexOf(refId.startsWith('PB') ? 'IDPembelian' : 'IDPenjualan');
      const bayarCol = headers.indexOf('TotalBayar');
      const sisaCol = headers.indexOf('SisaTagihan');
      const statusCol = headers.indexOf('StatusBayar');
      const totalCol = headers.indexOf('Total');

      for (let i = 1; i < data.length; i++) {
        if (String(data[i][idCol]).trim() === refId) {
          const total = Number(data[i][totalCol]) || 0;
          // "Bayar awal" (DP saat transaksi). Catatan: HutangPiutang.Total = total transaksi
          // penuh (bukan sisa), jadi DP TIDAK bisa dihitung dari total − hp.Total.
          //  - Belum ada angsuran → DP = TotalBayar di header (belum pernah ditambah angsuran).
          //  - Ada angsuran → dari angsuran pertama: sisa sebelum angsuran = SisaSetelahnya + Jumlah,
          //    sehingga DP = total − sisa sebelum angsuran pertama.
          let bayarAwal;
          if (angsuranHp.length === 0) {
            bayarAwal = Number(data[i][bayarCol]) || 0;
          } else {
            const pertama = angsuranHp.slice().sort((a, b) =>
              (new Date(a.DibuatPada) - new Date(b.DibuatPada)) || (new Date(a.Tanggal) - new Date(b.Tanggal)))[0];
            bayarAwal = total - (Number(pertama.SisaSetelahnya || 0) + Number(pertama.Jumlah || 0));
          }
          bayarAwal = Math.max(0, Math.min(total, bayarAwal));
          const totalTerbayar = bayarAwal + totalAngsuran;
          const bayarSeharusnya = totalTerbayar;
          const sisaSeharusnya = total - bayarSeharusnya;
          const statusSeharusnya = sisaSeharusnya <= 0.001 ? 'Lunas' : 'Belum Lunas';

          const bayarSekarang = Number(data[i][bayarCol]) || 0;
          const statusSekarang = String(data[i][statusCol] || '');

          if (Math.abs(bayarSekarang - bayarSeharusnya) > 0.01 || statusSekarang !== statusSeharusnya) {
            targetSheet.getRange(i + 1, bayarCol + 1).setValue(bayarSeharusnya);
            targetSheet.getRange(i + 1, sisaCol + 1).setValue(sisaSeharusnya);
            targetSheet.getRange(i + 1, statusCol + 1).setValue(statusSeharusnya);
            fixed++;
            log.push(refId + ': ' + statusSekarang + ' → ' + statusSeharusnya);
          }
          // Sync status hutang piutang juga
          const hpSheet = getSheet(SHEETS.HUTANG_PIUTANG);
          const hpDataAll = hpSheet.getDataRange().getValues();
          const hpHeaders = hpDataAll[0];
          const hpIdCol = hpHeaders.indexOf('IDHutangPiutang');
          const hpTerbayarCol = hpHeaders.indexOf('Terbayar');
          const hpSisaCol = hpHeaders.indexOf('Sisa');
          const hpStatusCol = hpHeaders.indexOf('Status');
          const hpTotalCol = hpHeaders.indexOf('Total');
          for (let j = 1; j < hpDataAll.length; j++) {
            if (String(hpDataAll[j][hpIdCol]).trim() === String(hp.IDHutangPiutang).trim()) {
              const hpTotal = Number(hpDataAll[j][hpTotalCol]) || 0;
              const sisaHp = hpTotal - totalTerbayar;
              hpSheet.getRange(j + 1, hpTerbayarCol + 1).setValue(totalTerbayar);
              hpSheet.getRange(j + 1, hpSisaCol + 1).setValue(sisaHp);
              hpSheet.getRange(j + 1, hpStatusCol + 1).setValue(sisaHp <= 0.001 ? 'Lunas' : 'Belum Lunas');
              break;
            }
          }
          break;
        }
      }
    });

    // Betulkan kolom LabaKotor penjualan: harus Total − TotalHPP (setelah diskon & biaya lain).
    // Penjualan yang diedit sebelum perbaikan menyimpan subtotal − HPP.
    {
      const pjSheet = getSheet(SHEETS.PENJUALAN);
      const pj = pjSheet.getDataRange().getValues();
      const h = pj[0];
      const iId = h.indexOf('IDPenjualan'), iTotal = h.indexOf('Total');
      const iHpp = h.indexOf('TotalHPP'), iLaba = h.indexOf('LabaKotor');
      if (iTotal >= 0 && iHpp >= 0 && iLaba >= 0) {
        for (let i = 1; i < pj.length; i++) {
          const benar = (Number(pj[i][iTotal]) || 0) - (Number(pj[i][iHpp]) || 0);
          const lama = Number(pj[i][iLaba]) || 0;
          if (Math.abs(lama - benar) > 0.01) {
            pjSheet.getRange(i + 1, iLaba + 1).setValue(benar);
            fixed++;
            log.push(String(pj[i][iId]) + ': LabaKotor ' + lama + ' → ' + benar);
          }
        }
      }
    }

    logActivity(auth.user.username, 'SYNC_STATUS', 'fixed: ' + fixed);
    return {
      success: true,
      message: 'Sync selesai. ' + fixed + ' record diperbaiki.',
      detail: log.join('\n')
    };
  } finally {
    lock.releaseLock();
  }
}