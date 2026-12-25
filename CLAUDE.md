# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Project Is

**Faza Mart** is a small-business bookkeeping web app. The **backend** (API + business logic) is a **Google Apps Script (GAS)** Web App bound to a Google Spreadsheet, which serves as the database. The **frontend** is served from **GitHub Pages** (`https://fazamart19-star.github.io/fazamart/`) and calls the GAS `/exec` URL with `fetch`. The old `/exec` link still serves the full app via HtmlService (fallback). The same source files build both.

## File Overview

| File | Role |
|---|---|
| [Code.gs](Code.gs) | Backend: all server-side logic — auth, CRUD for every entity, FIFO inventory, dashboard aggregation |
| [Insight.gs](Insight.gs) | Dashboard insight (baca saja): tagihan > 30 hari, margin, stok macet, pelanggan hilang, target/proyeksi, daftar belanja, perkiraan kas, deret 14 hari & omzet per kategori untuk grafik — dipanggil `_getDashboard` sebagai `data.insight` |
| [Kontak.gs](Kontak.gs) | Pelanggan & pemasok: sheet `Kontak`, rekap per nama, ganti nama / gabung / impor |
| [Member.gs](Member.gs) | Membership: poin (promo, saldo, pakai, hangus), hadiah, tukar hadiah, kartu QR; `getMember(kode)` = isi halaman QR (publik) |
| [Orders.gs](Orders.gs) | Toko online & pesanan: `getToko`, `buatPesanan`, `getPesanan`, `jawabPesanan` (publik), `getOrders`, `simpanOrder`, `ubahStatusOrder`, `updateHargaBarang` |
| [Owner.gs](Owner.gs) | Identitas akun (Admin mengedit semua akun) & kartu identitas owner; `getOwner(kode)` = verifikasi QR (publik) |
| [Api.gs](Api.gs) | Web App entry points: `doPost` (JSON API for GitHub Pages, whitelist `_apiFns()`) and `doGet` (`?health=1` JSON, otherwise the HtmlService app) |
| [ApiClient.html](ApiClient.html) | Client bridge `serverApi.call(fn, ...args)`: `fetch` to `/exec` when `window.FM_CONFIG.apiUrl` is set (Pages), else `google.script.run` (old link) |
| [Setup.gs](Setup.gs) | One-time setup: creates sheet tabs, headers, default admin, and default settings; also handles schema migrations |
| [Index.html](Index.html) | HTML shell: login page + app shell layout (sidebar nav, page containers). Includes Stylesheet and JavaScript via `<?!= include('...') ?>` |
| [JavaScript.html](JavaScript.html) | All frontend JS: state, API calls via `callApi` → `serverApi`, SPA routing, all page rendering functions |
| [MemberUi.html](MemberUi.html) | Frontend member: kartu, cari member, tukar hadiah, halaman Member & Poin, kotak poin di form Penjualan (dimuat setelah JavaScript.html) |
| [OrdersUi.html](OrdersUi.html) | Menu Orders: Pesanan, Katalog & Harga, Kartu Toko (canvas ber-QR), pengecekan pesanan baru tiap menit (dimuat setelah MemberUi.html) |
| [OwnerUi.html](OwnerUi.html) | Form tambah/edit user dan kartu owner (canvas ber-QR), dimuat setelah OrdersUi.html |
| [BarangUi.html](BarangUi.html) | Daftar Barang: kode otomatis, form barang & varian, tabel berkelompok, Kelompokkan varian, Lengkapi foto (dimuat setelah OwnerUi.html) |
| [KartuMember.html](KartuMember.html), [QrCode.html](QrCode.html) | Tampilan kartu member & pembuat QR tanpa pustaka; dipakai aplikasi dan `pages/member.html` |
| [Stylesheet.html](Stylesheet.html) | All CSS (custom variables, dark theme, components) |
| [LoginAssets.html](LoginAssets.html) | Login hero photo + logo as inline base64 CSS |
| [tools/build-pages.js](tools/build-pages.js) | Builds `_site/` for GitHub Pages: expands includes, injects `FM_CONFIG` from `pages.config.json`, inserts `pages/head.html`, copies `assets/` + `pages/`, syntax-checks inline scripts |
| `pages/` | `member.html` (halaman yang terbuka saat QR discan, tanpa login; boleh `include` dan `__API_URL__`), `toko.html` (toko online, tanpa login), `owner.html` (verifikasi QR kartu owner, tanpa login), `head.html` (PWA tags), `manifest.webmanifest`, `sw.js` (Pages only) |
| `assets/icons/` | PWA icons + favicon |
| [.github/workflows/pages.yml](.github/workflows/pages.yml) | Build + deploy Pages on push to `main` (two separate jobs) |

