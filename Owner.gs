/**
 * FAZA MART - Identitas user & kartu identitas owner
 *
 * - Role akun: 'Admin' dan 'Owner' (dulu 'User'; lihat _namaRole di Code.gs).
 * - Kartu hanya untuk akun Owner. QR berisi owner.html#<KodeOwner>; getOwner (publik) menjawab
 *   sah HANYA bila akunnya Owner, Aktif, dan kodenya masih yang terbaru.
 * - No. HP dan email hanya dikirim ke halaman publik bila dicentang Admin (kolom TampilPublik).
 */

const USER_KOLOM_OWNER = ['NoHP', 'Sejak', 'NomorOwner', 'KodeOwner', 'TampilPublik'];

/** Role lama 'User' = 'Owner'. */
function _namaRole(v) { return v === 'Admin' ? 'Admin' : 'Owner'; }

/** Ganti isi sheet yang masih 'User' menjadi 'Owner'. Dipanggil saat login dan initialSetup(). */
function _migrasiRoleOwner() {
  return _denganLock(() => {
    const sheet = getSheet(SHEETS.USERS), values = sheet.getDataRange().getValues();
    const kol = values[0].indexOf('Role');
    values.forEach((b, i) => { if (i && b[kol] === 'User') sheet.getRange(i + 1, kol + 1).setValue('Owner'); });
    return { success: true };
  });
}

function _tampilPublik(v) {
  const isi = String(v || '').split(',');
  return ['hp', 'email'].filter(k => isi.indexOf(k) !== -1);
}

function _sejakUser(u) { return String(u.Sejak ? formatDate(u.Sejak) : u.DibuatPada ? formatDate(u.DibuatPada) : ''); }

/** Kolom identitas dari form (dipakai addUser & updateUser). Return { kolom } atau { error }. */
function _identitasUser(data) {
  const nama = String(data.namaLengkap || '').replace(/\s+/g, ' ').trim();
  const email = String(data.email || '').trim(), hp = String(data.noHp || '').trim(), sejak = String(data.sejak || '').trim();
  if (!nama) return { error: 'Nama lengkap wajib diisi' };
  if (nama.length > 60) return { error: 'Nama lengkap maksimal 60 huruf' };
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'Format email tidak benar' };
  if (hp && !/^\+?[\d\s().-]{8,20}$/.test(hp)) return { error: 'Format No. HP tidak benar' };
  if (sejak && !/^\d{4}-\d{2}-\d{2}$/.test(sejak)) return { error: 'Tanggal "Owner sejak" tidak benar' };
  return { kolom: {
    NamaLengkap: _teksSel(nama), Email: _teksSel(email), NoHP: _teksSel(hp), Sejak: _teksSel(sejak),
    TampilPublik: _tampilPublik((data.tampil || []).join(',')).join(',')
  } };
}

/** Ubah kolom satu user (di dalam lock). ubah(user) → { NamaKolom: nilai } atau { error }. */
function _ubahUser(username, ubah) {
  const sheet = getSheet(SHEETS.USERS);
  _pastikanKolom(sheet, USER_KOLOM_OWNER.concat('Foto'));
  const values = sheet.getDataRange().getValues();
  const semua = rowsToObjects(values.slice(1), values[0]);
  const i = semua.findIndex(u => String(u.Username).toLowerCase() === String(username).toLowerCase());
  if (i === -1) return { error: 'User tidak ditemukan' };
  const perubahan = ubah(semua[i], semua);
  if (perubahan.error) return perubahan;
  Object.keys(perubahan).forEach(k => sheet.getRange(i + 2, values[0].indexOf(k) + 1).setValue(perubahan[k]));
  return { user: semua[i] };
}

/** Admin mengubah identitas akun mana pun. data = { namaLengkap, email, noHp, sejak, role, tampil: ['hp','email'] } */
function updateUser(token, username, data) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  data = data || {};
  if (['Admin', 'Owner'].indexOf(data.role) === -1) return { success: false, message: 'Role tidak valid' };
  const isi = _identitasUser(data);
  if (isi.error) return { success: false, message: isi.error };
  return _denganLock(() => {
    let ganti = false;
    const r = _ubahUser(username, u => {
      ganti = _namaRole(u.Role) !== data.role;
      // Admin tidak bisa menurunkan dirinya sendiri, jadi selalu tersisa minimal satu Admin
      if (ganti && String(u.Username).toLowerCase() === String(auth.user.username).toLowerCase()) return { error: 'Role akun sendiri tidak bisa diubah' };
      return Object.assign({ Role: data.role }, isi.kolom);
    });
    if (r.error) return { success: false, message: r.error };
    if (ganti) _bersihkanToken(username);  // role tersimpan di sesi: wajib login ulang
    logActivity(auth.user.username, 'UPDATE_USER', r.user.Username + (ganti ? ' -> ' + data.role : ''));
    return { success: true, message: 'Identitas tersimpan' + (ganti ? '. Akun ini harus login ulang.' : '') };
  });
}

