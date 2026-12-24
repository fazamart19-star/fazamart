/**
 * ============================================================
 * FAZA MART - Pintu masuk Web App (API + halaman lama)
 * ============================================================
 * doPost(e) : API JSON untuk frontend di GitHub Pages.
 *             Body (text/plain, isi JSON): { fn, args, token }
 *             Respons: { ok: true, data } | { ok: false, error: { code, message } }
 * doGet(e)  : ?health=1 → JSON cek kesehatan.
 *             Tanpa parameter → halaman aplikasi lengkap (link /exec lama, tetap jalan).
 *
 * Hanya fungsi di API_FNS yang bisa dipanggil lewat doPost. Fungsi baru yang
 * dipanggil UI WAJIB didaftarkan di sini, dengan role yang sama dengan checkAuth
 * di dalam fungsinya.
 * ============================================================
 */

/**
 * Whitelist fungsi yang dibuka lewat API.
 *  auth: 'public' → tanpa token (args dikirim apa adanya)
 *        'user'   → token wajib valid (role apa saja)
 *        'Admin'  → token wajib valid dan role Admin
 * Untuk 'user'/'Admin', token dari body disisipkan sebagai argumen pertama
 * (sama seperti pemanggilan google.script.run selama ini). Fungsinya sendiri
 * tetap memanggil checkAuth (pertahanan berlapis).
 *
 * Sengaja dibuat lazy (dalam fungsi), karena urutan pemuatan file .gs tidak
 * dijamin — referensi langsung di top-level bisa menemukan fungsi yang belum ada.
 */
