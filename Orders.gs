/**
 * ============================================================
 * FAZA MART - Toko online & pesanan (Orders)
 * ============================================================
 * Halaman publik pages/toko.html membaca getToko() dan mengirim buatPesanan().
 * Alur status: Baru → Diterima → Siap → Selesai (atau Dibatalkan).
 *   - Stok baru "dipesan" setelah Diterima. Stok di toko = stok lot − pesanan Diterima/Siap.
 *   - Pesanan boleh melebihi stok: kelebihannya pre order. Pembagian ready / pre order selalu dihitung
 *     dari stok saat ini (_tandaiSiap), tidak disimpan. Saat diselesaikan sebagian, sisa pre order
 *     menjadi pesanan lanjutan (kolom Induk, ID = id induk + '~2').
 *   - Transaksi Penjualan baru dicatat saat Selesai, lewat addPenjualan (data.idOrder).
 *
 * Satu baris = satu pesanan; daftar barang & biaya disimpan sebagai JSON supaya tersimpan
 * dalam satu tulisan. Versi naik setiap ada perubahan (penjaga bila dua orang mengubah bersamaan).
 *
 * getToko, buatPesanan, getPesanan, dan jawabPesanan dipanggil TANPA login. Jangan pernah
 * menambahkan HPP, harga beli, laba, pemasok, No. HP, atau alamat ke hasilnya.
 * ============================================================
 */

const ORDER_HEADERS = [
  'IDOrder', 'Kode', 'Tanggal', 'Nama', 'NoHP', 'IDKontak', 'Cara', 'Alamat', 'Catatan', 'Items', 'Biaya',
  'Total', 'Status', 'DisetujuiPada', 'Alasan', 'IDPenjualan', 'Riwayat', 'Versi', 'DiubahOleh', 'DiubahPada', 'Induk'
];
const _ORDER_KOLOM_TEKS = ['Kode', 'Nama', 'NoHP', 'Alamat', 'Catatan', 'Alasan'];
const BARANG_KOLOM_WEB = ['HargaPromo', 'PromoMulai', 'PromoSelesai', 'Deskripsi', 'TampilWeb', 'PreOrder'];
const ORDER_MAKS_BARU_PER_HP = 3;    // pesanan yang belum dicek toko, per No. WA
const ORDER_MAKS_PER_JAM = 60;       // seluruh toko (penangkal pesanan iseng)
const ORDER_MAKS_ITEM = 50;
const _KUNCI_TOKO = 'toko_v1';
const _KUNCI_ORDER_BARU = 'order_baru_v1';
const _WEB = 'toko-online';          // "pengguna" di Log untuk tindakan pembeli

// ====== HARGA BARANG ======

/** Harga yang berlaku pada tgl (yyyy-MM-dd): harga promo bila sedang masanya. Pasangannya hargaBerlaku (JavaScript.html). */
function _hargaBerlaku(b, tgl) {
  const normal = Number(b.HargaJual || 0), promo = Number(b.HargaPromo || 0);
  if (!(promo > 0) || promo >= normal) return normal;
  if (b.PromoMulai && tgl < formatDate(b.PromoMulai)) return normal;
  if (b.PromoSelesai && tgl > formatDate(b.PromoSelesai)) return normal;
  return promo;
}

/** Ubah harga jual & harga promo (Admin dan Owner). kodeBarang = satu kode atau array kode (semua varian). data = { hargaJual, hargaPromo, promoMulai, promoSelesai } */
function updateHargaBarang(token, kodeBarang, data) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  const d = data || {};
  const harga = Number(d.hargaJual), promo = Number(d.hargaPromo || 0);
  const mulai = promo ? String(d.promoMulai || '') : '', selesai = promo ? String(d.promoSelesai || '') : '';
  const salah = !(harga > 0) || !isFinite(harga) ? 'Harga jual harus lebih dari 0'
    : !(promo >= 0) || !isFinite(promo) ? 'Harga promo tidak valid'
    : promo && promo >= harga ? 'Harga promo harus lebih rendah dari harga jual'
    : (mulai && !_TGL_RE.test(mulai)) || (selesai && !_TGL_RE.test(selesai)) ? 'Tanggal promo tidak valid'
    : mulai && selesai && selesai < mulai ? 'Tanggal selesai promo lebih awal dari tanggal mulai' : '';
  if (salah) return { success: false, message: salah };
  // Harga satuan besar: diterapkan ke barang yang punya satuan dengan nama & isi yang sama
  const besar = Array.isArray(d.kemasan) ? d.kemasan.map(k => ({ nama: _rapikanNama((k || {}).nama).toLowerCase(), isi: Number((k || {}).isi), harga: Number((k || {}).harga) || 0 })) : [];
  if (besar.some(k => !(k.harga >= 0) || !isFinite(k.harga))) return { success: false, message: 'Harga satuan besar tidak valid' };

  return _denganLock(() => {
    const sheet = getSheet(SHEETS.BARANG);
    _pastikanKolom(sheet, BARANG_KOLOM_WEB);
    const values = sheet.getDataRange().getValues();
    const h = values[0];
    const kode = [...new Set([].concat(kodeBarang).map(k => String(k).trim()))];
    const baris = kode.map(k => values.findIndex((v, n) => n > 0 && String(v[0]).trim() === k));
    if (!kode.length || baris.indexOf(-1) !== -1) return { success: false, message: 'Barang tidak ditemukan' };
    const isi = { HargaJual: harga, HargaPromo: promo || '', PromoMulai: _teksSel(mulai), PromoSelesai: _teksSel(selesai) };
    baris.forEach(i => Object.keys(isi).forEach(k => sheet.getRange(i + 1, h.indexOf(k) + 1).setValue(isi[k])));
    const iKms = h.indexOf('Kemasan'), kemasan = {};
    if (besar.length && iKms >= 0) baris.forEach((i, n) => {
      const lama = _bacaKemasan(values[i][iKms]);
      if (!lama.length) return;
      kemasan[kode[n]] = lama.map(k => { const b = besar.find(x => x.nama === k.nama.toLowerCase() && x.isi === k.isi); return b ? Object.assign({}, k, { harga: b.harga }) : k; });
      sheet.getRange(i + 1, iKms + 1).setValue(_teksSel(JSON.stringify(kemasan[kode[n]])));
    });
    _buangToko();
    const lama = k => baris.map(i => Number(values[i][h.indexOf(k)] || 0)).join('/');
    logActivity(auth.user.username, 'UPDATE_HARGA', (kode.join(', ') + ' ' + lama('HargaJual') + ' → ' + harga +
      ', promo ' + lama('HargaPromo') + ' → ' + promo + (promo ? ' (' + (mulai || '…') + ' s/d ' + (selesai || '…') + ')' : '')).slice(0, 500));
    return {
      success: true, message: kode.length > 1 ? 'Harga ' + kode.length + ' varian tersimpan' : 'Harga tersimpan', kode: kode, kemasan: kemasan,
      harga: { HargaJual: harga, HargaPromo: promo, PromoMulai: mulai, PromoSelesai: selesai }
    };
  });
}

