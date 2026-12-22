/**
 * ============================================================
 * FAZA MART - Kontak (pelanggan & pemasok)
 * ============================================================
 * Transaksi tetap menyimpan NAMA (Penjualan.Pelanggan, Pembelian.Supplier,
 * HutangPiutang.Pihak). Kontak dicocokkan dengan nama tanpa membedakan huruf
 * besar/kecil dan spasi ganda. Ganti nama / gabung ikut mengubah nama di
 * ketiga sheet tersebut, sehingga riwayat tetap tersambung.
 * ============================================================
 */

const KONTAK_HEADERS = [
  'IDKontak', 'Nama', 'Jenis', 'NoHP', 'Alamat', 'Catatan', 'Status', 'DibuatOleh', 'DibuatPada',
  'Foto', 'KodeMember', 'KodeLama'  // kartu member (Member.gs)
];
const KONTAK_JENIS = ['Pelanggan', 'Pemasok', 'Keduanya'];

/** Sheet Kontak; dibuat otomatis bila belum ada (tidak wajib menjalankan initialSetup lagi). */
function _sheetKontak() {
  let sheet = getSheet(SHEETS.KONTAK);
  if (!sheet) {
    sheet = getSpreadsheet().insertSheet(SHEETS.KONTAK);
    sheet.appendRow(KONTAK_HEADERS);
    sheet.getRange(1, 1, 1, KONTAK_HEADERS.length)
      .setFontWeight('bold').setBackground('#1f2937').setFontColor('#ffffff');
    sheet.setFrozenRows(1);
  } else {
    _pastikanKolom(sheet, KONTAK_HEADERS);
  }
  return sheet;
}

function _rapikanNama(nama) {
  return String(nama == null ? '' : nama).replace(/\s+/g, ' ').trim();
}

/** Kunci pencocokan nama. '' = bukan kontak (kosong, "Umum", "-"). */
function _kunciNama(nama) {
  const k = _rapikanNama(nama).toLowerCase();
  return (k === 'umum' || k === '-') ? '' : k;
}

/** Paksa tersimpan sebagai teks (angka 0 di depan No. HP tidak hilang, "=..." tidak jadi rumus). */
function _teksSel(v) {
  const s = String(v == null ? '' : v).trim();
  return s ? "'" + s : '';
}

function _denganLock(fn) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    return fn();
  } catch (err) {
    return { success: false, message: 'Error: ' + err.message };
  } finally {
    lock.releaseLock();
  }
}

/** Rekap transaksi aktif per nama: { kunci: { nama, jual, totalJual, beli, totalBeli, piutang, hutang, terakhir } } */
function _rekapKontak() {
  const map = {};
  const ambil = nama => {
    const k = _kunciNama(nama);
    if (!k) return null;
    return map[k] || (map[k] = {
      nama: _rapikanNama(nama), jual: 0, totalJual: 0, beli: 0, totalBeli: 0,
      piutang: 0, hutang: 0, terakhir: ''
    });
  };
  const catatTanggal = (r, tgl) => {
    const t = formatDate(tgl);
    if (t > r.terakhir) r.terakhir = t;
  };
  getActivePenjualan().forEach(p => {
    const r = ambil(p.Pelanggan);
    if (!r) return;
    r.jual++;
    r.totalJual += Number(p.Total || 0);
    catatTanggal(r, p.Tanggal);
  });
  getActivePembelian().forEach(p => {
    const r = ambil(p.Supplier);
    if (!r) return;
    r.beli++;
    r.totalBeli += Number(p.Total || 0);
    catatTanggal(r, p.Tanggal);
  });
  getAllData(SHEETS.HUTANG_PIUTANG).forEach(h => {
    if (String(h.Status) !== 'Belum Lunas') return;
    const r = ambil(h.Pihak);
    if (!r) return;
    r[h.Jenis === 'Piutang' ? 'piutang' : 'hutang'] += Number(h.Sisa || 0);
  });
  return map;
}

function _jenisDariRekap(r) {
  const pelanggan = r.jual > 0 || r.piutang > 0;
  const pemasok = r.beli > 0 || r.hutang > 0;
  return pelanggan && pemasok ? 'Keduanya' : (pemasok ? 'Pemasok' : 'Pelanggan');
}

