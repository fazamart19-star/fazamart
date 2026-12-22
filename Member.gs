/**
 * ============================================================
 * FAZA MART - Member, poin, promo, dan hadiah
 * ============================================================
 * Member = kontak aktif berjenis Pelanggan / Keduanya (Kontak.gs).
 *
 * Saldo poin SELALU dihitung (_poinSemua), tidak pernah disimpan:
 *   + Penjualan.PoinRinci  "8@2027-06-30;2@2027-01-15" (jumlah@tanggal hangus)
 *   − Penjualan.PoinDipakai
 *   ± PoinLog (Tukar / Koreksi)
 * Dicocokkan lewat nama (_kunciNama) seperti transaksi lain, sehingga edit / hapus nota,
 * ganti nama, dan gabung kontak otomatis benar.
 *
 * getMember() dibaca tanpa login (halaman QR), seperti fungsi publik di Orders.gs. Jangan pernah
 * menambahkan alamat, catatan, No. HP penuh, hutang, atau HPP ke hasilnya.
 * ============================================================
 */

const PROMO_HEADERS = [
  'IDPromo', 'Nama', 'Mulai', 'Selesai', 'Cakupan', 'Daftar', 'Dasar', 'Minimal', 'Kelipatan',
  'Poin', 'MaksNota', 'MasaHari', 'Status', 'DibuatOleh', 'DibuatPada'
];
const HADIAH_HEADERS = [
  'IDHadiah', 'Nama', 'Poin', 'Stok', 'Spesifikasi', 'Keterangan', 'Gambar', 'Status', 'DibuatOleh', 'DibuatPada'
];
const POIN_LOG_HEADERS = [
  'IDPoin', 'Tanggal', 'Nama', 'Jenis', 'Poin', 'Hangus', 'IDHadiah', 'NamaHadiah', 'Cara', 'Catatan',
  'Status', 'DibuatOleh', 'DibuatPada', 'DibatalkanOleh'
];
const POIN_KOLOM_PENJUALAN = ['Poin', 'PoinRinci', 'PoinDipakai', 'DiskonPoin'];
const MEMBER_FOLDER_NAME = 'FazaMart-Member';
const HADIAH_FOLDER_NAME = 'FazaMart-Hadiah';
const POIN_MASA_HARI = 365;      // masa berlaku bawaan
const POIN_INGAT_HARI = 30;      // peringatan "akan hangus"
const _KUNCI_KONFIG_POIN = 'poin_konfig_v1';

// ====== PENYIAPAN SHEET & KOLOM ======

/** Tambahkan judul kolom yang belum ada di ujung kanan sheet. */
function _pastikanKolom(sheet, kolom) {
  const h = sheet.getDataRange().getValues()[0] || [];
  const kurang = kolom.filter(k => h.indexOf(k) === -1);
  if (!kurang.length) return;
  sheet.getRange(1, h.length + 1, 1, kurang.length).setValues([kurang])
    .setFontWeight('bold').setBackground('#1f2937').setFontColor('#ffffff');
}

function _siapkanSheet(nama, headers) {
  let sheet = getSheet(nama);
  if (!sheet) {
    sheet = getSpreadsheet().insertSheet(nama);
    sheet.appendRow(headers);
    sheet.getRange(1, 1, 1, headers.length)
      .setFontWeight('bold').setBackground('#1f2937').setFontColor('#ffffff');
    sheet.setFrozenRows(1);
    delete _sheetCache[nama];
  } else {
    _pastikanKolom(sheet, headers);
  }
  return sheet;
}

/** Dipanggil (di dalam lock) sebelum menyimpan promo / pengaturan poin. */
function _siapkanPoin() {
  _pastikanKolom(getSheet(SHEETS.PENJUALAN), POIN_KOLOM_PENJUALAN);
  _siapkanSheet(SHEETS.PROMO_POIN, PROMO_HEADERS);
}

// ====== KONFIGURASI (promo + pengaturan) ======

function _daftarJson(v) {
  try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a.map(String) : []; } catch (e) { return []; }
}

function _promoBaris(p) {
  return {
    id: String(p.IDPromo), nama: String(p.Nama),
    mulai: p.Mulai ? formatDate(p.Mulai) : '', selesai: p.Selesai ? formatDate(p.Selesai) : '',
    cakupan: String(p.Cakupan || 'semua'), daftar: _daftarJson(p.Daftar),
    dasar: String(p.Dasar) === 'jumlah' ? 'jumlah' : 'nilai',
    minimal: Number(p.Minimal || 0), kelipatan: Number(p.Kelipatan || 0), poin: Number(p.Poin || 0),
    maksNota: Number(p.MaksNota || 0), masaHari: Number(p.MasaHari || 0) || POIN_MASA_HARI,
    status: String(p.Status || 'Aktif')
  };
}

function _pengaturanPoin(settings) {
  let p = {};
  try { p = JSON.parse((settings || getSettings()).poin || '{}') || {}; } catch (e) { p = {}; }
  return {
    nilai: Number(p.nilai) || 0, minimal: Number(p.minimal) || 0,
    cakupan: ['kategori', 'barang'].indexOf(p.cakupan) !== -1 ? p.cakupan : 'semua',
    daftar: Array.isArray(p.daftar) ? p.daftar.map(String) : [],
    dapatSaatPakai: p.dapatSaatPakai === true
  };
}