// ====== PEMBANTU ======

/** No. HP seragam: 08xx / 62xx / +62xx → "08xx". '' bila bukan nomor HP. */
function _kunciHp(hp) {
  let d = String(hp == null ? '' : hp).replace(/\D/g, '');
  if (d.indexOf('62') === 0) d = '0' + d.slice(2);
  else if (d.charAt(0) === '8') d = '0' + d;   // angka 0 di depan hilang karena pernah tersimpan sebagai angka
  return /^08\d{7,12}$/.test(d) ? d : '';
}

function _jsonAman(v, bawaan) {
  try { const x = JSON.parse(v || ''); return x && typeof x === 'object' ? x : bawaan; } catch (e) { return bawaan; }
}

function _bulat2(n) { return Math.round(n * 100) / 100; }
function _nomorOrder(id) { return String(id).split('-').pop().replace('~', '-').toUpperCase(); }
function _jumlahItem(items) { return items.reduce((s, it) => s + Math.round(it.qty * it.harga), 0); }
function _jumlahBiaya(biaya) { return biaya.reduce((s, b) => s + b.jumlah, 0); }

/** Isian Kartu Toko (Settings kartuToko). Pemesanan online tertutup sampai Admin membukanya. */
function _kartuToko(settings) {
  const s = settings || getSettings();
  const k = _jsonAman(s.kartuToko, {});
  const teks = v => { const t = String(v == null ? '' : v).trim(); return /^isi /i.test(t) ? '' : t; };  // isian bawaan setup yang belum diganti
  const link = v => /^https:\/\/[^\s"'<>]+$/.test(teks(v)) ? teks(v) : '';
  return {
    nama: teks(s.namaToko) || 'Faza Mart', alamat: teks(s.alamatToko), email: teks(s.emailToko),
    slogan: teks(k.slogan), wa: _kunciHp(k.wa) || _kunciHp(s.teleponToko), jamBuka: teks(k.jamBuka),
    maps: link(k.maps), instagram: link(k.instagram), facebook: link(k.facebook), tiktok: link(k.tiktok),
    buka: k.buka === true, info: teks(k.info)
  };
}

function _orderBaris(o) {
  return {
    id: String(o.IDOrder), nomor: _nomorOrder(o.IDOrder), kode: String(o.Kode || ''), tanggal: formatDateTime(o.Tanggal),
    nama: String(o.Nama), noHp: String(o.NoHP || ''), idKontak: String(o.IDKontak || ''),
    cara: String(o.Cara) === 'Antar' ? 'Antar' : 'Ambil', alamat: String(o.Alamat || ''), catatan: String(o.Catatan || ''),
    items: _jsonAman(o.Items, []), biaya: _jsonAman(o.Biaya, []), total: Number(o.Total || 0),
    status: String(o.Status), disetujui: o.DisetujuiPada ? formatDateTime(o.DisetujuiPada) : '',
    alasan: String(o.Alasan || ''), idPenjualan: String(o.IDPenjualan || ''), riwayat: _jsonAman(o.Riwayat, []),
    versi: Number(o.Versi || 0), diubahOleh: String(o.DiubahOleh || ''), induk: String(o.Induk || '')
  };
}

/** Yang boleh dilihat pembeli. Tanpa No. HP, alamat, catatan, kontak, dan nama staf. */
function _orderPublik(o, poin) {
  return {
    kode: o.kode, nomor: o.nomor, tanggal: o.tanggal, nama: o.nama, status: o.status, cara: o.cara,
    items: o.items.map(it => ({ nama: it.nama, satuan: it.satuan, qty: it.qty, siap: it.siap === undefined ? it.qty : it.siap, harga: it.harga, qtyAwal: it.qtyAwal, hargaAwal: it.hargaAwal })),
    biaya: o.biaya.map(b => ({ nama: b.nama, jumlah: b.jumlah })), total: o.total,
    disetujui: !!o.disetujui, alasan: o.alasan, poin: poin || 0,
    riwayat: o.riwayat.map(r => ({ status: r.status, waktu: r.waktu }))
  };
}

/**
 * Pesanan sebagai data publik, lengkap dengan poin dari notanya bila sudah selesai, pembagian
 * ready / pre order, dan pesanan lanjutannya. semua = seluruh pesanan (untuk membagi stok).
 */
function _ordersPublik(list, semua) {
  _tandaiSiap(semua);
  const poin = {};
  if (list.some(o => o.idPenjualan)) {
    getActivePenjualan().forEach(p => { poin[String(p.IDPenjualan).trim()] = Number(p.Poin || 0); });
  }
  return list.map(o => {
    const p = _orderPublik(o, poin[o.idPenjualan]);
    const l = semua.filter(x => x.induk === o.id && x.status !== 'Dibatalkan').pop();
    if (l) p.lanjutan = { kode: l.kode, nomor: l.nomor, status: l.status };
    return p;
  });
}

function _ordersPublikMember(idKontak) {
  const semua = _semuaOrder();
  return _ordersPublik(semua.filter(o => o.idKontak === idKontak).reverse().slice(0, 10), semua);
}

function _semuaOrder() {
  return getAllData(SHEETS.ORDERS).filter(o => o.IDOrder).map(_orderBaris);
}

/** Σ qty pesanan Diterima / Siap per barang. kecualiId = pesanan yang sedang diubah. */
function _dipesan(orders, kecualiId) {
  const map = {};
  orders.forEach(o => {
    if ((o.status !== 'Diterima' && o.status !== 'Siap') || o.id === kecualiId) return;
    o.items.forEach(it => { map[it.kode] = _bulat2((map[it.kode] || 0) + Number(it.qty || 0)); });
  });
  return map;
}

/**
 * Isi it.siap (jumlah yang tersedia) pada setiap barang pesanan yang masih berjalan; qty − siap = pre order.
 * Stok dibagikan ke pesanan yang sudah diterima: yang Siap dulu, lalu menurut waktu pesan. Pesanan Baru
 * dihitung dari sisanya tanpa mengunci stok.
 */
function _tandaiSiap(orders, stok) {
  const terima = o => o.status === 'Diterima' || o.status === 'Siap';
  const jalan = orders.filter(o => terima(o) || o.status === 'Baru');
  if (!jalan.length) return orders;
  const sisa = Object.assign({}, stok || _stokLot());
  jalan.sort((a, b) => (b.status === 'Siap') - (a.status === 'Siap') || terima(b) - terima(a) ||
    a.tanggal.localeCompare(b.tanggal) || a.id.localeCompare(b.id));
  jalan.forEach(o => o.items.forEach(it => {
    it.siap = Math.max(0, Math.min(it.qty, _bulat2(sisa[it.kode] || 0)));
    if (terima(o)) sisa[it.kode] = _bulat2((sisa[it.kode] || 0) - it.siap);
  }));
  return orders;
}

function _adaPreOrder(o) { return o.items.some(it => it.siap !== undefined && it.siap < it.qty); }

function _stokLot() {
  const map = {};
  getActiveLots().forEach(l => {
    const k = String(l.KodeBarang).trim();
    map[k] = (map[k] || 0) + Number(l.SisaQty || 0);
  });
  return map;
}

/** Tulis perubahan satu pesanan (di dalam lock). Kolom teks dipaksa tetap teks (angka 0 No. HP). */
function _tulisOrder(sheet, baris, headers, nilai, perubahan, username) {
  const isi = Object.assign({ Versi: Number(nilai[headers.indexOf('Versi')] || 0) + 1 }, perubahan, { DiubahOleh: username, DiubahPada: new Date() });
  Object.keys(isi).forEach(k => { if (_ORDER_KOLOM_TEKS.indexOf(k) !== -1) isi[k] = _teksSel(isi[k]); });
  const lama = nilai.map((v, c) => _ORDER_KOLOM_TEKS.indexOf(headers[c]) !== -1 ? _teksSel(v) : v);
  _tulisKolomBaris(sheet, baris, headers, lama, isi);
  _buangToko();
  return isi.Versi;
}

/** Cari satu pesanan di dalam lock. cocok(baris) → boolean. */
function _cariOrder(cocok) {
  const sheet = getSheet(SHEETS.ORDERS);
  const values = sheet ? sheet.getDataRange().getValues() : [[]];
  const semua = rowsToObjects(values.slice(1), values[0]).map(o => o.IDOrder ? _orderBaris(o) : { id: '', items: [] });
  const i = semua.findIndex(o => o.id && cocok(o));
  if (i === -1) return null;
  const o = semua[i];
  return {
    order: o, semua: semua,
    tulis: (perubahan, username, status) => {
      if (status) {
        perubahan.Status = status;
        perubahan.Riwayat = JSON.stringify(o.riwayat.concat({ status: status, waktu: formatDateTime(new Date()), oleh: username }).slice(-30));
      }
      const versi = _tulisOrder(sheet, i + 2, values[0], values[i + 1], perubahan, username);
      SpreadsheetApp.flush();  // sebelum lock dilepas: orang lain harus membaca status terbaru
      return versi;
    }
  };
}

function _ambilCacheBesar(kunci) {
  try {
    const c = CacheService.getScriptCache();
    const m = _jsonAman(c.get(kunci), null);
    if (!m) return null;
    let s = '';
    for (let i = 0; i < m.n; i++) {
      const p = c.get(kunci + '_' + m.id + '_' + i);
      if (p == null) return null;
      s += p;
    }
    return JSON.parse(s);
  } catch (e) { console.error('Cache toko:', e); return null; }
}

/** CacheService menampung 100 KB per kunci: isi dipecah. */
function _simpanCacheBesar(kunci, nilai, detik) {
  try {
    const s = JSON.stringify(nilai), P = 30000, c = CacheService.getScriptCache();
    const n = Math.ceil(s.length / P);
    if (n > 25) return;
    const id = _rnd3() + Date.now();
    for (let i = 0; i < n; i++) c.put(kunci + '_' + id + '_' + i, s.slice(i * P, (i + 1) * P), detik + 30);
    c.put(kunci, JSON.stringify({ id: id, n: n }), detik);
  } catch (e) { console.error('Simpan cache toko:', e); }
}

/** Dipanggil setiap harga, barang, identitas toko, atau pesanan berubah. */
function _buangToko() {
  try {
    const c = CacheService.getScriptCache();
    c.remove(_KUNCI_TOKO);
    c.remove(_KUNCI_ORDER_BARU);
  } catch (e) { /* kedaluwarsa sendiri */ }
}

// ====== PUBLIK: HALAMAN TOKO ======

/** Barang yang tampil di toko: { kode: { ...data publik } }. */
function _barangToko(orders) {
  const hariIni = formatDate(new Date());
  const stok = _stokLot(), dipesan = _dipesan(orders);
  const hasil = {};
  getAllData(SHEETS.BARANG).forEach(b => {
    const kode = String(b.KodeBarang).trim();
    const harga = _hargaBerlaku(b, hariIni), normal = Number(b.HargaJual || 0);
    if (!kode || String(b.Status) !== 'Aktif' || String(b.TampilWeb || '') === 'Tidak' || !(harga > 0)) return;
    hasil[kode] = {
      kode: kode, nama: String(b.NamaBarang), kategori: String(b.Kategori || 'Umum'), satuan: String(b.Satuan || ''),
      harga: harga, coret: harga < normal ? normal : 0, preOrder: String(b.PreOrder || '') !== 'Tidak',
      promoSampai: harga < normal && b.PromoSelesai ? formatDate(b.PromoSelesai) : '',
      stok: Math.max(0, _bulat2((stok[kode] || 0) - (dipesan[kode] || 0))),
      gambarUrl: gambarUrl_(b.Gambar, 500), deskripsi: String(b.Deskripsi || ''),
      sumberFoto: b.Gambar ? String(b.GambarSumber || '') : '',
      produk: b.Varian ? String(b.Produk || '').trim() : '', varian: b.Produk ? String(b.Varian || '').trim() : '',
      atribut: b.Produk && b.Varian ? _bacaAtribut(b.Atribut) : []
    };
  });
  return hasil;
}

/** PUBLIK (tanpa login): identitas toko, barang, harga, stok, dan promo. */
function getToko() {
  const simpanan = _ambilCacheBesar(_KUNCI_TOKO);
  if (simpanan) return simpanan;
  const hasil = _readOnly(() => {
    const s = getSettings();
    const barang = _barangToko(_semuaOrder());
    return Object.assign({
      success: true, toko: _kartuToko(s),
      barang: Object.keys(barang).map(k => barang[k]).sort((a, b) => a.nama.localeCompare(b.nama))
    }, _promoPublik(s));
  });
  _simpanCacheBesar(_KUNCI_TOKO, hasil, 60);
  return hasil;
}

/** Satuan yang boleh dipesan pecahan (0,5 kg); selain itu harus bilangan bulat. */
function _satuanPecahan(s) { return /^(kg|kilo|kilogram|g|gr|gram|ons|l|lt|ltr|liter|m|mtr|meter)$/i.test(String(s || '').trim()); }

/**
 * PUBLIK: pembeli mengirim keranjang.
 * data = { clientId, ulang?, nama, noHp, cara, alamat, catatan, items: [{ kode, qty, harga, po }], situs }
 * po = jumlah pre order yang dilihat pembeli.
 * situs = kolom jebakan (tersembunyi); hanya robot yang mengisinya.
 * Harga berbeda, pre order bertambah, atau barang tanpa pre order melebihi stok → { berubah: true, barang }
 * tanpa menyimpan.
 */
function buatPesanan(data) {
  const d = data || {};
  const nama = _rapikanNama(d.nama).slice(0, 60), hp = _kunciHp(d.noHp);
  const cara = d.cara === 'Antar' ? 'Antar' : 'Ambil';
  const alamat = String(d.alamat || '').trim().slice(0, 300), catatan = String(d.catatan || '').trim().slice(0, 300);
  const tolak = pesan => ({ success: false, message: pesan });
  if (d.situs) return tolak('Pesanan tidak bisa diproses');
  if (nama.length < 2 || !_kunciNama(nama)) return tolak('Isi nama Anda');
  if (!hp) return tolak('No. WhatsApp tidak valid. Contoh: 081234567890');
  if (cara === 'Antar' && alamat.length < 8) return tolak('Isi alamat lengkap untuk pengantaran');
  const cid = _idDariKlien(d, 'OR');
  if (!cid) return tolak('Nomor pesanan tidak valid. Muat ulang halaman ini.');
  if (!Array.isArray(d.items) || !d.items.length) return tolak('Keranjang masih kosong');
  if (d.items.length > ORDER_MAKS_ITEM) return tolak('Maksimal ' + ORDER_MAKS_ITEM + ' jenis barang per pesanan');
  const minta = {};
  for (let i = 0; i < d.items.length; i++) {
    const it = d.items[i] || {}, kode = String(it.kode || '').trim(), qty = Number(it.qty);
    if (!kode || minta[kode] || !(qty > 0) || qty > 100000) return tolak('Isi keranjang tidak valid. Muat ulang halaman ini.');
    minta[kode] = { qty: _bulat2(qty), harga: Number(it.harga), po: Number(it.po) || 0 };
  }

  return _denganLock(() => {
    const pemilik = _WEB + hp;
    const lama = _hasilSebelumnya(pemilik, cid, {}, null, 'id');
    if (lama) return lama;
    const sheet = _siapkanSheet(SHEETS.ORDERS, ORDER_HEADERS);
    const mentah = getAllData(SHEETS.ORDERS).filter(o => o.IDOrder);
    const orders = mentah.map(_orderBaris);
    const ada = orders.find(o => o.id === cid);
    if (ada) {
      return ada.noHp === hp ? { success: true, id: ada.id, kode: ada.kode, nomor: ada.nomor, total: ada.total, duplikat: true }
        : tolak('Nomor pesanan sudah dipakai. Muat ulang halaman ini.');
    }

    const settings = getSettings();
    if (!_kartuToko(settings).buka) return Object.assign(tolak('Toko sedang tidak menerima pesanan online'), { tutup: true });
    if (orders.filter(o => o.status === 'Baru' && o.noHp === hp).length >= ORDER_MAKS_BARU_PER_HP) {
      return tolak('Masih ada ' + ORDER_MAKS_BARU_PER_HP + ' pesanan Anda yang belum dicek toko. Tunggu sebentar atau hubungi toko.');
    }
    const sejam = Date.now() - 3600 * 1000;
    if (mentah.filter(o => new Date(o.Tanggal).getTime() > sejam).length >= ORDER_MAKS_PER_JAM) {
      return tolak('Pesanan sedang sangat ramai. Mohon coba lagi nanti atau hubungi toko.');
    }

    // Harga & stok selalu dari server; yang berbeda dari layar pembeli harus disetujui dulu
    const barang = _barangToko(orders);
    const berubah = [];
    const items = Object.keys(minta).map(kode => {
      const b = barang[kode], m = minta[kode];
      if (!b) { berubah.push({ kode: kode, hilang: true }); return null; }
      const po = _bulat2(Math.max(0, m.qty - b.stok));
      if (m.harga !== b.harga || po > (b.preOrder ? m.po : 0)) berubah.push({ kode: kode, harga: b.harga, coret: b.coret, stok: b.stok, preOrder: b.preOrder });
      return { kode: kode, nama: b.nama, satuan: b.satuan, qty: m.qty, harga: b.harga, qtyAwal: m.qty, hargaAwal: b.harga };
    });
    if (berubah.length) {
      return Object.assign(tolak('Harga atau stok barang di keranjang baru saja berubah. Periksa lagi sebelum memesan.'),
        { berubah: true, barang: berubah });
    }
    const pecah = items.find(it => !_satuanPecahan(it.satuan) && Math.floor(it.qty) !== it.qty);
    if (pecah) return tolak('Jumlah ' + pecah.nama + ' harus bilangan bulat');

    // Dikenali hanya bila tepat satu pelanggan aktif memakai nomor ini
    const cocok = getAllData(SHEETS.KONTAK).filter(c => _isMember(c) && _kunciHp(c.NoHP) === hp);
    const now = new Date(), kode = _kodeMemberBaru(), total = _jumlahItem(items);
    const baris = {
      IDOrder: cid, Kode: kode, Tanggal: now, Nama: _teksSel(nama), NoHP: _teksSel(hp),
      IDKontak: cocok.length === 1 ? String(cocok[0].IDKontak) : '', Cara: cara,
      Alamat: cara === 'Antar' ? _teksSel(alamat) : '', Catatan: _teksSel(catatan),
      Items: JSON.stringify(items), Biaya: '[]', Total: total, Status: 'Baru',
      Riwayat: JSON.stringify([{ status: 'Baru', waktu: formatDateTime(now), oleh: _WEB }]), Versi: 1
    };
    const h = sheet.getRange(1, 1, 1, Math.max(1, sheet.getLastColumn())).getValues()[0];
    _appendRows(sheet, [h.map(k => baris[k] === undefined ? '' : baris[k])]);
    SpreadsheetApp.flush();
    _buangToko();
    logActivity(_WEB, 'ORDER_BARU', cid + ' ' + nama + ' Total: ' + total);
    // Pengirim tidak diberi tahu apakah nomornya terdaftar sebagai member
    const hasil = { success: true, id: cid, kode: kode, nomor: _nomorOrder(cid), total: total };
    _ingatHasil(pemilik, cid, hasil, hasil);
    return hasil;
  });
}

const _KODE_RE = /^[a-r]{16}$/;

/** PUBLIK: pantau satu pesanan lewat kode acaknya. */
function getPesanan(kode) {
  const tolak = { success: false, message: 'Pesanan tidak ditemukan' };
  if (!_KODE_RE.test(String(kode || ''))) return tolak;
  return _readOnly(() => {
    const semua = _semuaOrder(), o = semua.find(x => x.kode === String(kode));
    return o ? { success: true, pesanan: _ordersPublik([o], semua)[0] } : tolak;
  });
}

/** PUBLIK: pembeli menyetujui rincian akhir atau membatalkan pesanannya. total = total yang dilihat pembeli. */
function jawabPesanan(kode, jawaban, total) {
  const tolak = pesan => ({ success: false, message: pesan });
  if (!_KODE_RE.test(String(kode || ''))) return tolak('Pesanan tidak ditemukan');
  return _denganLock(() => {
    const c = _cariOrder(o => o.kode === String(kode));
    if (!c) return tolak('Pesanan tidak ditemukan');
    const o = c.order;
    if (jawaban === 'setuju') {
      if (o.status !== 'Diterima' && o.status !== 'Siap') return tolak('Pesanan ini tidak menunggu persetujuan');
      if (Number(total) !== o.total) return Object.assign(tolak('Rincian pesanan baru saja diubah toko. Periksa lagi totalnya.'), { berubah: true });
      // Versi tetap: pesanan yang sedang dibuka di toko tidak perlu dimuat ulang karena persetujuan
      if (!o.disetujui) c.tulis({ DisetujuiPada: new Date(), Versi: o.versi }, _WEB);
      return { success: true, message: 'Terima kasih, pesanan disetujui' };
    }
    if (jawaban === 'batal') {
      if (o.status !== 'Baru' && !(o.status === 'Diterima' && !o.disetujui)) {
        return tolak('Pesanan sudah diproses. Hubungi toko untuk membatalkan.');
      }
      c.tulis({ Alasan: 'Dibatalkan pembeli' }, _WEB, 'Dibatalkan');
      logActivity(_WEB, 'ORDER_BATAL', o.id);
      return { success: true, message: 'Pesanan dibatalkan' };
    }
    return tolak('Permintaan tidak valid');
  });
}

// ====== ADMIN & OWNER ======

/** Semua pesanan berjalan + 200 pesanan terakhir yang sudah selesai / batal. */
function getOrders(token) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  return _readOnly(() => {
    const kontak = {};
    getAllData(SHEETS.KONTAK).forEach(c => { kontak[String(c.IDKontak)] = String(c.Nama); });
    let lama = 0;
    const data = _tandaiSiap(_semuaOrder()).reverse().filter(o => {
      if (o.status !== 'Selesai' && o.status !== 'Dibatalkan') return true;
      return ++lama <= 200;
    });
    data.forEach(o => { o.namaKontak = kontak[o.idKontak] || ''; });
    return { success: true, data: data };
  });
}

