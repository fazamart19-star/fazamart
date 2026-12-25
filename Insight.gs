// =====================================================
// INSIGHT DASHBOARD: masalah, pertumbuhan, rencana (baca saja)
// Dipanggil _getDashboard (di dalam _readOnly), jadi sheet hanya dibaca sekali.
// Semua tanggal dibandingkan sebagai string yyyy-MM-dd (WITA).
// =====================================================

const IN_TAGIHAN_HARI = 30;   // hutang/piutang dianggap lama bila umurnya LEBIH dari ini
const IN_MARGIN_MIN = 5;      // margin (%) di bawah ini = tipis
const IN_HILANG_MIN_NOTA = 3; // minimal transaksi (180 hari) agar disebut pelanggan rutin
const IN_PIUTANG_BESAR = 1000000; // batas awal "piutang besar" (Settings 'batasPiutang')
const IN_KAS_BESAR = 500000;      // batas awal sorotan pemasukan/pengeluaran lain (Settings 'batasKasLain')

function _inGeser(tgl, hari) {
  return new Date(Date.parse(tgl) + hari * 86400000).toISOString().slice(0, 10);
}
function _inSelisih(dari, sampai) {
  return Math.round((Date.parse(sampai) - Date.parse(dari)) / 86400000);
}
/** Tanggal terakhir bulan ke-(bulan+geser) dari 'yyyy-MM-dd'. */
function _inAkhirBulan(tgl, geser) {
  return new Date(Date.UTC(+tgl.slice(0, 4), +tgl.slice(5, 7) + geser, 0)).toISOString().slice(0, 10);
}

/** Hutang/piutang belum lunas per orang, terbesar dulu. Hanya nota yang lolos saring(umur dalam hari). */
function _inPerOrang(hp, jenis, hariIni, saring) {
  const map = {};
  hp.forEach(h => {
    if (h.Jenis !== jenis) return;
    const hari = _inSelisih(formatDate(h.Tanggal), hariIni);
    if (!saring(hari)) return;
    const kunci = _kunciNama(h.Pihak);
    const g = map[kunci] || (map[kunci] = {
      nama: _rapikanNama(h.Pihak) || 'Umum', rekap: !!kunci, nota: 0, sisa: 0, umur: 0
    });
    g.nota++;
    g.sisa += Number(h.Sisa || 0);
    g.umur = Math.max(g.umur, hari);
  });
  return Object.keys(map).map(k => map[k]).sort((a, b) => b.sisa - a.sisa);
}

/** Pemasukan & pengeluaran lain (tanpa bagi hasil) dalam rentang tanggal, terbaru dulu. */
function _inKasLain(dari, sampai) {
  const ambil = (sheet, jenis, pihak) => getAllData(sheet)
    .filter(r => _inRangeStr(r.Tanggal, dari, sampai) && !(jenis === 'Pengeluaran' && _isBagiHasil(r.Kategori)))
    .map(r => ({
      tgl: formatDate(r.Tanggal), jenis: jenis, kategori: String(r.Kategori || 'Lainnya'),
      jumlah: Number(r.Jumlah || 0), pihak: String(r[pihak] || ''), catatan: String(r.Catatan || '')
    }));
  return ambil(SHEETS.PEMASUKAN_LAIN, 'Pemasukan', 'Sumber')
    .concat(ambil(SHEETS.PENGELUARAN_LAIN, 'Pengeluaran', 'Penerima'))
    .sort((a, b) => b.tgl.localeCompare(a.tgl) || b.jumlah - a.jumlah);
}
const _inTotalKas = (list, jenis) => list.reduce((s, r) => s + (r.jenis === jenis ? r.jumlah : 0), 0);

/** Rentang pembanding dengan panjang yang sama; null untuk periode kustom. */
function _inRentangSebelumnya(period, hariIni) {
  if (period === 'today') return [_inGeser(hariIni, -1), _inGeser(hariIni, -1)];
  if (period === 'week') return [_inGeser(hariIni, -13), _inGeser(hariIni, -7)];
  if (period === 'month') {
    const akhir = _inAkhirBulan(hariIni, -1);
    const sama = akhir.slice(0, 8) + hariIni.slice(8);
    return [akhir.slice(0, 8) + '01', sama < akhir ? sama : akhir];
  }
  if (period === 'year') {
    const th = +hariIni.slice(0, 4) - 1;
    // 29 Feb → 28 Feb tahun lalu
    const md = hariIni.slice(5) === '02-29' ? '02-28' : hariIni.slice(5);
    return [th + '-01-01', th + '-' + md];
  }
  return null;
}