/** Simpan (atau hapus bila base64Data kosong) foto satu akun. Dipakai pemilik akun dan Admin. */
function _simpanFotoUser(pelaku, username, base64Data, mimeType) {
  if (base64Data) {
    const invalid = validateImageUpload_(base64Data, mimeType);
    if (invalid) return { success: false, message: invalid };
  }
  return _denganLock(() => {
    let id = '';
    const r = _ubahUser(username, u => {
      if (base64Data) id = _simpanGambar(USER_FOLDER_NAME, String(u.Username), base64Data, mimeType);
      return { Foto: id };
    });
    if (r.error) return { success: false, message: r.error };
    if (r.user.Foto) trashGambarFile_(r.user.Foto);
    logActivity(pelaku, id ? 'UPLOAD_FOTO_PROFIL' : 'HAPUS_FOTO_PROFIL', String(r.user.Username));
    return { success: true, message: id ? 'Foto profil tersimpan' : 'Foto profil dihapus', fotoUrl: gambarUrl_(id) };
  });
}

function uploadFotoUser(token, username, base64Data, mimeType) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  if (!base64Data) return { success: false, message: 'Foto kosong' };
  return _simpanFotoUser(auth.user.username, username, base64Data, mimeType);
}

function hapusFotoUser(token, username) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  return _simpanFotoUser(auth.user.username, username, '');
}

/**
 * Data kartu owner; nomor dan kode QR dibuat bila belum ada.
 * usernames = daftar akun (Admin saja). Kosong = kartu akun yang sedang login.
 * Foto dikirim sebagai data URL karena kartu digambar di canvas, yang menolak gambar dari situs lain.
 */
function buatKartuOwner(token, usernames) {
  const auth = checkAuth(token);
  if (!auth.ok) return { success: false, message: auth.error };
  const sendiri = String(auth.user.username).toLowerCase();
  const daftar = (Array.isArray(usernames) && usernames.length ? usernames : [sendiri]).map(u => String(u).toLowerCase());
  if (auth.user.role !== 'Admin' && daftar.some(u => u !== sendiri)) return { success: false, message: 'Akses ditolak. Hanya Admin.' };
  const kartu = [];
  const r = _denganLock(() => {
    for (let i = 0; i < daftar.length; i++) {
      let kode = '', nomor = '';
      const x = _ubahUser(daftar[i], (u, semua) => {
        if (_namaRole(u.Role) !== 'Owner' || u.Status !== 'Aktif') return { error: 'Kartu hanya untuk owner yang akunnya aktif' };
        const ubah = {};
        kode = String(u.KodeOwner || ''); nomor = String(u.NomorOwner || '');
        if (!kode) ubah.KodeOwner = kode = _kodeMemberBaru();
        if (!nomor) {
          const akhir = semua.reduce((m, s) => Math.max(m, Number(String(s.NomorOwner || '').replace(/\D/g, '')) || 0), 0);
          ubah.NomorOwner = nomor = 'OWN-' + ('00' + (akhir + 1)).slice(-3);
        }
        return ubah;
      });
      if (x.error) return { success: false, message: x.error };
      kartu.push({ username: String(x.user.Username), nama: String(x.user.NamaLengkap || x.user.Username), nomor: nomor, kode: kode,
        sejak: _sejakUser(x.user), noHp: String(x.user.NoHP || ''), idFoto: x.user.Foto });
    }
    return { success: true };
  });
  if (!r.success) return r;
  kartu.forEach(k => { k.foto = _fotoDataUrl(k.idFoto); delete k.idFoto; });
  return { success: true, kartu: kartu };
}

function _fotoDataUrl(id) {
  if (!id) return '';
  try {
    const blob = DriveApp.getFileById(String(id)).getBlob();
    return 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes());
  } catch (e) { console.error('Foto user:', e); return ''; }
}

/** Ganti QR (kartu hilang): kartu lama langsung tidak berlaku. */
function resetKodeOwner(token, username) {
  const auth = checkAuth(token, 'Admin');
  if (!auth.ok) return { success: false, message: auth.error };
  return _denganLock(() => {
    const r = _ubahUser(username, u => _namaRole(u.Role) === 'Owner' ? { KodeOwner: _kodeMemberBaru() } : { error: 'Kartu hanya untuk owner' });
    if (r.error) return { success: false, message: r.error };
    logActivity(auth.user.username, 'GANTI_QR_OWNER', String(r.user.Username));
    return { success: true, message: 'QR baru dibuat. Kartu lama tidak berlaku lagi.' };
  });
}

/** PUBLIK (tanpa login): verifikasi kartu owner. Jangan menambah username, alamat, atau data keuangan. */
function getOwner(kode) {
  const tolak = { success: false, message: 'Kartu ini tidak dikenali atau sudah tidak berlaku.' };
  kode = String(kode || '');
  if (!/^[a-r]{16}$/.test(kode)) return tolak;
  return _readOnly(() => {
    const u = getAllData(SHEETS.USERS).find(x => String(x.KodeOwner || '') === kode);
    if (!u || _namaRole(u.Role) !== 'Owner' || u.Status !== 'Aktif') return tolak;
    const s = getSettings(), tampil = _tampilPublik(u.TampilPublik);
    const owner = { nama: String(u.NamaLengkap || ''), nomor: String(u.NomorOwner || ''), sejak: _sejakUser(u), fotoUrl: gambarUrl_(u.Foto, 600) };
    if (tampil.indexOf('hp') !== -1 && u.NoHP) owner.noHp = String(u.NoHP);
    if (tampil.indexOf('email') !== -1 && u.Email) owner.email = String(u.Email);
    return {
      success: true, owner: owner, dicek: formatDateTime(new Date()),
      toko: { nama: String(s.namaToko || 'Faza Mart'), alamat: String(s.alamatToko || ''), telepon: String(s.teleponToko || '') }
    };
  });
}