/** Hitungan ringan untuk angka di menu; dipanggil tiap menit oleh setiap aplikasi yang terbuka. */
function getOrderBaru(token) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  try {
    const s = CacheService.getScriptCache().get(_KUNCI_ORDER_BARU);
    if (s) return JSON.parse(s);
  } catch (e) { console.error('Cache order baru:', e); }
  const semua = _semuaOrder(), baru = semua.filter(o => o.status === 'Baru');
  const proses = _tandaiSiap(semua).filter(o => o.status === 'Diterima' || o.status === 'Siap');
  const hasil = {
    success: true, jumlah: baru.length, terakhir: baru.length ? baru[baru.length - 1].id : '',
    proses: proses.length, disetujui: proses.filter(o => o.disetujui).length,  // berubah → daftar di layar disegarkan
    buka: proses.map(o => o.id), pre: proses.filter(_adaPreOrder).map(o => o.id)  // untuk memberi tahu stok sudah datang
  };
  try { CacheService.getScriptCache().put(_KUNCI_ORDER_BARU, JSON.stringify(hasil), 60); } catch (e) { /* dibaca ulang nanti */ }
  return hasil;
}

const _PESAN_BENTROK = 'Pesanan ini baru saja diubah orang lain. Buka lagi untuk melihat yang terbaru.';