## Deployment Workflow

**Backend**: `deploy.bat` pushes (`clasp push -f`, files whitelisted in `.claspignore` — add new `.gs`/`.html` there) and publishes a new version on the deployment named in `pages.config.json` (`clasp update-deployment`), then checks `?health=1`. Keep the same deployment so the `/exec` URL never changes. `push.bat` only uploads; publish by hand via Apps Script → Deploy → Manage deployments → Edit → New version.

**Frontend**: `simpan.bat` (commit + push to `main`) → GitHub Actions builds and deploys Pages. `deploy-ulang.bat` re-triggers without code changes. The `/exec` URL lives only in `pages.config.json` (`apiUrl`); the build fails if it is empty or not a `/exec` URL. Local build: `node tools/build-pages.js` (env `FM_API_URL` overrides the config).

First-time setup of a new sheet:

1. Open the target Google Sheet → **Extensions → Apps Script**
2. Create files matching the names above and paste the code
3. Run `initialSetup()` **once** from the Apps Script editor to create all sheet tabs
4. **Deploy → New Deployment → Web App**: Execute as *Me*, Who has access *Anyone*
5. The deployed URL is the app entrypoint

To re-deploy after changes: **Deploy → Manage Deployments → Edit (pencil icon) → new version → Deploy**.

Running `initialSetup()` again is safe — it adds missing columns (migration) and backfills `StatusRecord` but does not overwrite existing data.

## Architecture

### Backend (Code.gs)

All functions exposed to the frontend are plain GAS global functions, called with the token as first argument. Two transports reach them: `doPost` in Api.gs (body `{fn, args, token}`, response `{ok, data}` / `{ok:false, error:{code, message}}`) and `google.script.run` (old link). **A new server function the UI calls MUST be added to `_apiFns()` in Api.gs** with the same role as its `checkAuth` (`'public'` only for `login`); otherwise the Pages frontend gets `NOT_ALLOWED`. The gateway checks token/role before dispatch; the function still checks again. `ApiClient.html` maps `AUTH`/`FORBIDDEN` errors to `{success:false, message}` so the existing "Sesi habis" → `doLogout` flow works unchanged; other errors reject with an `ApiError` whose message is shown to the user (`apiErrorMessage`).

**Auth model**: `login()` stores a token in `PropertiesService.getScriptProperties()` with a 24-hour expiry. Every authenticated function calls `checkAuth(token, requiredRole?)` first and returns `{ success: false, message }` on failure.

**Database pattern**: Each entity maps to a named sheet tab (constants in `SHEETS`). `getAllData(sheetName)` reads the full sheet and returns an array of row-objects keyed by header names. Writes use `sheet.appendRow()` or `sheet.getRange().setValue()`.

**Inventory**: FIFO via `InventoryLot` sheet. Each purchase creates one lot per line item (`IDLot`, `QtyAwal`, `SisaQty`, `HargaBeli`). Sales dequeue from oldest lots first; `LotsUsed` in `PenjualanDetail` records which lots were consumed. Deleted purchases set lot `Status = 'Dihapus'`; `getActiveLots()` filters these out.

**Soft deletes**: `Pembelian` and `Penjualan` rows have `StatusRecord` (`'Aktif'` / `'Dihapus'`). `deletePembelian`/`deletePenjualan` reverse all side effects (lots, hutang/piutang, angsuran) before marking deleted. `restoreTransaksi()` reverses a soft delete.

**Concurrency**: `addPembelian` and `addPenjualan` use `LockService.getScriptLock()` to prevent race conditions on multi-lot FIFO allocation.