/**
 * Semua yang dibutuhkan addPenjualan untuk menghitung poin, disimpan di CacheService supaya
 * simpan penjualan tidak membaca 4 sheet tambahan. Dibuang oleh _buangKonfigPoin().
 * kolom = { Poin: indeks, … } atau null bila kolomnya belum ada (fitur belum pernah dipakai).
 */
function _konfigPoin() {
  try {
    const s = CacheService.getScriptCache().get(_KUNCI_KONFIG_POIN);
    if (s) return JSON.parse(s);
  } catch (e) { console.error('Cache konfig poin:', e); }

  const sheet = getSheet(SHEETS.PENJUALAN);
  const h = sheet.getRange(1, 1, 1, Math.max(1, sheet.getLastColumn())).getValues()[0];
  let kolom = {};
  POIN_KOLOM_PENJUALAN.forEach(k => {
    const i = h.indexOf(k);
    if (i === -1) kolom = null;
    else if (kolom) kolom[k] = i;
  });
  const promo = kolom ? getAllData(SHEETS.PROMO_POIN).map(_promoBaris).filter(p => p.status === 'Aktif') : [];
  const peng = _pengaturanPoin();
  const kategori = {};
  if (promo.some(p => p.cakupan === 'kategori') || peng.cakupan === 'kategori') {
    getAllData(SHEETS.BARANG).forEach(b => { kategori[String(b.KodeBarang).trim()] = String(b.Kategori || ''); });
  }
  const konfig = { kolom: kolom, promo: promo, pengaturan: peng, kategori: kategori };
  try {
    const s = JSON.stringify(konfig);
    if (s.length < 90000) CacheService.getScriptCache().put(_KUNCI_KONFIG_POIN, s, 600);
  } catch (e) { console.error('Simpan konfig poin:', e); }
  return konfig;
}

function _buangKonfigPoin() {
  _buangToko();  // promo poin juga tampil di toko online
  try { CacheService.getScriptCache().remove(_KUNCI_KONFIG_POIN); } catch (e) { /* kedaluwarsa sendiri */ }
}

// ====== PERHITUNGAN ======

/** Barang ini termasuk cakupan aturan (promo atau pengaturan belanja dengan poin)? */
function _dalamCakupan(aturan, kode, kategori) {
  if (aturan.cakupan === 'barang') return aturan.daftar.indexOf(String(kode)) !== -1;
  if (aturan.cakupan === 'kategori') return aturan.daftar.indexOf(String(kategori || '')) !== -1;
  return true;
}

/**
 * Poin dari semua promo yang berlaku pada tgl (yyyy-MM-dd).
 * items = [{ kode, qty, sub }]. Rumus yang sama ada di frontend (poinPromo) untuk perkiraan.
 */
function _hitungPromo(konfig, items, tgl) {
  const EPS = 1e-6;
  const rinci = [];
  konfig.promo.forEach(p => {
    if ((p.mulai && tgl < p.mulai) || (p.selesai && tgl > p.selesai) || !(p.kelipatan > 0)) return;
    const total = items.filter(it => _dalamCakupan(p, it.kode, konfig.kategori[it.kode]))
      .reduce((s, it) => s + (p.dasar === 'jumlah' ? it.qty : it.sub), 0);
    if (!(total > 0) || total + EPS < p.minimal) return;
    let n = Math.floor(total / p.kelipatan + EPS) * p.poin;
    if (p.maksNota > 0) n = Math.min(n, p.maksNota);
    if (n > 0) rinci.push({ poin: n, hangus: _lkAddDays(tgl, p.masaHari), promo: p.nama });
  });
  return { poin: rinci.reduce((s, r) => s + r.poin, 0), rinci: rinci };
}

function _itemPoin(items) {
  return items.map(it => ({
    kode: String(it.kodeBarang).trim(), qty: Number(it.qty) || 0, sub: _subTotalItem(it, 'hargaJual')
  }));
}

/** Kontak member aktif dengan nama ini, atau null. */
function _memberNama(nama) {
  const k = _kunciNama(nama);
  if (!k) return null;
  return getAllData(SHEETS.KONTAK).find(c => _kunciNama(c.Nama) === k && _isMember(c)) || null;
}

function _isMember(c) {
  return String(c.Jenis) !== 'Pemasok' && String(c.Status || 'Aktif') === 'Aktif';
}

/**
 * Periksa pemakaian poin pada satu nota (di dalam lock). kecualiId = nota yang sedang diedit.
 * Return { error } atau { poin, diskon }.
 */
function _pakaiPoin(data, konfig, kecualiId) {
  const n = Number(data.poinDipakai || 0);
  if (!n) return { poin: 0, diskon: 0 };
  if (!(n > 0) || Math.floor(n) !== n) return { error: 'Poin yang dipakai harus bilangan bulat' };
  const p = konfig.pengaturan;
  if (!konfig.kolom || !(p.nilai > 0)) return { error: 'Belanja dengan poin belum diaktifkan di Member & Poin → Pengaturan' };
  if (n < p.minimal) return { error: 'Minimal pemakaian ' + p.minimal + ' poin' };
  if (!_memberNama(data.pelanggan)) return { error: 'Poin hanya bisa dipakai oleh member aktif' };
  const boleh = _itemPoin(data.items).filter(it => _dalamCakupan(p, it.kode, konfig.kategori[it.kode]))
    .reduce((s, it) => s + it.sub, 0);
  const maks = Math.floor(boleh / p.nilai + 1e-6);
  if (n > maks) return { error: 'Poin melebihi nilai barang yang bisa dibeli dengan poin (maksimal ' + maks + ' poin)' };
  const saldo = _saldoPoin(data.pelanggan, kecualiId).saldo;
  if (n > saldo) return { error: 'Poin tidak cukup. Saldo ' + _rapikanNama(data.pelanggan) + ': ' + saldo + ' poin' };
  return { poin: n, diskon: n * p.nilai };
}