/**
 * Terima pesanan Baru, atau ubah rincian pesanan yang sudah Diterima / Siap.
 * data = { id, versi, items: [{ kode, qty, harga }], biaya: [{ nama, jumlah }], cara, alamat,
 *          idKontak, kontakBaru: nama?, paksa? }
 */
function simpanOrder(token, data) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  const d = data || {};
  const tolak = pesan => ({ success: false, message: pesan });
  if (!Array.isArray(d.items) || !d.items.length) return tolak('Minimal 1 barang');
  const biaya = [];
  for (const b of (Array.isArray(d.biaya) ? d.biaya : [])) {
    const nama = String((b && b.nama) || '').trim().slice(0, 60), jumlah = Number(b && b.jumlah);
    if (!nama && !jumlah) continue;
    if (!nama) return tolak('Nama biaya wajib diisi');
    if (!(jumlah > 0) || !isFinite(jumlah)) return tolak('Jumlah biaya ' + nama + ' tidak valid');
    biaya.push({ nama: nama, jumlah: Math.round(jumlah) });
  }
  const cara = d.cara === 'Antar' ? 'Antar' : 'Ambil';
  const alamat = cara === 'Antar' ? String(d.alamat || '').trim().slice(0, 300) : '';
  if (cara === 'Antar' && !alamat) return tolak('Alamat pengantaran wajib diisi');

  return _denganLock(() => {
    const c = _cariOrder(o => o.id === String(d.id));
    if (!c) return tolak('Pesanan tidak ditemukan');
    const o = c.order;
    if (o.versi !== Number(d.versi)) return Object.assign(tolak(_PESAN_BENTROK), { bentrok: true });
    if (['Baru', 'Diterima', 'Siap'].indexOf(o.status) === -1) return tolak('Pesanan ini sudah ' + o.status.toLowerCase());

    const barang = {};
    getAllData(SHEETS.BARANG).forEach(b => { barang[String(b.KodeBarang).trim()] = b; });
    const lama = {};
    o.items.forEach(it => { lama[it.kode] = it; });
    const items = [], sudah = {};
    for (const it of d.items) {
      const kode = String((it && it.kode) || '').trim(), qty = _bulat2(Number(it && it.qty)), harga = Number(it && it.harga);
      const b = barang[kode], l = lama[kode];
      if (!b) return tolak('Barang tidak dikenal: ' + ((l && l.nama) || kode || 'belum dipilih'));
      if (sudah[kode]) return tolak(b.NamaBarang + ' tercantum dua kali. Gabungkan jumlahnya.');
      sudah[kode] = true;
      if (!(qty > 0)) return tolak('Jumlah ' + b.NamaBarang + ' tidak valid');
      if (!(harga >= 0) || !isFinite(harga)) return tolak('Harga ' + b.NamaBarang + ' tidak valid');
      items.push({
        kode: kode, nama: String(b.NamaBarang), satuan: String(b.Satuan || ''), qty: qty, harga: harga,
        qtyAwal: l ? l.qtyAwal : 0, hargaAwal: l ? l.hargaAwal : harga
      });
    }
    if (!d.paksa) {
      const stok = _stokLot(), dipesan = _dipesan(c.semua, o.id);
      // Barang yang boleh pre order tidak perlu diperingatkan: kelebihannya tercatat sebagai pre order
      const kurang = items.filter(it => String(barang[it.kode].PreOrder || '') === 'Tidak' && it.qty > _bulat2((stok[it.kode] || 0) - (dipesan[it.kode] || 0)))
        .map(it => it.nama + ' (tersedia ' + Math.max(0, _bulat2((stok[it.kode] || 0) - (dipesan[it.kode] || 0))) + ', dipesan ' + it.qty + ')');
      if (kurang.length) return Object.assign(tolak('Stok kurang: ' + kurang.join('; ')), { kurang: true });
    }

    // Hubungkan ke kontak: pilih yang ada (No. HP kosong dilengkapi) atau buat member baru
    let idKontak = String(d.idKontak || '');
    if (d.kontakBaru) {
      const isi = { nama: d.kontakBaru, jenis: 'Pelanggan', noHp: o.noHp, alamat: alamat, catatan: '' };
      const semua = getAllData(SHEETS.KONTAK);
      const salah = _validasiKontak(isi, semua, '');
      if (salah) return tolak(salah);
      idKontak = _idKontakBaru('Pelanggan', semua.map(k => k.IDKontak));
      _appendRows(_sheetKontak(), [_barisKontak(idKontak, isi, auth.user.username)]);
    } else if (idKontak && idKontak !== o.idKontak) {
      const r = _ubahKontak(idKontak, k => !_isMember(k) ? { error: 'Kontak bukan pelanggan aktif' }
        : String(k.NoHP || '').trim() ? {} : { NoHP: _teksSel(o.noHp) });
      if (r.error) return tolak(r.error);
    }

    const total = _jumlahItem(items) + _jumlahBiaya(biaya);
    const ringkas = (a, b) => JSON.stringify([a.map(it => [it.kode, it.qty, it.harga]), b]);
    const sama = ringkas(items, biaya) === ringkas(o.items, o.biaya);
    const isi = {
      IDKontak: idKontak, Cara: cara, Alamat: alamat, Items: JSON.stringify(items), Biaya: JSON.stringify(biaya), Total: total
    };
    if (!sama) isi.DisetujuiPada = '';  // pembeli menyetujui rincian yang lama
    c.tulis(isi, auth.user.username, o.status === 'Baru' ? 'Diterima' : '');
    logActivity(auth.user.username, o.status === 'Baru' ? 'ORDER_TERIMA' : 'ORDER_UBAH', o.id + ' Total: ' + total);
    return { success: true, message: o.status === 'Baru' ? 'Pesanan diterima' : 'Perubahan tersimpan', id: o.id };
  });
}