**Financial reports — single source of truth**: `_lkLoad` / `_lkLabaRugi` / `_lkArusKas` / `_lkPosisi` in Code.gs hold the only cash/profit formulas. Cek Harian (`getKondisiSaatIni`) and Dashboard (`getDashboard`) call them — don't reintroduce separate kas formulas. Purchase `BiayaLain` is an expense (not in lot `HargaBeli`).

**Piutang besar**: Dashboard → Ringkasan lists people whose total unpaid piutang (any age) is above Settings key `batasPiutang` (default 1.000.000, Admin sets it in Pengaturan); computed in `_insight` as `insight.besar`. Posisi Keuangan compares pemasukan/pengeluaran lain with the previous period; transactions above Settings `batasKasLain` (default 500.000) in the selected period are listed from `insight.kasLain`. Dashboard `totalPengeluaranLain` excludes Bagi Hasil (sent as `totalBagiHasil`).

**Aset Tetap**: `AsetTetap` sheet (status `Dimiliki`/`Terjual`/`Dihapus`). Buying an asset is a cash outflow (investing), not an expense; selling it is a cash inflow, and `HargaJual − HargaBeli` is reported as `labaRugiAset`, separate from `labaUsaha`. No depreciation. `pengeluaranKeAset()` converts a Pengeluaran Lain row into an asset.

**Uang Modal Berputar** (posisinya disebut *Posisi Uang Berputar Aktual*): `modal net − Σ aset dibeli + Σ hasil jual aset`. `(kas + persediaan + piutang − hutang) − uangBerputar = laba usaha akumulasi`.

**Bagi Hasil (pembagian laba realisasi)**: partner & persen disimpan di Settings key `bagiHasil` (JSON, diatur admin di Pengaturan, total harus 100%). `bagiLabaRealisasi()` menulis satu baris PengeluaranLain per penerima dengan Kategori `Bagi Hasil`. Kategori itu diperlakukan sebagai distribusi laba, bukan beban: `_lkLoad` memisahkannya ke `d.bagiHasil`, mengurangi kas & ekuitas (pendanaan) tapi tidak laba rugi. Laba Realisasi = `posisiBerputar − piutang − uangBerputar`; Laba Usaha Akumulasi = `posisi − uangBerputar` (sisa setelah bagi hasil; sebelum dibagi = `+ bagiHasil` = Laba Bersih Laporan Keuangan). `_lkPosisi` juga mengembalikan rincian piutang: `labaPiutang` (margin belum tertagih, per nota `min(sisa, Total − HPP)` — cicilan mengembalikan modal dulu) dan `modalPiutang` (= piutang − labaPiutang). Hanya rincian; Laba Realisasi tetap memotong seluruh piutang (konservatif).

**Analisa (Admin only)**: `getAnalisa(token, tahunDari, tahunSampai)` (`_readOnly`, `checkAuth(token, 'Admin')`, `auth: 'Admin'` in `_apiFns`) returns only monthly aggregates per item: `jual[kode][yyyy-MM] = [qty, omzet, hpp, jmlNota]` (omzet = detail SubTotal, before nota discount), `beli[kode][yyyy-MM] = [qty, nilai]`, plus per-item current stock, stock value, oldest lot and last sale date. Everything else — monthly trend, seasonal index (calendar-month average ÷ overall monthly average × 100, current partial month excluded), price correlation, seasonal buy advice (`_anSaranBeli`), ABC by gross profit, slow/dead stock, reorder suggestion (constants `AN_LEAD_HARI`/`AN_CADANGAN_HARI`/`AN_SIKLUS_HARI`) — is computed in the frontend (`anModel`, `anHtml*` in JavaScript.html). It is loaded with `apiCached` on page open and is NOT in `BATCH_FNS`/prefetch (it reads all history).

**Pembayaran hutang/piutang**: uang yang dibayar saat transaksi hanya ada di `HutangPiutang.Terbayar`, tanpa baris `Angsuran`. Riwayat per nota (`getAngsuran`) dan daftar menurut tanggal (`getPembayaran`, chip "💵 Pembayaran") selalu lewat `_pembayaranHp`, yang menghitung baris "Bayar awal" = `Terbayar − Σ angsuran` saat dibaca; jangan menuliskannya ke sheet `Angsuran` (kas akan terhitung dobel). Bayar beberapa nota sekaligus (`addAngsuranGabungan`, "+ Bayar" di baris nama) membagi uang ke nota terlama dulu menjadi baris `Angsuran` biasa; urutan bagi ada di server dan di `_bgNota`/`_bgBagi` (pratinjau), ubah keduanya.