/** Poin yang didapat nota ini. Nota hutang / bukan member / memakai poin (bawaan) → 0. */
function _dapatPoin(data, konfig, tgl, sisaTagihan, poinDipakai) {
  const nol = { poin: 0, rinci: [] };
  if (!konfig.kolom || !konfig.promo.length || sisaTagihan > 0) return nol;
  if (poinDipakai > 0 && !konfig.pengaturan.dapatSaatPakai) return nol;
  const r = _hitungPromo(konfig, _itemPoin(data.items), formatDate(tgl));
  return r.poin > 0 && _memberNama(data.pelanggan) ? r : nol;
}

function _teksRinci(rinci) {
  return rinci.map(r => r.poin + '@' + r.hangus).join(';');
}

/**
 * Perolehan & pemakaian poin semua nama: { kunci: { masuk: [...], keluar: [...] } }.
 * masuk  = { tgl, hangus, poin, sisa, ket }   keluar = { tgl, poin, ket }
 */
function _poinSemua(kecualiId) {
  const map = {};
  const ambil = nama => {
    const k = _kunciNama(nama);
    return k ? (map[k] || (map[k] = { masuk: [], keluar: [] })) : null;
  };
  getActivePenjualan().forEach(p => {
    if (!p.PoinRinci && !Number(p.PoinDipakai || 0)) return;
    if (kecualiId && String(p.IDPenjualan).trim() === kecualiId) return;
    const r = ambil(p.Pelanggan);
    if (!r) return;
    const tgl = formatDate(p.Tanggal);
    String(p.PoinRinci || '').split(';').forEach(s => {
      const m = s.match(/^(\d+)@(\d{4}-\d{2}-\d{2})$/);
      if (m) r.masuk.push({ tgl: tgl, hangus: m[2], poin: Number(m[1]), ket: 'Belanja' });
    });
    // Tanggal pakai = saat dicatat (nota bisa diberi tanggal mundur)
    if (Number(p.PoinDipakai || 0) > 0) {
      r.keluar.push({ tgl: formatDate(p.DibuatPada || p.Tanggal), poin: Number(p.PoinDipakai), ket: 'Dipakai belanja' });
    }
  });
  getAllData(SHEETS.POIN_LOG).forEach(l => {
    if (String(l.Status) !== 'Aktif') return;
    const r = ambil(l.Nama);
    if (!r) return;
    const n = Number(l.Poin || 0), tgl = formatDate(l.Tanggal);
    if (n > 0) r.masuk.push({ tgl: tgl, hangus: formatDate(l.Hangus), poin: n, ket: 'Tambahan dari toko' });
    else if (n < 0) {
      r.keluar.push({ tgl: tgl, poin: -n, ket: String(l.Jenis) === 'Tukar' ? 'Tukar: ' + l.NamaHadiah : 'Koreksi dari toko' });
    }
  });
  return map;
}

/**
 * Hitung sisa tiap perolehan: pemakaian diambil dari poin yang paling cepat hangus dulu.
 * Return { saldo, akanHangus: [{ tanggal, poin }], riwayat: [{ tanggal, poin, ket, hangus? }] }.
 */
function _hitungSaldo(r) {
  const hariIni = formatDate(new Date());
  if (!r) return { saldo: 0, akanHangus: [], riwayat: [] };
  const masuk = r.masuk.map(m => Object.assign({ sisa: m.poin }, m)).sort((a, b) => a.hangus.localeCompare(b.hangus));
  r.keluar.slice().sort((a, b) => a.tgl.localeCompare(b.tgl)).forEach(k => {
    let butuh = k.poin;
    const ambil = bisa => masuk.forEach(m => {
      if (butuh <= 0 || m.sisa <= 0 || m.hangus < k.tgl || !bisa(m)) return;
      const n = Math.min(m.sisa, butuh);
      m.sisa -= n;
      butuh -= n;
    });
    ambil(m => m.tgl <= k.tgl);
    ambil(() => true);  // nota perolehannya dihapus/diedit sesudah poin dipakai → ditutup perolehan berikutnya
  });
  const batas = _lkAddDays(hariIni, POIN_INGAT_HARI);
  const hangus = {};
  const riwayat = r.masuk.map(m => ({ tanggal: m.tgl, poin: m.poin, ket: m.ket, hangus: m.hangus }))
    .concat(r.keluar.map(k => ({ tanggal: k.tgl, poin: -k.poin, ket: k.ket })));
  let saldo = 0;
  masuk.forEach(m => {
    if (m.sisa <= 0) return;
    if (m.hangus < hariIni) { riwayat.push({ tanggal: m.hangus, poin: -m.sisa, ket: 'Hangus' }); return; }
    saldo += m.sisa;
    if (m.hangus <= batas) hangus[m.hangus] = (hangus[m.hangus] || 0) + m.sisa;
  });
  riwayat.sort((a, b) => b.tanggal.localeCompare(a.tanggal));
  return {
    saldo: saldo, riwayat: riwayat,
    akanHangus: Object.keys(hangus).sort().map(t => ({ tanggal: t, poin: hangus[t] }))
  };
}