/** data = { id, versi, aksi: 'siap' | 'belumSiap' | 'setuju' | 'batal', alasan } */
function ubahStatusOrder(token, data) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  const d = data || {};
  const aksi = {
    siap: { dari: ['Diterima'], ke: 'Siap', pesan: 'Pesanan ditandai siap' },
    belumSiap: { dari: ['Siap'], ke: 'Diterima', pesan: 'Pesanan dikembalikan ke Diterima' },
    setuju: { dari: ['Diterima', 'Siap'], ke: '', pesan: 'Ditandai sudah disetujui pembeli' },
    batal: { dari: ['Baru', 'Diterima', 'Siap'], ke: 'Dibatalkan', pesan: 'Pesanan dibatalkan' }
  }[d.aksi];
  if (!aksi) return { success: false, message: 'Permintaan tidak valid' };
  const alasan = String(d.alasan || '').trim().slice(0, 200);
  if (d.aksi === 'batal' && !alasan) return { success: false, message: 'Alasan pembatalan wajib diisi' };
  return _denganLock(() => {
    const c = _cariOrder(o => o.id === String(d.id));
    if (!c) return { success: false, message: 'Pesanan tidak ditemukan' };
    if (c.order.versi !== Number(d.versi)) return { success: false, message: _PESAN_BENTROK, bentrok: true };
    if (aksi.dari.indexOf(c.order.status) === -1) return { success: false, message: 'Pesanan ini sudah ' + c.order.status.toLowerCase() };
    if (d.aksi === 'siap') {
      _tandaiSiap(c.semua);
      if (!c.order.items.some(it => it.siap > 0)) return { success: false, message: 'Semua barang pesanan ini masih pre order (stok belum ada).' };
    }
    const isi = d.aksi === 'batal' ? { Alasan: alasan } : d.aksi === 'setuju' ? { DisetujuiPada: new Date() } : {};
    c.tulis(isi, auth.user.username, aksi.ke);
    logActivity(auth.user.username, 'ORDER_' + String(d.aksi).toUpperCase(), c.order.id + (alasan ? ' — ' + alasan : ''));
    return { success: true, message: aksi.pesan };
  });
}