**Edit/restore guards**: editing **or deleting** a Pembelian/Penjualan whose hutang/piutang already has Angsuran is refused (`_refPunyaAngsuran`); edit/delete of a record that is not `Aktif` is refused (`_tolakBilaTidakAktif`) so stock is never reversed twice; deleted Penjualan cannot be restored (stock & piutang were already reversed). `updatePembelian` marks superseded lots `Diganti` (not `Dihapus`) so restoring a deleted purchase only reactivates its latest lots. Angsuran on a `Dihapus`/`Lunas` hutang/piutang is refused.

**FIFO**: `_alokasiFifo(items)` is the only FIFO allocator (used by `addPenjualan` and `updatePenjualan`); it validates stock aggregated per KodeBarang and writes nothing until `tulis()`. Item input is validated server-side with `_validasiItems`. Date-range filters use `_inRangeStr` (yyyy-MM-dd WITA string compare), matching the `_lk*` reports.

**Performance patterns** (keep when adding features):
- Read-only endpoints that read several sheets wrap their body in `_readOnly(() => …)` so `getAllData` memoizes each sheet once per request (`getDashboard`, `getKondisiSaatIni`, `getLaporanKeuangan`, `getLaporanAging`, `getBootstrap`). Never use `_readOnly` around code that writes.
- Multi-row inserts use `_appendRows(sheet, rows)` (one `setValues`, must run inside the script lock); multi-column row updates use `_tulisKolomBaris`. Avoid `appendRow`/`setValue` in loops.
- `formatDate`/`formatDateTime` are pure JS (WITA = fixed UTC+8); don't call `Utilities.formatDate` per row.
- `getBootstrap` returns settings + foto + dashboard in one call at startup.
- Mutations return what the UI needs afterwards instead of the frontend re-fetching: `addPenjualan` returns `resi` (same shape as `getPenjualanDetail`, built by shared `_resiPenjualan`), `row` (same shape as a `getPenjualan` row, via shared `_barisPenjualan`) and `stokBaru` (`{KodeBarang: stok}` from `_alokasiFifo`). The frontend renders the receipt locally (`renderResi` + `state.settings`), inserts the row (`sisipkanBarisPenjualan`) and patches stock (`applyStokBaru`); `cachePatch` edits a cache entry without changing its age so stale renders already include the change. `addPenjualan` skips the Barang read (`_validasiItems(..., {cekKode:false})`; FIFO rejects unknown codes) and computes the detail `startRow` before any write so writes flush once.
- After any mutation the full prefetch is delayed (`PREFETCH_AFTER_MUTATION_MS`) and skips keys an `apiCached` call is already fetching (`_inflight`).
- **Background save queue** (`saveQueue` in JavaScript.html): new Penjualan, new Pembelian and Cek Harian don't wait for the server. The form closes at once, the frontend creates the transaction ID (`clientId('PJ'|'PB'|'CK')`, same format as server IDs) and sends it as `data.clientId`; the row shows immediately with `_pending` (merged into lists by `gabungAntrean`) and local stock moves by `stokDelta` (`applyStokDelta`; `setBarangCache`/`applyStokBaru` re-add deltas of jobs still in the queue). Jobs persist in localStorage `fm_queue_v1_<user>` and are sent one at a time. Network errors/timeouts retry with backoff and resend with `data.ulang = true`. A business rejection marks the job `failed` (topbar `#queueChip` → "Buka lagi" / "Coba lagi" / "Buang"). Per-kind UI callbacks live in `queueHandlers`. Edits and deletes stay synchronous.
- **Idempotent adds**: `addPenjualan`, `addPembelian` and `saveCekHarian` accept `data.clientId` (`_idDariKlien`). Inside the lock, `_hasilSebelumnya` returns the earlier result (CacheService for 6 h; on `data.ulang`, it also looks up the ID with TextFinder on column A) so a retry never records the sale twice. `_ingatHasil` saves the result. Keep this pattern for any new add that goes through the queue.
- Add functions compute every `getLastRow()+1` before the first write and use `_appendRows(sheet, rows, startRow)` (no `appendRow`), so writes are sent in one flush. `addPembelian` returns `row` (`_barisPembelian`, same shape as `getPembelian`) and `saveCekHarian` returns a history `row`.
- `verifyToken` is memoized per execution (`_authMemo`), so the `doPost` gateway and the function's own `checkAuth` read PropertiesService once.
- Transaction forms pick items with `barangPicker` (`bpInputHtml`/`bpOpen`/`bpRender`: type to search, ↑/↓/Enter, stock 0 is disabled in Penjualan), not `<select>`. Choosing an item updates only that row. Enter moves Qty → Harga → Subtotal → next or new row (`itemKey`). `ensureBarangCache()` fills the item list from the prefetch cache, so forms open without a blocking `getBarang`.
- Cek Harian keeps a draft of fields the user typed (`data-draft` attributes → localStorage `fm_cekdraft_<user>`, same `tanggalCek` only). The draft is restored by `applyCekDraft` and cleared on submit or manual logout. Enter moves to the next input (`cekEnterNav`).
- `getBatch(token, [{fn, args}])` runs many whitelisted read functions (`BATCH_FNS`) in one execution inside `_readOnly`; used by the frontend prefetch. Add new page read functions to `BATCH_FNS` only if they never write.