function _apiFns() {
  return {
    // Auth & profil
    login:                 { fn: login, auth: 'public' },
    logout:                { fn: logout, auth: 'user' },
    changePassword:        { fn: changePassword, auth: 'user' },
    uploadFotoProfil:      { fn: uploadFotoProfil, auth: 'user' },
    hapusFotoProfil:       { fn: hapusFotoProfil, auth: 'user' },

    // User management
    getUsers:              { fn: getUsers, auth: 'Admin' },
    addUser:               { fn: addUser, auth: 'Admin' },
    deleteUser:            { fn: deleteUser, auth: 'Admin' },
    resetUserPassword:     { fn: resetUserPassword, auth: 'Admin' },
    toggleUserStatus:      { fn: toggleUserStatus, auth: 'Admin' },
    updateUser:            { fn: updateUser, auth: 'Admin' },
    uploadFotoUser:        { fn: uploadFotoUser, auth: 'Admin' },
    hapusFotoUser:         { fn: hapusFotoUser, auth: 'Admin' },

    // Kartu identitas owner (Owner.gs). getOwner = halaman verifikasi QR, tanpa login.
    getOwner:              { fn: getOwner, auth: 'public' },
    buatKartuOwner:        { fn: buatKartuOwner, auth: 'user' },
    resetKodeOwner:        { fn: resetKodeOwner, auth: 'Admin' },

    // Barang
    getBarang:             { fn: getBarang, auth: 'user' },
    addBarang:             { fn: addBarang, auth: 'Admin' },
    updateBarang:          { fn: updateBarang, auth: 'Admin' },
    deleteBarang:          { fn: deleteBarang, auth: 'Admin' },
    aturProduk:            { fn: aturProduk, auth: 'Admin' },
    uploadGambarBarang:    { fn: uploadGambarBarang, auth: 'Admin' },
    hapusGambarBarang:     { fn: hapusGambarBarang, auth: 'Admin' },

    // Kontak (pelanggan & pemasok)
    getKontak:             { fn: getKontak, auth: 'user' },
    getRiwayatKontak:      { fn: getRiwayatKontak, auth: 'user' },
    getRekapKontak:        { fn: getRekapKontak, auth: 'user' },
    addKontak:             { fn: addKontak, auth: 'user' },
    updateKontak:          { fn: updateKontak, auth: 'Admin' },
    deleteKontak:          { fn: deleteKontak, auth: 'Admin' },
    gabungKontak:          { fn: gabungKontak, auth: 'Admin' },
    imporKontak:           { fn: imporKontak, auth: 'Admin' },

    // Member, poin, hadiah (Member.gs). getMember = halaman QR, tanpa login.
    getMember:             { fn: getMember, auth: 'public' },
    getMemberDetail:       { fn: getMemberDetail, auth: 'user' },
    getFotoKontak:         { fn: getFotoKontak, auth: 'user' },
    getSaldoPoin:          { fn: getSaldoPoin, auth: 'user' },
    getPoinInfo:           { fn: getPoinInfo, auth: 'user' },
    getPenukaran:          { fn: getPenukaran, auth: 'user' },
    buatKartuMember:       { fn: buatKartuMember, auth: 'user' },
    resetKodeMember:       { fn: resetKodeMember, auth: 'Admin' },
    uploadFotoKontak:      { fn: uploadFotoKontak, auth: 'user' },
    hapusFotoKontak:       { fn: hapusFotoKontak, auth: 'Admin' },
    savePromo:             { fn: savePromo, auth: 'user' },
    deletePromo:           { fn: deletePromo, auth: 'user' },
    savePengaturanPoin:    { fn: savePengaturanPoin, auth: 'user' },
    saveHadiah:            { fn: saveHadiah, auth: 'user' },
    uploadGambarHadiah:    { fn: uploadGambarHadiah, auth: 'user' },
    deleteHadiah:          { fn: deleteHadiah, auth: 'user' },
    tukarHadiah:           { fn: tukarHadiah, auth: 'user' },
    batalTukar:            { fn: batalTukar, auth: 'Admin' },
    koreksiPoin:           { fn: koreksiPoin, auth: 'Admin' },

    // Toko online & pesanan (Orders.gs). Empat fungsi pertama = halaman toko, tanpa login.
    getToko:               { fn: getToko, auth: 'public' },
    buatPesanan:           { fn: buatPesanan, auth: 'public' },
    getPesanan:            { fn: getPesanan, auth: 'public' },
    jawabPesanan:          { fn: jawabPesanan, auth: 'public' },
    getOrders:             { fn: getOrders, auth: 'user' },
    getOrderBaru:          { fn: getOrderBaru, auth: 'user' },
    simpanOrder:           { fn: simpanOrder, auth: 'user' },
    ubahStatusOrder:       { fn: ubahStatusOrder, auth: 'user' },
    updateHargaBarang:     { fn: updateHargaBarang, auth: 'user' },

    // Pembelian
    addPembelian:          { fn: addPembelian, auth: 'user' },
    getPembelian:          { fn: getPembelian, auth: 'user' },
    getPembelianDetail:    { fn: getPembelianDetail, auth: 'user' },
    updatePembelian:       { fn: updatePembelian, auth: 'Admin' },
    deletePembelian:       { fn: deletePembelian, auth: 'Admin' },

    // Penjualan
    addPenjualan:          { fn: addPenjualan, auth: 'user' },
    getPenjualan:          { fn: getPenjualan, auth: 'user' },
    getPenjualanDetail:    { fn: getPenjualanDetail, auth: 'user' },
    getPenjualanLotDetail: { fn: getPenjualanLotDetail, auth: 'user' },
    updatePenjualan:       { fn: updatePenjualan, auth: 'Admin' },
    deletePenjualan:       { fn: deletePenjualan, auth: 'Admin' },
    restoreTransaksi:      { fn: restoreTransaksi, auth: 'Admin' },

    // Hutang / piutang
    getHutangPiutang:      { fn: getHutangPiutang, auth: 'user' },
    addAngsuran:           { fn: addAngsuran, auth: 'user' },
    getAngsuran:           { fn: getAngsuran, auth: 'user' },
    getPembayaran:         { fn: getPembayaran, auth: 'user' },
    addAngsuranGabungan:   { fn: addAngsuranGabungan, auth: 'user' },

    // Modal & kas lain
    addModal:              { fn: addModal, auth: 'Admin' },
    getModal:              { fn: getModal, auth: 'user' },
    addPemasukanLain:      { fn: addPemasukanLain, auth: 'user' },
    addPengeluaranLain:    { fn: addPengeluaranLain, auth: 'user' },
    getPemasukanLain:      { fn: getPemasukanLain, auth: 'user' },
    getPengeluaranLain:    { fn: getPengeluaranLain, auth: 'user' },
    updatePemasukanLain:   { fn: updatePemasukanLain, auth: 'Admin' },
    updatePengeluaranLain: { fn: updatePengeluaranLain, auth: 'Admin' },
    deletePemasukanLain:   { fn: deletePemasukanLain, auth: 'Admin' },
    deletePengeluaranLain: { fn: deletePengeluaranLain, auth: 'Admin' },

    // Aset tetap
    getAsetTetap:          { fn: getAsetTetap, auth: 'user' },
    addAsetTetap:          { fn: addAsetTetap, auth: 'Admin' },
    jualAsetTetap:         { fn: jualAsetTetap, auth: 'Admin' },
    batalJualAset:         { fn: batalJualAset, auth: 'Admin' },
    deleteAsetTetap:       { fn: deleteAsetTetap, auth: 'Admin' },
    pengeluaranKeAset:     { fn: pengeluaranKeAset, auth: 'Admin' },

    // Laporan, inventory, dashboard
    getLaporanKeuangan:    { fn: getLaporanKeuangan, auth: 'user' },
    getLaporanAging:       { fn: getLaporanAging, auth: 'user' },
    getInventory:          { fn: getInventory, auth: 'user' },
    getInventoryLots:      { fn: getInventoryLots, auth: 'user' },
    getBootstrap:          { fn: getBootstrap, auth: 'user' },
    getBatch:              { fn: getBatch, auth: 'user' },
    getDashboard:          { fn: getDashboard, auth: 'user' },
    getAnalisa:            { fn: getAnalisa, auth: 'Admin' },
    bagiLabaRealisasi:     { fn: bagiLabaRealisasi, auth: 'Admin' },

    // Pengaturan
    getSettingsForUser:    { fn: getSettingsForUser, auth: 'user' },
    updateSettings:        { fn: updateSettings, auth: 'Admin' },
    syncSemuaStatus:       { fn: syncSemuaStatus, auth: 'Admin' },

    // Cek harian
    getKondisiSaatIni:     { fn: getKondisiSaatIni, auth: 'user' },
    saveCekHarian:         { fn: saveCekHarian, auth: 'user' },
    getCekHarianHistory:   { fn: getCekHarianHistory, auth: 'user' },
    getCekHarianDetail:    { fn: getCekHarianDetail, auth: 'user' }
  };
}