// ====== KAITAN DENGAN PENJUALAN & KONTAK ======

/**
 * Dipanggil addPenjualan (di dalam lock, sebelum menulis). Return { error } atau { selesai(header, detail) }
 * yang menandai pesanan Selesai dengan rincian sesuai notanya. sisaPre = kode barang yang sisanya (pesanan −
 * terjual) masih pre order: dibuatkan pesanan lanjutan.
 */
function _orderUntukJual(idOrder, sisaPre) {
  const c = _cariOrder(o => o.id === String(idOrder));
  if (!c) return { error: 'Pesanan tidak ditemukan' };
  const o = c.order;
  if (o.status !== 'Diterima' && o.status !== 'Siap') return { error: 'Pesanan ' + o.nomor + ' sudah ' + o.status.toLowerCase() };
  return {
    selesai: (header, detail, username) => {
      const lama = {};
      o.items.forEach(it => { lama[it.kode] = it; });
      const items = detail.map(t => {
        const l = lama[String(t.KodeBarang).trim()] || {};
        return {
          kode: String(t.KodeBarang).trim(), nama: String(t.NamaBarang), satuan: l.satuan || '', qty: t.Qty, harga: t.HargaJual,
          qtyAwal: l.qtyAwal || 0, hargaAwal: l.hargaAwal || t.HargaJual
        };
      });
      const biaya = _jumlahBiaya(o.biaya) === header.BiayaLain ? o.biaya.slice()
        : header.BiayaLain ? [{ nama: 'Biaya lain', jumlah: header.BiayaLain }] : [];
      if (header.Diskon) biaya.push({ nama: header.PoinDipakai ? 'Diskon dan potongan poin' : 'Diskon', jumlah: -header.Diskon });
      const terjual = {};
      items.forEach(it => { terjual[it.kode] = _bulat2((terjual[it.kode] || 0) + Number(it.qty)); });
      const pre = (Array.isArray(sisaPre) ? sisaPre : []).map(String);
      const sisa = o.items.filter(it => pre.indexOf(it.kode) !== -1)
        .map(it => Object.assign({}, it, { qty: _bulat2(it.qty - (terjual[it.kode] || 0)) }))
        .filter(it => it.qty > 0)
        .map(it => ({ kode: it.kode, nama: it.nama, satuan: it.satuan, qty: it.qty, harga: it.harga, qtyAwal: it.qty, hargaAwal: it.hargaAwal }));
      if (sisa.length) _buatLanjutan(o, sisa, c.semua, username);
      c.tulis({
        Items: JSON.stringify(items), Biaya: JSON.stringify(biaya), Total: header.Total, IDPenjualan: header.IDPenjualan
      }, username, 'Selesai');
    }
  };
}