function _saldoPoin(nama, kecualiId) {
  return _hitungSaldo(_poinSemua(kecualiId)[_kunciNama(nama)]);
}

// ====== KARTU MEMBER ======

/** Kode kartu acak (16 huruf, 60+ bit). Huruf saja supaya Sheets tidak mengubahnya jadi angka. */
function _kodeMemberBaru() {
  const hex = Utilities.getUuid().replace(/-/g, '');
  return (hex.slice(0, 12) + hex.slice(20, 24)).replace(/./g, c => 'abcdefghijkmnpqr'[parseInt(c, 16)]);
}

function _cariKode(kode) {
  return getAllData(SHEETS.KONTAK).find(c =>
    String(c.KodeMember || '') === kode || String(c.KodeLama || '').split(',').indexOf(kode) !== -1) || null;
}

function _samarkanHp(hp) {
  const d = String(hp || '').replace(/\D/g, '');
  if (d.length < 8) return '';
  return d.slice(0, 4) + '-****-' + d.slice(-3);
}

function _hadiahBaris(h) {
  return {
    id: String(h.IDHadiah), nama: String(h.Nama), poin: Number(h.Poin || 0), stok: Number(h.Stok || 0),
    spesifikasi: String(h.Spesifikasi || ''), keterangan: String(h.Keterangan || ''),
    gambarUrl: gambarUrl_(h.Gambar, 600), status: String(h.Status || 'Aktif')
  };
}

function _semuaHadiah() {
  return getAllData(SHEETS.HADIAH).map(_hadiahBaris).sort((a, b) => a.poin - b.poin || a.nama.localeCompare(b.nama));
}

/** Promo poin & aturan belanja dengan poin untuk halaman publik (kartu member dan toko). */
function _promoPublik(settings) {
  const peng = _pengaturanPoin(settings);
  const hariIni = formatDate(new Date());
  const namaBarang = {};
  getAllData(SHEETS.BARANG).forEach(b => { namaBarang[String(b.KodeBarang).trim()] = String(b.NamaBarang); });
  const uraiDaftar = a => a.cakupan === 'barang' ? a.daftar.map(k => namaBarang[k]).filter(Boolean) : a.daftar;
  return {
    promo: getAllData(SHEETS.PROMO_POIN).map(_promoBaris)
      .filter(p => p.status === 'Aktif' && (!p.selesai || p.selesai >= hariIni) && (!p.mulai || p.mulai <= hariIni))
      .map(p => ({
        nama: p.nama, selesai: p.selesai, dasar: p.dasar, minimal: p.minimal, kelipatan: p.kelipatan, poin: p.poin,
        masaHari: p.masaHari, cakupan: p.cakupan, daftar: uraiDaftar(p)
      })),
    belanja: peng.nilai > 0
      ? { nilai: peng.nilai, minimal: peng.minimal, cakupan: peng.cakupan, daftar: uraiDaftar(peng) } : null
  };
}

/** PUBLIK (tanpa login): isi halaman yang terbuka saat QR kartu discan. */
function getMember(kode) {
  const tolak = { success: false, message: 'Kartu ini tidak dikenali atau sudah tidak berlaku. Silakan hubungi toko.' };
  kode = String(kode || '');
  if (!/^[a-r]{16}$/.test(kode)) return tolak;
  return _readOnly(() => {
    const c = _cariKode(kode);
    if (!c || !_isMember(c)) return tolak;
    const s = getSettings();
    const poin = _saldoPoin(c.Nama);
    return Object.assign({
      success: true,
      toko: { nama: String(s.namaToko || 'Faza Mart'), alamat: String(s.alamatToko || ''), telepon: String(s.teleponToko || '') },
      member: {
        nama: String(c.Nama), nomor: String(c.IDKontak), fotoUrl: gambarUrl_(c.Foto, 400),
        noHp: _samarkanHp(c.NoHP), sejak: c.DibuatPada ? formatDate(c.DibuatPada) : ''
      },
      saldo: poin.saldo, akanHangus: poin.akanHangus, riwayat: poin.riwayat.slice(0, 30),
      hadiah: _semuaHadiah().filter(h => h.status === 'Aktif').map(h => ({
        nama: h.nama, poin: h.poin, ada: h.stok > 0, spesifikasi: h.spesifikasi, keterangan: h.keterangan, gambarUrl: h.gambarUrl
      })),
      pesanan: _ordersPublik(_semuaOrder().filter(o => o.idKontak === String(c.IDKontak)).reverse().slice(0, 10)),
      tokoBuka: _kartuToko(s).buka
    }, _promoPublik(s));
  });
}

/** Detail member untuk staf (saldo & riwayat poin); data kontaknya sudah ada di getKontak. */
function getMemberDetail(token, idKontak) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  return _readOnly(() => {
    const c = getAllData(SHEETS.KONTAK).find(x => String(x.IDKontak) === String(idKontak));
    if (!c) return { success: false, message: 'Kontak tidak ditemukan' };
    return Object.assign({ success: true, nama: String(c.Nama), kode: String(c.KodeMember || '') }, _saldoPoin(c.Nama));
  });
}