function getKontak(token) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };

  return _readOnly(() => {
    const rekap = _rekapKontak();
    const poin = _poinSemua();
    const terdaftar = {};
    const kosong = { jual: 0, totalJual: 0, beli: 0, totalBeli: 0, piutang: 0, hutang: 0, terakhir: '' };
    const data = getAllData(SHEETS.KONTAK).map(c => {
      const k = _kunciNama(c.Nama);
      terdaftar[k] = true;
      return Object.assign({}, kosong, rekap[k], {
        IDKontak: String(c.IDKontak), nama: String(c.Nama), Jenis: String(c.Jenis),
        NoHP: String(c.NoHP || ''), Alamat: String(c.Alamat || ''), Catatan: String(c.Catatan || ''),
        Status: String(c.Status || 'Aktif'), FotoUrl: gambarUrl_(c.Foto, 400),
        KodeMember: String(c.KodeMember || ''), KodeLama: String(c.KodeLama || ''),
        Sejak: c.DibuatPada ? formatDate(c.DibuatPada) : '', poin: _hitungSaldo(poin[k]).saldo
      });
    }).sort((a, b) => a.nama.localeCompare(b.nama));
    // Nama di transaksi yang belum ada di daftar Kontak
    const belumTerdaftar = Object.keys(rekap).filter(k => !terdaftar[k])
      .map(k => Object.assign({ Jenis: _jenisDariRekap(rekap[k]) }, rekap[k]))
      .sort((a, b) => a.nama.localeCompare(b.nama));
    return { success: true, data: data, belumTerdaftar: belumTerdaftar };
  });
}

function getRiwayatKontak(token, nama) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  const kunci = _kunciNama(nama);
  if (!kunci) return { success: false, message: 'Nama tidak valid' };

  return _readOnly(() => {
    const data = [];
    const tambah = (list, jenis, kolomNama, kolomId) => list.forEach(p => {
      if (_kunciNama(p[kolomNama]) !== kunci) return;
      data.push({
        jenis: jenis, id: String(p[kolomId]), tanggal: formatDate(p.Tanggal),
        total: Number(p.Total || 0), sisa: Number(p.SisaTagihan || 0)
      });
    });
    tambah(getActivePenjualan(), 'Penjualan', 'Pelanggan', 'IDPenjualan');
    tambah(getActivePembelian(), 'Pembelian', 'Supplier', 'IDPembelian');
    data.sort((a, b) => b.tanggal.localeCompare(a.tanggal));
    return { success: true, data: data.slice(0, 200), jumlah: data.length };
  });
}

/** Validasi isian kontak. Return pesan error atau ''. */
function _validasiKontak(data, semua, idSendiri) {
  const nama = _rapikanNama(data && data.nama);
  if (!nama) return 'Nama wajib diisi';
  const kunci = _kunciNama(nama);
  if (!kunci) return 'Nama "' + nama + '" tidak bisa dipakai sebagai kontak';
  if (KONTAK_JENIS.indexOf(data.jenis) === -1) return 'Jenis kontak tidak valid';
  const dobel = semua.find(c => String(c.IDKontak) !== String(idSendiri) && _kunciNama(c.Nama) === kunci);
  if (dobel) return 'Nama sudah ada di Kontak: ' + dobel.Nama + ' (' + dobel.IDKontak + ')';
  return '';
}

/** ID berikutnya: PLG-001 (pelanggan/keduanya), PMS-001 (pemasok). terpakai = daftar ID yang ada. */
function _idKontakBaru(jenis, terpakai) {
  const prefix = jenis === 'Pemasok' ? 'PMS' : 'PLG';
  const maks = terpakai.reduce((m, id) => {
    const cocok = String(id).match(new RegExp('^' + prefix + '-(\\d+)$'));
    return cocok ? Math.max(m, Number(cocok[1])) : m;
  }, 0);
  return prefix + '-' + String(maks + 1).padStart(3, '0');
}

function _barisKontak(id, data, username) {
  return [
    id, _teksSel(_rapikanNama(data.nama)), data.jenis, _teksSel(data.noHp), _teksSel(data.alamat),
    _teksSel(data.catatan), 'Aktif', username, new Date(), '', _kodeMemberBaru(), ''
  ];
}