**Varian** (`addBarang`, `updateBarang`, `aturProduk` in Code.gs; `BarangUi.html`): every variant is an ordinary `Barang` row with its own code, stock, price and photo. `Barang.Produk` + `Barang.Varian` only mark the group, and `NamaBarang` is always the full name (`Produk + ' ' + Varian`, composed on the server). So FIFO, reports, Cek Harian, points and orders know nothing about variants; keep it that way. Members are matched with `_kunciNama(Produk)` / `anggotaProduk`; a group with one member is shown as an ordinary item.
- `aturProduk` groups existing items, renames a product and releases variants. It never touches codes, lots or transactions.
- The item code is built in the browser (`buatKodeBarang`) and sent with `otomatis: true`; the server only resolves clashes (`-2`, `-3`). A typed code that clashes is refused. Codes still present in `InventoryLot` are never reused, and `_kodeBermasalah` refuses codes Google Sheets would turn into a date or number (`MAR-1`, `1E5`, `0899`). Codes never change after creation.
- `updateHargaBarang` accepts one code or an array (all variants). In Pembelian, choosing a product adds one row per variant (`_pbIsiProduk`); rows without a quantity are ignored on save.
- `pages/toko.html` shows one card per product; the cart and orders stay per variant code. When all members share the same types it shows one chip row per type (`pilihJenis`) and disables combinations that don't exist.
- **Variant types**: `Barang.Atribut` = ordered JSON `[["Ukuran","1 L"],["Kemasan","Pouch"]]` (max 3 types). `Varian` is the values joined by a space. Empty `Atribut` = plain-text variant (still valid; sent as `varian`, shown as one type called "Varian"). All members of a product must use the same types in the same order (`_jenisBeda`); mixed products are fixed through `aturProduk`. An old page that only sends a changed `varian` clears `Atribut`.
- Type and value suggestions have no table of their own: `daftarJenis`/`daftarNilai` collect them from existing items. Spelling is compared with `_kunciNilai` (server) / `kunciNilai` (BarangUi), so "1 LITER" = "1L"; change both. The type-ahead input is `cbHtml` (`data-saran` = jenis | nilai | satuan).
- `cakupanVarian` builds the "applies to" choices (this variant / all 1 L / all variants) for prices and for pack units.

**Satuan besar (dus, renteng)**: `Barang.Kemasan` = JSON `[{"nama":"Dus","isi":12,"harga":210000}]` (max 3; `harga` 0 = isi × pcs price). **Stock, lots, qty and price are always in the smallest unit**, in sheets and in every API call; a transaction item only adds `satuanNama`/`satuanIsi`, stored in the detail columns `SatuanNama`/`SatuanIsi` (created on first use) for display and re-editing. `subTotal` from the form keeps amounts exact when the pack price doesn't divide evenly.
- In the forms `pembelianItems`/`penjualanItems` also hold pcs; only the inputs convert (`itemQty`, `itemHarga`, `_tampilItem`, `ubahSatuan`). `hargaSatuan` picks the pack sale price, or the promo price when that is cheaper. Receipts use `teksQtyNota`/`hargaNota`.
- In the per-variant purchase form the price is copied only between variants of the same size (`_grupHarga`).
- Pack contents and pack prices must never be sent to the public shop.