/** Saldo terbaru untuk form penjualan. kecualiId = nota yang sedang diedit. */
function getSaldoPoin(token, nama, kecualiId) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  return _readOnly(() => {
    if (!_memberNama(nama)) return { success: true, member: false, saldo: 0, akanHangus: [] };
    const s = _saldoPoin(nama, String(kecualiId || '').trim());
    return { success: true, member: true, saldo: s.saldo, akanHangus: s.akanHangus };
  });
}

/** Ubah kolom satu kontak (di dalam lock). ubah(kontak) → { NamaKolom: nilai } atau { error }. */
function _ubahKontak(idKontak, ubah) {
  const sheet = _sheetKontak();
  const values = sheet.getDataRange().getValues();
  const semua = rowsToObjects(values.slice(1), values[0]);
  const i = semua.findIndex(c => String(c.IDKontak) === String(idKontak));
  if (i === -1) return { error: 'Kontak tidak ditemukan' };
  const perubahan = ubah(semua[i]);
  if (perubahan.error) return perubahan;
  Object.keys(perubahan).forEach(k => {
    sheet.getRange(i + 2, values[0].indexOf(k) + 1).setValue(perubahan[k]);
  });
  return { kontak: semua[i] };
}

/** Buat kode QR bila kontak belum punya. */
function buatKartuMember(token, idKontak) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  return _denganLock(() => {
    let kode = '';
    const r = _ubahKontak(idKontak, c => {
      if (!_isMember(c)) return { error: 'Kartu member hanya untuk pelanggan yang aktif' };
      if (c.KodeMember) { kode = String(c.KodeMember); return {}; }
      kode = _kodeMemberBaru();
      return { KodeMember: kode };
    });
    if (r.error) return { success: false, message: r.error };
    return { success: true, kode: kode };
  });
}

/** Ganti QR (kartu hilang): kode lama, termasuk dari kontak yang pernah digabung, langsung mati. */
function resetKodeMember(token, idKontak) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  return _denganLock(() => {
    const kode = _kodeMemberBaru();
    const r = _ubahKontak(idKontak, () => ({ KodeMember: kode, KodeLama: '' }));
    if (r.error) return { success: false, message: r.error };
    logActivity(auth.user.username, 'GANTI_QR_MEMBER', idKontak + ' - ' + r.kontak.Nama);
    return { success: true, message: 'QR baru dibuat. Kartu lama tidak berlaku lagi.', kode: kode };
  });
}

function _simpanGambar(folder, nama, base64Data, mimeType) {
  const blob = Utilities.newBlob(Utilities.base64Decode(base64Data), mimeType, nama + imageExt_(mimeType));
  const file = getOrCreateFolder_(folder).createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return file.getId();
}

/** Foto member. User boleh mengisi foto yang masih kosong; mengganti foto hanya Admin. */
function uploadFotoKontak(token, idKontak, base64Data, mimeType) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  const invalid = validateImageUpload_(base64Data, mimeType);
  if (invalid) return { success: false, message: invalid };
  return _denganLock(() => {
    const r = _ubahKontak(idKontak, c => {
      if (c.Foto && auth.user.role !== 'Admin') return { error: 'Mengganti foto member hanya bisa oleh Admin' };
      return { Foto: _teksSel(_simpanGambar(MEMBER_FOLDER_NAME, String(idKontak), base64Data, mimeType)) };
    });
    if (r.error) return { success: false, message: r.error };
    if (r.kontak.Foto) trashGambarFile_(r.kontak.Foto);
    logActivity(auth.user.username, 'UPLOAD_FOTO_KONTAK', idKontak);
    return { success: true, message: 'Foto member tersimpan' };
  });
}

/** Foto member sebagai data URL: gambar kartu digambar di canvas, yang menolak gambar dari situs lain. */
function getFotoKontak(token, idKontak) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  const c = getAllData(SHEETS.KONTAK).find(x => String(x.IDKontak) === String(idKontak));
  if (!c || !c.Foto) return { success: true, dataUrl: '' };
  const blob = DriveApp.getFileById(String(c.Foto)).getBlob();
  return { success: true, dataUrl: 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes()) };
}

function hapusFotoKontak(token, idKontak) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  return _denganLock(() => {
    const r = _ubahKontak(idKontak, () => ({ Foto: '' }));
    if (r.error) return { success: false, message: r.error };
    if (r.kontak.Foto) trashGambarFile_(r.kontak.Foto);
    logActivity(auth.user.username, 'HAPUS_FOTO_KONTAK', idKontak);
    return { success: true, message: 'Foto member dihapus' };
  });
}

// ====== PROMO, HADIAH, PENGATURAN (Admin & User) ======

function getPoinInfo(token) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  return _readOnly(() => ({
    success: true,
    promo: getAllData(SHEETS.PROMO_POIN).map(_promoBaris),
    hadiah: _semuaHadiah(),
    pengaturan: _pengaturanPoin()
  }));
}

/** Simpan baris baru / ubah baris lama berdasarkan ID di kolom pertama (di dalam lock). */
function _simpanBaris(sheet, idKolom, id, prefix, isi, username) {
  const values = sheet.getDataRange().getValues();
  const h = values[0];
  if (id) {
    const i = values.findIndex((v, n) => n > 0 && String(v[0]) === String(id));
    if (i === -1) return { error: 'Data tidak ditemukan, mungkin sudah dihapus' };
    _tulisKolomBaris(sheet, i + 1, h, values[i], isi);
    return { id: String(id) };
  }
  const maks = values.slice(1).reduce((m, v) => Math.max(m, Number(String(v[0]).split('-')[1]) || 0), 0);
  const baru = prefix + '-' + String(maks + 1).padStart(3, '0');
  const lengkap = Object.assign({ DibuatOleh: username, DibuatPada: new Date() }, isi);
  lengkap[idKolom] = baru;
  _appendRows(sheet, [h.map(k => lengkap[k] === undefined ? '' : lengkap[k])]);
  return { id: baru };
}