function addKontak(token, data) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };

  return _denganLock(() => {
    const sheet = _sheetKontak();
    const semua = getAllData(SHEETS.KONTAK);
    const salah = _validasiKontak(data, semua, '');
    if (salah) return { success: false, message: salah };
    const id = _idKontakBaru(data.jenis, semua.map(c => c.IDKontak));
    _appendRows(sheet, [_barisKontak(id, data, auth.user.username)]);
    logActivity(auth.user.username, 'ADD_KONTAK', id + ' - ' + _rapikanNama(data.nama));
    return { success: true, message: 'Kontak berhasil ditambahkan', idKontak: id };
  });
}

/** Ganti nama di semua transaksi (termasuk yang sudah dihapus, agar restore tetap tersambung). */
function _gantiNamaTransaksi(namaLama, namaBaru) {
  const kunci = _kunciNama(namaLama);
  if (!kunci) return;
  [[SHEETS.PENJUALAN, 'Pelanggan'], [SHEETS.PEMBELIAN, 'Supplier'], [SHEETS.HUTANG_PIUTANG, 'Pihak'],
    [SHEETS.POIN_LOG, 'Nama']]
    .forEach(pasangan => {
      const sheet = getSheet(pasangan[0]);
      if (!sheet) return;  // PoinLog baru ada setelah penukaran / koreksi pertama
      const values = sheet.getDataRange().getValues();
      const col = values[0].indexOf(pasangan[1]);
      if (col === -1) return;
      const sel = [];
      for (let i = 1; i < values.length; i++) {
        if (_kunciNama(values[i][col]) === kunci && String(values[i][col]) !== namaBaru) {
          sel.push(sheet.getRange(i + 1, col + 1).getA1Notation());
        }
      }
      if (sel.length) sheet.getRangeList(sel).setValue(_teksSel(namaBaru));
    });
}

function updateKontak(token, idKontak, data) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };

  return _denganLock(() => {
    const sheet = _sheetKontak();
    const values = sheet.getDataRange().getValues();
    const headers = values[0];
    const semua = rowsToObjects(values.slice(1), headers);
    const i = semua.findIndex(c => String(c.IDKontak) === String(idKontak));
    if (i === -1) return { success: false, message: 'Kontak tidak ditemukan' };
    const salah = _validasiKontak(data, semua, idKontak);
    if (salah) return { success: false, message: salah };

    const namaLama = String(semua[i].Nama);
    const namaBaru = _rapikanNama(data.nama);
    if (namaBaru !== namaLama) _gantiNamaTransaksi(namaLama, namaBaru);
    const rowVals = values[i + 1].map((v, c) =>
      ['Nama', 'NoHP', 'Alamat', 'Catatan'].indexOf(headers[c]) !== -1 ? _teksSel(v) : v);
    _tulisKolomBaris(sheet, i + 2, headers, rowVals, {
      Nama: _teksSel(namaBaru), Jenis: data.jenis, NoHP: _teksSel(data.noHp),
      Alamat: _teksSel(data.alamat), Catatan: _teksSel(data.catatan),
      Status: data.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif'
    });
    logActivity(auth.user.username, 'UPDATE_KONTAK', idKontak + ' - ' + namaLama + ' → ' + namaBaru);
    return { success: true, message: 'Kontak berhasil diupdate' };
  });
}

function deleteKontak(token, idKontak) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };

  return _denganLock(() => {
    const sheet = _sheetKontak();
    const semua = getAllData(SHEETS.KONTAK);
    const i = semua.findIndex(c => String(c.IDKontak) === String(idKontak));
    if (i === -1) return { success: false, message: 'Kontak tidak ditemukan' };
    if (_rekapKontak()[_kunciNama(semua[i].Nama)] || _poinSemua()[_kunciNama(semua[i].Nama)]) {
      return { success: false, message: 'Kontak ini punya riwayat transaksi. Ubah statusnya jadi Nonaktif, atau gabungkan ke kontak lain.' };
    }
    if (_semuaOrder().some(o => o.idKontak === String(idKontak) && ['Baru', 'Diterima', 'Siap'].indexOf(o.status) !== -1)) {
      return { success: false, message: 'Kontak ini masih punya pesanan yang berjalan di menu Orders.' };
    }
    if (semua[i].Foto) trashGambarFile_(semua[i].Foto);
    sheet.deleteRow(i + 2);
    logActivity(auth.user.username, 'DELETE_KONTAK', idKontak + ' - ' + semua[i].Nama);
    return { success: true, message: 'Kontak berhasil dihapus' };
  });
}