function _jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function _apiError(code, message) {
  return _jsonOut({ ok: false, error: { code: code, message: message } });
}

/**
 * API untuk frontend GitHub Pages.
 * Frontend mengirim Content-Type text/plain agar browser tidak melakukan preflight CORS.
 */
function doPost(e) {
  let req;
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '');
  } catch (err) {
    return _apiError('BAD_REQUEST', 'Format permintaan tidak valid');
  }
  if (!req || typeof req.fn !== 'string') return _apiError('BAD_REQUEST', 'Nama fungsi wajib diisi');
  const args = req.args === undefined ? [] : req.args;
  if (!Array.isArray(args)) return _apiError('BAD_REQUEST', 'Argumen harus berupa array');

  const fns = _apiFns();
  const entry = Object.prototype.hasOwnProperty.call(fns, req.fn) ? fns[req.fn] : null;
  if (!entry) return _apiError('NOT_ALLOWED', 'Fungsi tidak diizinkan: ' + req.fn);

  let callArgs = args;
  if (entry.auth !== 'public') {
    const token = typeof req.token === 'string' ? req.token : '';
    const auth = checkAuth(token, entry.auth === 'Admin' ? 'Admin' : undefined);
    if (!auth.ok) {
      // Token masih valid berarti role-nya kurang; selain itu sesi habis / token tidak valid
      return _apiError(verifyToken(token) ? 'FORBIDDEN' : 'AUTH', auth.error);
    }
    callArgs = [token].concat(args);
  }

  try {
    return _jsonOut({ ok: true, data: entry.fn.apply(null, callArgs) });
  } catch (err) {
    console.error('API ' + req.fn + ' error:', err && err.stack ? err.stack : err);
    return _apiError('SERVER', (err && err.message) ? err.message : String(err));
  }
}

/**
 * ?health=1 → JSON cek kesehatan (dipakai untuk memastikan deployment & URL /exec benar).
 * Tanpa parameter → halaman aplikasi lengkap seperti sebelumnya (link /exec lama).
 */
function doGet(e) {
  const p = (e && e.parameter) || {};
  if (p.health !== undefined) {
    return _jsonOut({
      ok: true,
      data: { status: 'ok', app: 'Faza Mart API', time: formatDateTime(new Date()), timeZone: 'Asia/Makassar' }
    });
  }
  return HtmlService.createTemplateFromFile('Index')
    .evaluate()
    .setTitle('Faza Mart - Sistem Bisnis')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}