function _hapusBaris(sheet, id) {
  const values = sheet ? sheet.getDataRange().getValues() : [];
  const i = values.findIndex((v, n) => n > 0 && String(v[0]) === String(id));
  if (i === -1) return null;
  sheet.deleteRow(i + 1);
  return rowsToObjects([values[i]], values[0])[0];
}

const _TGL_RE = /^\d{4}-\d{2}-\d{2}$/;

function _validasiCakupan(d) {
  if (['semua', 'kategori', 'barang'].indexOf(d.cakupan) === -1) return 'Pilihan barang tidak valid';
  if (d.cakupan !== 'semua' && !(Array.isArray(d.daftar) && d.daftar.length)) {
    return d.cakupan === 'barang' ? 'Pilih minimal satu barang' : 'Pilih minimal satu kategori';
  }
  return '';
}

function _bulatPositif(v) { const n = Number(v); return n > 0 && Math.floor(n) === n; }

function savePromo(token, data) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  const d = data || {};
  const nama = _rapikanNama(d.nama);
  const salah = !nama ? 'Nama promo wajib diisi'
    : !_TGL_RE.test(d.mulai || '') ? 'Tanggal mulai wajib diisi'
    : d.selesai && !_TGL_RE.test(d.selesai) ? 'Tanggal selesai tidak valid'
    : d.selesai && d.selesai < d.mulai ? 'Tanggal selesai lebih awal dari tanggal mulai'
    : ['nilai', 'jumlah'].indexOf(d.dasar) === -1 ? 'Dasar hitungan tidak valid'
    : !(Number(d.kelipatan) > 0) ? 'Kelipatan harus lebih dari 0'
    : !_bulatPositif(d.poin) ? 'Poin harus bilangan bulat lebih dari 0'
    : !(Number(d.minimal || 0) >= 0) ? 'Minimal belanja tidak valid'
    : Number(d.maksNota || 0) && !_bulatPositif(d.maksNota) ? 'Batas poin per nota harus bilangan bulat'
    : !_bulatPositif(d.masaHari) || Number(d.masaHari) > 3650 ? 'Masa berlaku harus 1 sampai 3650 hari'
    : _validasiCakupan(d);
  if (salah) return { success: false, message: salah };

  return _denganLock(() => {
    _siapkanPoin();
    const r = _simpanBaris(getSheet(SHEETS.PROMO_POIN), 'IDPromo', d.id, 'PRM', {
      Nama: _teksSel(nama), Mulai: _teksSel(d.mulai), Selesai: _teksSel(d.selesai), Cakupan: d.cakupan,
      Daftar: d.cakupan === 'semua' ? '' : JSON.stringify(d.daftar.map(String)), Dasar: d.dasar,
      Minimal: Number(d.minimal || 0), Kelipatan: Number(d.kelipatan), Poin: Number(d.poin),
      MaksNota: Number(d.maksNota || 0), MasaHari: Number(d.masaHari),
      Status: d.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif'
    }, auth.user.username);
    if (r.error) return { success: false, message: r.error };
    _buangKonfigPoin();
    logActivity(auth.user.username, d.id ? 'UPDATE_PROMO_POIN' : 'ADD_PROMO_POIN', r.id + ' - ' + JSON.stringify(d));
    return { success: true, message: 'Promo tersimpan', id: r.id };
  });
}

function deletePromo(token, id) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  return _denganLock(() => {
    const p = _hapusBaris(getSheet(SHEETS.PROMO_POIN), id);
    if (!p) return { success: false, message: 'Promo tidak ditemukan' };
    _buangKonfigPoin();
    logActivity(auth.user.username, 'DELETE_PROMO_POIN', id + ' - ' + p.Nama);
    return { success: true, message: 'Promo dihapus. Poin yang sudah didapat pelanggan tetap berlaku.' };
  });
}

function savePengaturanPoin(token, data) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  const d = data || {};
  const nilai = Number(d.nilai || 0), minimal = Number(d.minimal || 0);
  const salah = !(nilai >= 0) ? 'Nilai poin tidak valid'
    : !(minimal >= 0) || Math.floor(minimal) !== minimal ? 'Minimal poin harus bilangan bulat' : _validasiCakupan(d);
  if (salah) return { success: false, message: salah };
  const isi = JSON.stringify({
    nilai: nilai, minimal: minimal, cakupan: d.cakupan,
    daftar: d.cakupan === 'semua' ? [] : d.daftar.map(String), dapatSaatPakai: d.dapatSaatPakai === true
  });
  return _denganLock(() => {
    _siapkanPoin();
    const sheet = getSheet(SHEETS.SETTINGS);
    const i = sheet.getDataRange().getValues().findIndex(v => v[0] === 'poin');
    if (i === -1) sheet.appendRow(['poin', isi]);
    else sheet.getRange(i + 1, 2).setValue(isi);
    _buangKonfigPoin();
    logActivity(auth.user.username, 'UPDATE_PENGATURAN_POIN', isi);
    return { success: true, message: 'Pengaturan poin tersimpan' };
  });
}