/**
 * Gabungkan nama (terdaftar atau belum) ke kontak tujuan: transaksinya dipindah ke nama tujuan,
 * isian kosong tujuan dilengkapi dari sumber, lalu kontak sumber dihapus.
 * pilih = { noHp, alamat } berisi 'sumber' bila isian sumber yang dipakai; catatan keduanya disambung.
 */
function gabungKontak(token, namaSumber, idTujuan, pilih) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };

  return _denganLock(() => {
    const sheet = _sheetKontak();
    const values = sheet.getDataRange().getValues();
    const headers = values[0];
    const semua = rowsToObjects(values.slice(1), headers);
    const t = semua.findIndex(c => String(c.IDKontak) === String(idTujuan));
    if (t === -1) return { success: false, message: 'Kontak tujuan tidak ditemukan' };
    const kunci = _kunciNama(namaSumber);
    if (!kunci || kunci === _kunciNama(semua[t].Nama)) {
      return { success: false, message: 'Pilih dua nama yang berbeda' };
    }
    const s = semua.findIndex(c => _kunciNama(c.Nama) === kunci);
    const rekap = _rekapKontak()[kunci];
    if (s === -1 && !rekap) return { success: false, message: 'Nama sumber tidak ditemukan' };

    const tujuan = semua[t];
    const sumber = s === -1 ? null : semua[s];
    const jenisSumber = sumber ? String(sumber.Jenis) : _jenisDariRekap(rekap);
    const isi = (c, col) => String((c && c[col]) || '').trim();
    const ambil = (col, dari) => _teksSel(dari === 'sumber'
      ? isi(sumber, col) || isi(tujuan, col) : isi(tujuan, col) || isi(sumber, col));
    const catatan = [isi(tujuan, 'Catatan'), isi(sumber, 'Catatan')]
      .filter((v, i, a) => v && a.indexOf(v) === i).join('; ');

    _gantiNamaTransaksi(namaSumber, String(tujuan.Nama));
    if (sumber) _pindahKontakOrder(sumber.IDKontak, String(tujuan.IDKontak));
    const rowVals = values[t + 1].map((v, c) => headers[c] === 'Nama' ? _teksSel(v) : v);
    _tulisKolomBaris(sheet, t + 2, headers, rowVals, {
      Jenis: String(tujuan.Jenis) === jenisSumber ? jenisSumber : 'Keduanya',
      NoHP: ambil('NoHP', pilih && pilih.noHp), Alamat: ambil('Alamat', pilih && pilih.alamat),
      Catatan: _teksSel(catatan), Foto: _teksSel(isi(tujuan, 'Foto') || isi(sumber, 'Foto')),
      // Kartu sumber yang sudah tercetak tetap terbuka, menampilkan kontak tujuan
      KodeLama: [isi(tujuan, 'KodeLama'), isi(sumber, 'KodeMember'), isi(sumber, 'KodeLama')].filter(Boolean).join(',')
    });
    if (isi(tujuan, 'Foto') && isi(sumber, 'Foto')) trashGambarFile_(sumber.Foto);
    if (sumber) sheet.deleteRow(s + 2);
    logActivity(auth.user.username, 'GABUNG_KONTAK', _rapikanNama(namaSumber) + ' → ' + tujuan.Nama);
    return { success: true, message: 'Digabung ke ' + tujuan.Nama };
  });
}