**Daftar Barang** (`BarangUi.html`): the table scrolls inside its own box (`.brg-hal`, height set by `_brgTinggi`) so the toolbar and column titles stay put; columns sort via `urutkanBarang` (choice in localStorage `fm_urut_barang`), and a variant product sorts as one row (`_brgNilaiGrup`).

**Tabel bergulir**: halaman daftar lain cukup memberi `class="table-wrap gulir"` di dalam `.card`; `aturGulir` (JavaScript.html, dipicu MutationObserver pada `#pageContent`) mengatur tinggi kotak dan mempertahankan posisi gulir saat digambar ulang; klik/ketik di `.tab-bar`, `.filter-bar`, atau menu mengembalikannya ke atas. Baris judul tanggal memakai `<tr class="baris-tgl">` (warna oranye, menempel di bawah judul kolom).

**Foto barang**: `Barang.Gambar` is a Drive file ID. "Lengkapi foto" in Daftar Barang (Admin) searches Open Food Facts from the browser (`cariFotoBarang`), and nothing is saved until the admin picks a photo. `Barang.GambarSumber` holds the product page URL (column created on first upload); it is validated server-side, cleared by a manual upload or delete, and `pages/toko.html` must show its credit (CC BY-SA 3.0).

**Kontak**: transactions keep the *name* (`Penjualan.Pelanggan`, `Pembelian.Supplier`, `HutangPiutang.Pihak`); no contact ID is stored on them. A `Kontak` row is matched by `_kunciNama` (case/space-insensitive; `Umum`/`-` are never contacts), so names must stay unique, and rename/merge must rewrite all three columns (`_gantiNamaTransaksi`). The sheet is created on first write (`_sheetKontak`). Forms use a native `<datalist>` plus `namaKanonik`. **Rekap pengingat** (`getRekapKontak` → `showRekap`): sent to the customer, so never include HPP/laba; the image is drawn on a canvas (`_rkLukis`) and the print/PDF document is `rekapPrintDoc` — change both together.

**Member & poin** (`Member.gs`): member = kontak aktif berjenis Pelanggan/Keduanya. Balance is ALWAYS computed (`_poinSemua` → `_hitungSaldo`), never stored: `+ Penjualan.PoinRinci` (`"8@2027-06-30;2@…"`, amount@expiry per promo) `− Penjualan.PoinDipakai ± PoinLog` (Tukar/Koreksi), matched by `_kunciNama`, soonest-expiring points consumed first. So edit/delete nota, rename and merge need no extra bookkeeping (`_gantiNamaTransaksi` includes `PoinLog`).
- Promo rules live in `PromoPoin` (scope semua/kategori/barang, basis nilai/jumlah, minimal, kelipatan → poin, cap per nota, validity in **days**). Several promos add up. The formula exists twice: `_hitungPromo` (server, authoritative) and `poinPromo` (MemberUi, estimate) — change both. Nota hutang, "Umum" and non-members earn 0; a nota that uses points earns 0 unless `dapatSaatPakai`. `Poin === ''` marks a nota from before the feature: it never earns, even when edited.
- Paying with points is recorded as discount: `Penjualan.Diskon` **already includes** `DiskonPoin`, so the `_lk*` formulas are untouched. `data.diskon` from the form is the manual part only. `addPenjualan`/`updatePenjualan` re-check balance and eligible items inside the lock (`_pakaiPoin`) and flush before releasing it.
- `_konfigPoin()` caches promo + settings (+ column positions) in CacheService so saving a sale stays fast; every write to promo, point settings or Barang must call `_buangKonfigPoin()`.
- `getMember` is public (no login), like the four public functions in Orders.gs. Never add address, notes, full phone, debts, HPP or profit to it. The QR holds `member.html#<KodeMember>`; `KodeLama` keeps cards of merged contacts working, `resetKodeMember` kills both.
- `tukarHadiah` uses `clientId('TK')` + `ulang` like the save queue, so a retry never takes points twice.