function saveHadiah(token, data) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  const d = data || {};
  const nama = _rapikanNama(d.nama), stok = Number(d.stok || 0);
  if (!nama) return { success: false, message: 'Nama hadiah wajib diisi' };
  if (!_bulatPositif(d.poin)) return { success: false, message: 'Nilai poin harus bilangan bulat lebih dari 0' };
  if (!(stok >= 0) || Math.floor(stok) !== stok) return { success: false, message: 'Stok harus bilangan bulat, minimal 0' };
  return _denganLock(() => {
    const r = _simpanBaris(_siapkanSheet(SHEETS.HADIAH, HADIAH_HEADERS), 'IDHadiah', d.id, 'HDH', {
      Nama: _teksSel(nama), Poin: Number(d.poin), Stok: stok, Spesifikasi: _teksSel(d.spesifikasi),
      Keterangan: _teksSel(d.keterangan), Status: d.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif'
    }, auth.user.username);
    if (r.error) return { success: false, message: r.error };
    logActivity(auth.user.username, d.id ? 'UPDATE_HADIAH' : 'ADD_HADIAH', r.id + ' - ' + nama + ' ' + d.poin + ' poin, stok ' + stok);
    return { success: true, message: 'Hadiah tersimpan', id: r.id };
  });
}

/** base64Data kosong = hapus gambar. */
function uploadGambarHadiah(token, id, base64Data, mimeType) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  const invalid = base64Data ? validateImageUpload_(base64Data, mimeType) : '';
  if (invalid) return { success: false, message: invalid };
  return _denganLock(() => {
    const sheet = getSheet(SHEETS.HADIAH);
    const values = sheet ? sheet.getDataRange().getValues() : [[]];
    const i = values.findIndex((v, n) => n > 0 && String(v[0]) === String(id));
    if (i === -1) return { success: false, message: 'Hadiah tidak ditemukan' };
    const c = values[0].indexOf('Gambar');
    const baru = base64Data ? _simpanGambar(HADIAH_FOLDER_NAME, String(id), base64Data, mimeType) : '';
    sheet.getRange(i + 1, c + 1).setValue(_teksSel(baru));
    if (values[i][c]) trashGambarFile_(values[i][c]);
    logActivity(auth.user.username, 'GAMBAR_HADIAH', id);
    return { success: true, message: 'Gambar hadiah tersimpan' };
  });
}

function deleteHadiah(token, id) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  return _denganLock(() => {
    const h = _hapusBaris(getSheet(SHEETS.HADIAH), id);
    if (!h) return { success: false, message: 'Hadiah tidak ditemukan' };
    if (h.Gambar) trashGambarFile_(h.Gambar);
    logActivity(auth.user.username, 'DELETE_HADIAH', id + ' - ' + h.Nama);
    return { success: true, message: 'Hadiah dihapus' };
  });
}

// ====== TUKAR HADIAH & KOREKSI ======

function getPenukaran(token) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  const data = getAllData(SHEETS.POIN_LOG).map(l => ({
    id: String(l.IDPoin), tanggal: formatDateTime(l.DibuatPada || l.Tanggal), nama: String(l.Nama), jenis: String(l.Jenis),
    poin: Number(l.Poin || 0), hadiah: String(l.NamaHadiah || ''), cara: String(l.Cara || ''),
    catatan: String(l.Catatan || ''), status: String(l.Status), oleh: String(l.DibuatOleh || ''),
    dibatalkanOleh: String(l.DibatalkanOleh || '')
  })).reverse().slice(0, 500);
  return { success: true, data: data };
}

function _barisPoinLog(o) {
  return POIN_LOG_HEADERS.map(k => o[k] === undefined ? '' : o[k]);
}

/**
 * Tukar poin dengan hadiah, diserahkan langsung di toko.
 * data = { idKontak, idHadiah, cara: 'QR' | 'Manual', clientId, ulang? }
 */