/** Daftarkan semua nama di transaksi yang belum ada di Kontak. */
function imporKontak(token) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };

  return _denganLock(() => {
    const sheet = _sheetKontak();
    const semua = getAllData(SHEETS.KONTAK);
    const terdaftar = {};
    semua.forEach(c => { terdaftar[_kunciNama(c.Nama)] = true; });
    const ids = semua.map(c => c.IDKontak);
    const rekap = _rekapKontak();
    const rows = Object.keys(rekap).filter(k => !terdaftar[k]).sort().map(k => {
      const jenis = _jenisDariRekap(rekap[k]);
      const id = _idKontakBaru(jenis, ids);
      ids.push(id);
      return _barisKontak(id, { nama: rekap[k].nama, jenis: jenis }, auth.user.username);
    });
    if (!rows.length) return { success: true, message: 'Tidak ada nama baru untuk diimpor' };
    _appendRows(sheet, rows);
    logActivity(auth.user.username, 'IMPOR_KONTAK', rows.length + ' kontak');
    return { success: true, message: rows.length + ' kontak diimpor' };
  });
}

/**
 * Rekap nota BELUM LUNAS satu pihak (untuk pengingat yang dikirim ke orangnya).
 * jenis = 'Piutang' | 'Hutang'. Sengaja tanpa HPP/laba.
 */
function getRekapKontak(token, jenis, nama) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  const kunci = _kunciNama(nama);
  if (!kunci || (jenis !== 'Piutang' && jenis !== 'Hutang')) return { success: false, message: 'Permintaan tidak valid' };

  return _readOnly(() => {
    const piutang = jenis === 'Piutang';
    const hp = getAllData(SHEETS.HUTANG_PIUTANG).filter(h =>
      h.Jenis === jenis && String(h.Status) === 'Belum Lunas' && _kunciNama(h.Pihak) === kunci);
    if (!hp.length) return { success: false, message: 'Tidak ada ' + jenis.toLowerCase() + ' yang belum lunas untuk ' + nama };

    const kolomId = piutang ? 'IDPenjualan' : 'IDPembelian';
    const perNota = (sheetName, kolom) => {
      const map = {};
      getAllData(sheetName).forEach(r => { (map[String(r[kolom])] = map[String(r[kolom])] || []).push(r); });
      return map;
    };
    const header = perNota(piutang ? SHEETS.PENJUALAN : SHEETS.PEMBELIAN, kolomId);
    const detail = perNota(piutang ? SHEETS.PENJUALAN_DETAIL : SHEETS.PEMBELIAN_DETAIL, kolomId);
    const angsuran = perNota(SHEETS.ANGSURAN, 'IDHutangPiutang');

    const nota = hp.map(h => {
      const ref = String(h.IDReferensi || '');
      const head = (header[ref] || [])[0] || {};
      const cicilan = (angsuran[String(h.IDHutangPiutang)] || [])
        .map(a => ({ tanggal: formatDate(a.Tanggal), jumlah: Number(a.Jumlah || 0) }))
        .sort((a, b) => a.tanggal.localeCompare(b.tanggal));
      const dicicil = cicilan.reduce((s, c) => s + c.jumlah, 0);
      return {
        id: ref || String(h.IDHutangPiutang),
        tanggal: formatDate(h.Tanggal),
        items: (detail[ref] || []).sort((a, b) => Number(a.NoUrut) - Number(b.NoUrut)).map(d => ({
          nama: String(d.NamaBarang), qty: Number(d.Qty || 0),
          harga: Number(piutang ? d.HargaJual : d.HargaBeli) || 0, subTotal: Number(d.SubTotal || 0)
        })),
        diskon: Number(head.Diskon || 0),
        biayaLain: Number(head.BiayaLain || 0),
        total: Number(h.Total || 0),
        uangMuka: Math.max(0, Number(h.Terbayar || 0) - dicicil),
        cicilan: cicilan,
        sisa: Number(h.Sisa || 0)
      };
    }).sort((a, b) => a.tanggal.localeCompare(b.tanggal));

    const kontak = getAllData(SHEETS.KONTAK).find(c => _kunciNama(c.Nama) === kunci);
    return {
      success: true,
      jenis: jenis,
      nama: kontak ? String(kontak.Nama) : _rapikanNama(hp[0].Pihak),
      noHp: kontak ? String(kontak.NoHP || '') : '',
      nota: nota,
      totalSisa: nota.reduce((s, n) => s + n.sisa, 0)
    };
  });
}