/**
 * Sisa pre order menjadi pesanan baru berstatus Diterima. Waktu pesannya sama dengan induk, sehingga
 * didahulukan saat stok datang. Ongkir pengantaran kedua diisi toko di pesanan ini.
 */
function _buatLanjutan(induk, items, semua, username) {
  const sheet = getSheet(SHEETS.ORDERS);
  _pastikanKolom(sheet, ORDER_HEADERS);
  const dasar = induk.id.replace(/~\d+$/, '');
  let n = 2;
  while (semua.some(o => o.id === dasar + '~' + n)) n++;
  const now = new Date();
  const baris = {
    IDOrder: dasar + '~' + n, Kode: _kodeMemberBaru(), Tanggal: new Date(induk.tanggal.replace(' ', 'T') + '+08:00'),
    Nama: _teksSel(induk.nama), NoHP: _teksSel(induk.noHp), IDKontak: induk.idKontak, Cara: induk.cara,
    Alamat: _teksSel(induk.alamat), Catatan: _teksSel(induk.catatan), Items: JSON.stringify(items), Biaya: '[]',
    Total: _jumlahItem(items), Status: 'Diterima', DisetujuiPada: induk.disetujui ? now : '', Induk: induk.id,
    Riwayat: JSON.stringify([{ status: 'Diterima', waktu: formatDateTime(now), oleh: username }]), Versi: 1, DiubahOleh: username, DiubahPada: now
  };
  const h = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  _appendRows(sheet, [h.map(k => baris[k] === undefined ? '' : baris[k])]);
  logActivity(username, 'ORDER_LANJUTAN', baris.IDOrder + ' dari ' + induk.id);
}