function tukarHadiah(token, data) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  const d = data || {};
  return _denganLock(() => {
    const logSheet = _siapkanSheet(SHEETS.POIN_LOG, POIN_LOG_HEADERS);
    const cid = _idDariKlien(d, 'TK');
    if (!cid) return { success: false, message: 'Nomor penukaran tidak valid' };
    const lama = _hasilSebelumnya(auth.user.username, cid, d, logSheet, 'id');
    if (lama) return lama;

    const c = getAllData(SHEETS.KONTAK).find(x => String(x.IDKontak) === String(d.idKontak));
    if (!c || !_isMember(c)) return { success: false, message: 'Member tidak ditemukan atau tidak aktif' };
    const hSheet = getSheet(SHEETS.HADIAH);
    const values = hSheet ? hSheet.getDataRange().getValues() : [[]];
    const i = values.findIndex((v, n) => n > 0 && String(v[0]) === String(d.idHadiah));
    const h = i === -1 ? null : _hadiahBaris(rowsToObjects([values[i]], values[0])[0]);
    if (!h || h.status !== 'Aktif') return { success: false, message: 'Hadiah tidak ditemukan atau tidak aktif' };
    if (h.stok < 1) return { success: false, message: 'Stok ' + h.nama + ' habis' };
    const saldo = _saldoPoin(c.Nama).saldo;
    if (saldo < h.poin) {
      return { success: false, message: 'Poin tidak cukup. Saldo ' + c.Nama + ': ' + saldo + ' poin, dibutuhkan ' + h.poin };
    }

    const cara = d.cara === 'QR' ? 'QR' : 'Manual';
    const now = new Date();
    _appendRows(logSheet, [_barisPoinLog({
      IDPoin: cid, Tanggal: now, Nama: _teksSel(c.Nama), Jenis: 'Tukar', Poin: -h.poin, IDHadiah: h.id,
      NamaHadiah: _teksSel(h.nama), Cara: cara, Status: 'Aktif', DibuatOleh: auth.user.username, DibuatPada: now
    })]);
    hSheet.getRange(i + 1, values[0].indexOf('Stok') + 1).setValue(h.stok - 1);
    logActivity(auth.user.username, 'TUKAR_HADIAH', cid + ' ' + c.Nama + ' → ' + h.nama + ' (' + h.poin + ' poin, ' + cara + ')');
    const hasil = {
      success: true, message: 'Hadiah berhasil ditukar', id: cid, nama: String(c.Nama), nomor: String(c.IDKontak),
      hadiah: h.nama, poin: h.poin, sisaPoin: saldo - h.poin, cara: cara, tanggal: formatDateTime(now), oleh: auth.user.username
    };
    SpreadsheetApp.flush();  // sebelum lock dilepas: kasir lain harus membaca saldo & stok terbaru
    _ingatHasil(auth.user.username, cid, hasil, hasil);
    return hasil;
  });
}

function batalTukar(token, id) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  return _denganLock(() => {
    const sheet = getSheet(SHEETS.POIN_LOG);
    const values = sheet ? sheet.getDataRange().getValues() : [[]];
    const i = values.findIndex((v, n) => n > 0 && String(v[0]) === String(id));
    if (i === -1) return { success: false, message: 'Penukaran tidak ditemukan' };
    const l = rowsToObjects([values[i]], values[0])[0];
    if (String(l.Status) !== 'Aktif') return { success: false, message: 'Sudah dibatalkan sebelumnya' };
    // Membatalkan tambahan poin yang sudah terpakai akan membuat saldo minus
    if (Number(l.Poin) > 0 && _saldoPoin(l.Nama).saldo < Number(l.Poin)) {
      return { success: false, message: 'Tidak bisa dibatalkan: poinnya sudah dipakai atau hangus' };
    }
    _tulisKolomBaris(sheet, i + 1, values[0], values[i], { Status: 'Dibatalkan', DibatalkanOleh: auth.user.username });
    const hSheet = getSheet(SHEETS.HADIAH);
    if (String(l.Jenis) === 'Tukar' && hSheet) {
      const hv = hSheet.getDataRange().getValues();
      const n = hv.findIndex((v, r) => r > 0 && String(v[0]) === String(l.IDHadiah));
      const c = hv[0].indexOf('Stok');
      if (n !== -1) hSheet.getRange(n + 1, c + 1).setValue(Number(hv[n][c] || 0) + 1);
    }
    SpreadsheetApp.flush();
    logActivity(auth.user.username, 'BATAL_POIN', id + ' ' + l.Nama);
    return { success: true, message: 'Dibatalkan. Poin dikembalikan seperti semula.' };
  });
}

/** Tambah / kurangi poin manual. data = { idKontak, jumlah (±), catatan, masaHari } */
function koreksiPoin(token, data) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  const d = data || {};
  const n = Number(d.jumlah), masa = Number(d.masaHari || POIN_MASA_HARI);
  const catatan = String(d.catatan || '').trim();
  if (!n || Math.floor(n) !== n) return { success: false, message: 'Jumlah poin harus bilangan bulat, bukan 0' };
  if (!catatan) return { success: false, message: 'Alasan koreksi wajib diisi' };
  if (n > 0 && (!_bulatPositif(masa) || masa > 3650)) return { success: false, message: 'Masa berlaku harus 1 sampai 3650 hari' };
  return _denganLock(() => {
    const sheet = _siapkanSheet(SHEETS.POIN_LOG, POIN_LOG_HEADERS);
    const c = getAllData(SHEETS.KONTAK).find(x => String(x.IDKontak) === String(d.idKontak));
    if (!c || !_isMember(c)) return { success: false, message: 'Member tidak ditemukan atau tidak aktif' };
    const saldo = _saldoPoin(c.Nama).saldo;
    if (saldo + n < 0) return { success: false, message: 'Pengurangan melebihi saldo (' + saldo + ' poin)' };
    const now = new Date();
    const id = 'KP-' + Utilities.formatDate(now, 'Asia/Makassar', 'yyyyMMdd-HHmmss') + '-' + _rnd3();
    _appendRows(sheet, [_barisPoinLog({
      IDPoin: id, Tanggal: now, Nama: _teksSel(c.Nama), Jenis: 'Koreksi', Poin: n,
      Hangus: n > 0 ? _teksSel(_lkAddDays(formatDate(now), masa)) : '', Catatan: _teksSel(catatan),
      Status: 'Aktif', DibuatOleh: auth.user.username, DibuatPada: now
    })]);
    SpreadsheetApp.flush();
    logActivity(auth.user.username, 'KOREKSI_POIN', id + ' ' + c.Nama + ' ' + n + ' — ' + catatan);
    return { success: true, message: 'Poin dikoreksi. Saldo sekarang ' + (saldo + n) };
  });
}