**Toko online & Orders** (`Orders.gs`, `OrdersUi.html`, `pages/toko.html`): status `Baru → Diterima → Siap → Selesai` (or `Dibatalkan`). One row per order in sheet `Orders`; items, fees and history are JSON columns.
- Stock is reserved only from `Diterima` on (`_dipesan`): shop stock = lots − Diterima/Siap orders. The cashier sees "dipesan N" but is never blocked.
- **Pre order**: buyers may order more than stock unless `Barang.PreOrder === 'Tidak'`. The ready / pre-order split is computed, never stored: `_tandaiSiap` sets `it.siap` on open orders (stock goes to Siap, then Diterima, oldest first; Baru gets the leftover). Clients treat a missing `siap` as fully ready. `buatPesanan` accepts the pre-order qty the buyer saw (`po`) and answers `berubah` only if price changed or the real pre-order part is larger.
- Ready goods are completed first: `selesaikanOrder` fills the sale with ready quantities and sends `data.sisaPre` (item codes); `_orderUntukJual` then creates a follow-up order (`<id>~N`, number `-N`, column `Induk`, status Diterima, parent's `Tanggal` so it keeps its place, no fees) inside the same lock. Deleting the parent's nota merges an open follow-up back (`_orderNotaDihapus`). Payment is on delivery, no deposit.
- The sale is recorded only at `Selesai`: `selesaikanOrder` opens the normal Penjualan form (`reopenPenjualan`), and `addPenjualan` with `data.idOrder` marks the order inside the same lock (`_orderUntukJual`), so one order can never become two sales. `deletePenjualan` puts the order back to `Siap`.
- `getToko`, `buatPesanan`, `getPesanan`, `jawabPesanan` are public. Never return HPP, purchase price, profit, supplier, phone or address from them. `buatPesanan` recomputes price and stock on the server and answers `{berubah: true}` when they differ from what the buyer saw; it is idempotent (`clientId('OR')` + `ulang`).
- `getToko` is cached 60 s; anything that changes price, item, shop identity or orders must call `_buangToko()` (`_buangKonfigPoin()` already does).
- `Versi` guards against two people editing the same order (`{bentrok: true}`). Buyer approval does not raise it; changing items/fees clears the approval.
- The price in force is `_hargaBerlaku` (server) / `hargaBerlaku` (JavaScript.html): `HargaPromo` within `PromoMulai`–`PromoSelesai`, else `HargaJual`. Change both. `updateHargaBarang` is open to Admin and Owner; other item data stays Admin only.
- Shop identity lives in Settings `kartuToko` (JSON); `buka !== true` means online ordering is closed.
- The order confirmation reuses the rekap tools: `showRekapOrder` → `bukaRekap` with `jenis: 'Pesanan'`.

**Kartu owner** (`Owner.gs`, `OwnerUi.html`, `pages/owner.html`): `Users.KodeOwner` is the QR code, `NomorOwner` (`OWN-001`) is assigned the first time a card is made (`buatKartuOwner`).
- `getOwner` is public and says valid only if the account is an active Owner and the code is the current one; every other case gets the same refusal without a name. It returns phone/email only when ticked per account (`TampilPublik`). Never add username, address or financial data. The page must never show "Terverifikasi" on a network error.
- The card is drawn once on a canvas (`_kartuOwnerCanvas`) for preview, download and print. An Owner can only open their own card; everything else is Admin only.
- `updateUser` revokes the account's sessions when its role changes (the role is stored in the token). An Admin cannot change their own role, so one Admin always remains.

**Roles**: `'Admin'` and `'Owner'`. `'Owner'` was called `'User'`: `_namaRole` maps the old value (also in old sessions) and `_migrasiRoleOwner` rewrites the sheet at login. Owner has the same rights the old User had. In `_apiFns()`, `auth: 'user'` means "any logged-in account", not a role. Admin-only operations (add/edit/delete barang, user management, settings) call `checkAuth(token, 'Admin')`.

### Frontend (JavaScript.html)

Single-page application. Page state is a global `state` object; navigation calls `showPage(pageName)` which shows/hides `<div id="page-*">` elements.

**API bridge**: `callApi(fnName, ...args)` wraps `google.script.run` in a Promise. `api(fnName, ...args)` prepends `state.token` automatically. Loading modes: reads (`get*`) lock the UI and show the full overlay only after 350 ms; mutations (any name not starting with `get`) lock the UI with a small "Memproses…" pill; `apiSilent` refreshes in the background with only a thin progress bar.

**Client cache (stale-while-revalidate)**: page loaders use `apiCached(fnName, ...args, onData)` — cached response (memory + localStorage `fm_cache_v1_<user>`) renders instantly, then fresh data re-renders if different. Any non-`get` call marks every entry stale (`cacheInvalidate`: still rendered instantly, then refreshed) and reschedules the prefetch; logout clears all. Loads without cache never lock the UI: `#pageContent` dims (`is-loading`) and empty `*Body` containers show a CSS skeleton.

**Prefetch**: after `getBootstrap`, `prefetchAll()` warms every main menu with one `getBatch` call; while it runs, `apiCached` awaits the in-flight batch via `_prefetch` instead of calling again. `prefetchRequests()` args MUST match the page loaders' args exactly (cache key = fn + args) — update both together when changing a loader's default filters. Cek Harian uses `apiCached` but never overwrites a form the user has typed in (`cekDirty` → banner). Don't use `apiCached` for edit/detail modals; Settings renders from `state.settings`. Server function names must keep the `get` prefix for reads and avoid it for writes.

**Timezone**: All dates are formatted/parsed in `'Asia/Makassar'` (WITA, UTC+8). The `formatDate()` and `formatDateTime()` helpers in Code.gs use this timezone.

**Currency**: Indonesian Rupiah. `fmtRp(n)` on the frontend, displayed with `id-ID` locale.

## Sheet Schema Reference

Defined in `Setup.gs → initialSetup()`. Key sheets:

- **Users**: Username, PasswordHash (SHA-256 + salt), NamaLengkap, Email, Role, Status, DibuatPada, Foto, NoHP, Sejak, NomorOwner, KodeOwner, TampilPublik
- **Barang**: KodeBarang (PK), NamaBarang, Kategori, Satuan, HargaJual, StokMinimum, Status, DibuatPada, Gambar, Produk, Varian, Atribut (JSON), Kemasan (JSON)
- **Pembelian / Penjualan**: transaction headers with soft-delete columns (StatusRecord, DiubahOleh, DiubahPada, DihapusOleh, DihapusPada)
- **InventoryLot**: IDLot, KodeBarang, QtyAwal, SisaQty, HargaBeli, IDPembelian, Status
- **HutangPiutang / Angsuran**: tracks payables/receivables and installment payments
- **Orders**: online orders (created on first order). Barang has extra columns HargaPromo, PromoMulai, PromoSelesai, Deskripsi, TampilWeb (`'Tidak'` = hidden in the shop)
- **PromoPoin / Hadiah / PoinLog**: point promos, gift catalogue, redemptions & manual corrections (created on first use)
- **CekHarian / CekHarianDetail**: daily physical stock/cash reconciliation
- **AsetTetap**: IDAset, Nama, Kategori, TanggalBeli, HargaBeli, Status, TanggalJual, HargaJual, LabaRugiJual, Pembeli

## Default Credentials

The repo is public, so no password is written in code or docs. On a fresh sheet, `initialSetup()` creates user `admin` with the password from Script Property `ADMIN_PASSWORD_AWAL` (Project Settings → Script properties); if that property is empty it generates a random password and prints it in the execution log. Change it right after the first login.

Passwords are hashed as SHA-256 of `password + salt` (`hashPassword` in Code.gs). Do not change the salt — every existing password would stop working.

## Key Constraints

- **No local testing** — all GAS functions require the Google runtime. Test by deploying and using the live app.
- **`resetAllData()`** must be called from within the Sheet (Extensions → Apps Script), not the editor, because it requires `SpreadsheetApp.getUi()` for a confirmation popup.
- `initialSetup()` must NOT use `SpreadsheetApp.getUi()` — it is designed to run from the editor without a Sheet context.
- Sheet reads scan the full range (`getDataRange()`); avoid creating very large sheets as this will slow all reads.