/**
 * Nota dihapus → pesanannya kembali ke Siap supaya bisa diselesaikan lagi. Pesanan lanjutan yang masih
 * berjalan digabung kembali; yang sudah selesai dibiarkan.
 */
function _orderNotaDihapus(idPenjualan, username) {
  const c = _cariOrder(o => o.idPenjualan === idPenjualan && o.status === 'Selesai');
  if (!c) return;
  const biaya = c.order.biaya.filter(b => b.jumlah > 0);  // diskon / poin diisi lagi saat diselesaikan ulang
  const items = c.order.items.map(it => Object.assign({}, it));
  const terbuka = c.semua.filter(o => o.induk === c.order.id && (o.status === 'Diterima' || o.status === 'Siap'));
  terbuka.forEach(l => l.items.forEach(it => {
    const ada = items.find(x => x.kode === it.kode);
    if (ada) ada.qty = _bulat2(ada.qty + it.qty); else items.push(it);
  }));
  c.tulis({
    IDPenjualan: '', Items: JSON.stringify(items), Biaya: JSON.stringify(biaya), Total: _jumlahItem(items) + _jumlahBiaya(biaya)
  }, username, 'Siap');
  terbuka.forEach(l => {
    const x = _cariOrder(o => o.id === l.id);
    x.tulis({ Alasan: 'Digabung kembali ke pesanan ' + c.order.nomor + ' (nota dihapus)' }, username, 'Dibatalkan');
  });
}

/** Pindahkan pesanan ke kontak lain (gabung kontak). */
function _pindahKontakOrder(idLama, idBaru) {
  const sheet = getSheet(SHEETS.ORDERS);
  if (!sheet || !idLama) return;
  const values = sheet.getDataRange().getValues();
  const col = values[0].indexOf('IDKontak');
  const sel = [];
  values.forEach((v, i) => { if (i && String(v[col]) === String(idLama)) sel.push(sheet.getRange(i + 1, col + 1).getA1Notation()); });
  if (sel.length) sheet.getRangeList(sel).setValue(idBaru);
}