function _insight(period, dariStr, sampaiStr, lk, posisi, lots) {
  const hariIni = formatDate(new Date());
  const lalu30 = _inGeser(hariIni, -29);   // 30 hari terakhir termasuk hari ini
  const jual = getActivePenjualan().map(p => ({
    id: String(p.IDPenjualan), tgl: formatDate(p.Tanggal), nama: _rapikanNama(p.Pelanggan),
    kunci: _kunciNama(p.Pelanggan), total: Number(p.Total || 0), laba: _labaKotorPenjualan(p)
  }));
  const jualById = {};
  jual.forEach(p => { jualById[p.id] = p; });
  const barang = getAllData(SHEETS.BARANG);
  const barangMap = {};
  barang.forEach(b => { barangMap[b.KodeBarang] = b; });
  // Umur usaha dalam hari (maks. 30), agar rata-rata harian toko baru tidak terlalu kecil
  const awal = jual.reduce((m, p) => (!m || p.tgl < m ? p.tgl : m), '');
  const umur = awal ? Math.max(1, _inSelisih(awal, hariIni) + 1) : 1;
  const hari30 = Math.min(30, umur);

  // ---- Perbandingan dengan periode sebelumnya ----
  let sebelumnya = null;
  const r = _inRentangSebelumnya(period, hariIni);
  if (r) {
    const dalam = p => p.tgl >= r[0] && p.tgl <= r[1];
    const lalu = jual.filter(dalam);
    const kasLalu = _inKasLain(r[0], r[1]);
    sebelumnya = {
      totalPemasukanLain: _inTotalKas(kasLalu, 'Pemasukan'),
      totalPengeluaranLain: _inTotalKas(kasLalu, 'Pengeluaran'),
      dari: r[0], sampai: r[1],
      totalPenjualan: lalu.reduce((s, p) => s + p.total, 0),
      totalLaba: lalu.reduce((s, p) => s + p.laba, 0),
      labaBersih: _lkLabaRugi(lk, r[0], r[1]).labaBersih,
      totalPembelian: getActivePembelian().filter(p => _inRangeStr(p.Tanggal, r[0], r[1]))
        .reduce((s, p) => s + Number(p.Total || 0), 0)
    };
  }

  // ---- Hutang & piutang lama, dan piutang besar, per orang ----
  const hp = getAllData(SHEETS.HUTANG_PIUTANG).filter(h => h.Status === 'Belum Lunas');
  const lama = jenis => _inPerOrang(hp, jenis, hariIni, hari => hari > IN_TAGIHAN_HARI);
  const aturBatas = Number(getSettings().batasPiutang);
  const batasPiutang = aturBatas > 0 ? aturBatas : IN_PIUTANG_BESAR;
  const besar = {
    batas: batasPiutang,
    piutang: _inPerOrang(hp, 'Piutang', hariIni, () => true).filter(g => g.sisa > batasPiutang)
  };

  // ---- Pemasukan & pengeluaran lain yang besar, periode terpilih ----
  const aturKas = Number(getSettings().batasKasLain);
  const batasKas = aturKas > 0 ? aturKas : IN_KAS_BESAR;
  const kasBesar = _inKasLain(dariStr, sampaiStr).filter(r => r.jumlah > batasKas);
  const kasLain = { batas: batasKas, baris: kasBesar.slice(0, 50), jumlah: kasBesar.length };

  // ---- Penjualan per barang ----
  const jual30 = {}, jualTerakhir = {}, pelanggan = {};
  const detail = getAllData(SHEETS.PENJUALAN_DETAIL);
  detail.forEach(d => {
    const p = jualById[String(d.IDPenjualan)];
    if (!p) return;
    const kode = d.KodeBarang;
    if (!jualTerakhir[kode] || p.tgl > jualTerakhir[kode]) jualTerakhir[kode] = p.tgl;
    if (p.tgl < lalu30) return;
    const o = jual30[kode] || (jual30[kode] = { kode: kode, nama: String(d.NamaBarang), qty: 0, omzet: 0, laba: 0 });
    o.qty += Number(d.Qty || 0);
    o.omzet += Number(d.SubTotal || 0);
    o.laba += Number(d.Laba || 0);
  });
  const margin = Object.keys(jual30).map(k => jual30[k])
    .filter(o => o.omzet > 0 && o.laba < o.omzet * IN_MARGIN_MIN / 100)
    .map(o => ({ nama: o.nama, qty: o.qty, omzet: o.omzet, laba: o.laba, persen: o.laba / o.omzet * 100 }))
    .sort((a, b) => b.omzet - a.omzet);

  // ---- Stok, lot tertua, harga beli terakhir ----
  const stok = {}, nilai = {}, tertua = {}, hargaBeli = {}, tglHarga = {};
  lots.forEach(l => {
    const kode = l.KodeBarang, tgl = formatDate(l.Tanggal), sisa = Number(l.SisaQty || 0);
    if (!tglHarga[kode] || tgl >= tglHarga[kode]) { tglHarga[kode] = tgl; hargaBeli[kode] = Number(l.HargaBeli || 0); }
    if (sisa <= 0) return;
    stok[kode] = (stok[kode] || 0) + sisa;
    nilai[kode] = (nilai[kode] || 0) + sisa * Number(l.HargaBeli || 0);
    if (!tertua[kode] || tgl < tertua[kode]) tertua[kode] = tgl;
  });
  const aktif = barang.filter(b => b.Status === 'Aktif');
  const macet = aktif
    .filter(b => stok[b.KodeBarang] > 0 && tertua[b.KodeBarang] < lalu30 &&
      !(jualTerakhir[b.KodeBarang] >= lalu30))
    .map(b => ({
      nama: String(b.NamaBarang), sat: String(b.Satuan || ''), stok: stok[b.KodeBarang], nilai: nilai[b.KodeBarang],
      hari: jualTerakhir[b.KodeBarang] ? _inSelisih(jualTerakhir[b.KodeBarang], hariIni) : null
    }))
    .sort((a, b) => b.nilai - a.nilai);

  // ---- Daftar belanja: kecepatan jual 30 hari, tanpa faktor musim ----
  const belanja = [];
  const dipesan = _dipesan(_semuaOrder());  // kekurangan pre order harus dibeli walau belum ada riwayat jual
  aktif.forEach(b => {
    const kode = b.KodeBarang;
    const harian = jual30[kode] ? jual30[kode].qty / hari30 : 0;
    const ada = stok[kode] || 0, min = Number(b.StokMinimum || 0);
    const po = Math.max(0, (dipesan[String(kode).trim()] || 0) - ada);
    if (!po && (!(harian > 0) || !(ada <= harian * 14 || ada <= min))) return;
    const saran = Math.ceil(Math.max(harian * 37 - ada, min - ada, 0) + po);
    if (saran <= 0) return;
    belanja.push({
      nama: String(b.NamaBarang), sat: String(b.Satuan || ''), stok: ada, saran: saran,
      po: po, sisaHari: po ? 0 : ada / harian, biaya: saran * (hargaBeli[kode] || 0)
    });
  });
  belanja.sort((a, b) => a.sisaHari - b.sisaHari || b.biaya - a.biaya);

  // ---- Pelanggan: terbaik (periode terpilih) & menghilang ----
  const batas180 = _inGeser(hariIni, -179);
  const terbaik = {};
  jual.forEach(p => {
    if (!p.kunci) return;
    const g = pelanggan[p.kunci] || (pelanggan[p.kunci] = { nama: p.nama, kali: 0, terakhir: '' });
    if (p.tgl >= batas180) g.kali++;
    if (p.tgl >= g.terakhir) { g.terakhir = p.tgl; g.nama = p.nama; }
    if (p.tgl < dariStr || p.tgl > sampaiStr) return;
    const t = terbaik[p.kunci] || (terbaik[p.kunci] = { kunci: p.kunci, kali: 0, omzet: 0, laba: 0 });
    t.kali++; t.omzet += p.total; t.laba += p.laba;
  });
  const topPelanggan = Object.keys(terbaik).map(k => terbaik[k])
    .sort((a, b) => b.omzet - a.omzet).slice(0, 5)
    .map(t => ({ nama: pelanggan[t.kunci].nama, kali: t.kali, omzet: t.omzet, laba: t.laba }));
  const hilang = Object.keys(pelanggan).map(k => pelanggan[k])
    .filter(g => g.kali >= IN_HILANG_MIN_NOTA && _inSelisih(g.terakhir, hariIni) > 30)
    .map(g => ({ nama: g.nama, kali: g.kali, terakhir: g.terakhir, hari: _inSelisih(g.terakhir, hariIni) }))
    .sort((a, b) => b.kali - a.kali);

  // ---- Per hari, per bulan, rekor ----
  const perHari = {}, perBulan = {};
  jual.forEach(p => {
    perHari[p.tgl] = (perHari[p.tgl] || 0) + p.total;
    const b = p.tgl.slice(0, 7);
    const o = perBulan[b] || (perBulan[b] = { omzet: 0, laba: 0 });
    o.omzet += p.total; o.laba += p.laba;
  });
  const terbesar = (map, ambil) => Object.keys(map).reduce((best, k) =>
    (!best || ambil(map[k]) > best.nilai ? { kunci: k, nilai: ambil(map[k]) } : best), null);
  const bulanan = [];
  for (let i = 5; i >= 0; i--) {
    const bln = _inAkhirBulan(hariIni, -i).slice(0, 7);
    if (awal && bln < awal.slice(0, 7)) continue;
    const o = perBulan[bln] || { omzet: 0, laba: 0 };
    bulanan.push({ bulan: bln, omzet: o.omzet, laba: o.laba, margin: o.omzet > 0 ? o.laba / o.omzet * 100 : 0 });
  }

  // ---- Target & proyeksi bulan ini: berjalan + rata-rata harian 28 hari penuh terakhir × sisa hari ----
  const bulanIni = hariIni.slice(0, 7);
  const berjalan = perBulan[bulanIni] ? perBulan[bulanIni].omzet : 0;
  const hariPenuh = Math.min(28, umur - 1);
  let jumlah = 0;
  for (let i = 1; i <= hariPenuh; i++) jumlah += perHari[_inGeser(hariIni, -i)] || 0;
  const rata = hariPenuh > 0 ? jumlah / hariPenuh : berjalan;
  const sisaHari = _inSelisih(hariIni, _inAkhirBulan(hariIni, 0));
  const target = {
    bulan: bulanIni, target: Number(getSettings().targetOmzet) || 0, berjalan: berjalan,
    proyeksi: Math.round(berjalan + rata * sisaHari), sisaHari: sisaHari
  };

  // ---- Perkiraan kas 14 hari (kasar) ----
  const totalHutang = hp.filter(h => h.Jenis === 'Hutang').reduce((s, h) => s + Number(h.Sisa || 0), 0);
  const harianKas = _lkArusKas(lk, lalu30, hariIni).kasOperasi / hari30;
  const kas = {
    sekarang: posisi.kas, harian: Math.round(harianKas), hutang: totalHutang,
    perkiraan: Math.round(posisi.kas + 14 * harianKas - totalHutang)
  };

  // ---- Deret 14 hari (grafik mini & tren) ----
  const beli = getActivePembelian().map(p => ({ tgl: formatDate(p.Tanggal), total: Number(p.Total || 0) }));
  const harian = [];
  for (let i = 13; i >= 0; i--) {
    const t = _inGeser(hariIni, -i);
    harian.push({
      tgl: t,
      penjualan: perHari[t] || 0,
      laba: jual.reduce((s, p) => s + (p.tgl === t ? p.laba : 0), 0),
      bersih: _lkLabaRugi(lk, t, t).labaBersih,
      pembelian: beli.reduce((s, p) => s + (p.tgl === t ? p.total : 0), 0)
    });
  }

  // ---- Omzet periode terpilih per kategori: 4 terbesar + Lainnya ----
  const perKategori = {};
  detail.forEach(d => {
    const p = jualById[String(d.IDPenjualan)];
    if (!p || p.tgl < dariStr || p.tgl > sampaiStr) return;
    const b = barangMap[d.KodeBarang];
    const nama = String((b && b.Kategori) || '').trim() || 'Tanpa kategori';
    perKategori[nama] = (perKategori[nama] || 0) + Number(d.SubTotal || 0);
  });
  const urut = Object.keys(perKategori).map(nama => ({ nama: nama, omzet: perKategori[nama] }))
    .filter(k => k.omzet > 0).sort((a, b) => b.omzet - a.omzet);
  const kategori = urut.slice(0, 4);
  const sisaKategori = urut.slice(4).reduce((s, k) => s + k.omzet, 0);
  if (sisaKategori > 0) kategori.push({ nama: 'Lainnya', omzet: sisaKategori, lain: true });

  return {
    harian: harian,
    kategori: kategori,
    sebelumnya: sebelumnya,
    lama: { piutang: lama('Piutang'), hutang: lama('Hutang') },
    besar: besar,
    kasLain: kasLain,
    margin: margin.slice(0, 15), jumlahMargin: margin.length,
    macet: macet.slice(0, 15), jumlahMacet: macet.length, nilaiMacet: macet.reduce((s, m) => s + m.nilai, 0),
    hilang: hilang.slice(0, 15), jumlahHilang: hilang.length,
    topPelanggan: topPelanggan,
    bulanan: bulanan,
    rekor: {
      hari: terbesar(perHari, v => v),
      bulan: terbesar(perBulan, v => v.omzet)
    },
    target: target,
    belanja: belanja.slice(0, 25), jumlahBelanja: belanja.length, biayaBelanja: belanja.reduce((s, x) => s + x.biaya, 0),
    kas: kas,
    cekHariIni: getAllData(SHEETS.CEK_HARIAN).some(c => formatDate(c.Tanggal) === hariIni)
  };
}
