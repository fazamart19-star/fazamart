# Faza Mart — Sistem Pencatatan Bisnis

Aplikasi pembukuan usaha kecil: penjualan, pembelian, stok FIFO, hutang piutang, modal, aset, cek harian, dan laporan keuangan.

## Alamat web

| | Alamat |
|---|---|
| **Utama (GitHub Pages)** | https://fazamart19-star.github.io/fazamart/ |
| Cadangan (link Apps Script lama) | URL `/exec` deployment Apps Script (sama dengan `apiUrl` di `pages.config.json`) |

Versi GitHub Pages bisa dipasang sebagai aplikasi (PWA). Di Android/Chrome pilih **Instal aplikasi / Tambahkan ke layar utama**. Di iPhone/Safari pilih **Bagikan → Tambah ke Layar Utama**.

## Arsitektur

```
 Browser / ponsel
 ┌──────────────────────────────────────┐
 │ GitHub Pages  (_site/index.html)     │   tampilan: HTML + CSS + JS, manifest, ikon, service worker
 │  JavaScript.html → callApi()         │
 │  ApiClient.html  → serverApi.call()  │── fetch POST (text/plain) ──┐
 └──────────────────────────────────────┘                             │
                                                                      ▼
 ┌───────────────────────────────────────────────────────────────────────────┐
 │ Google Apps Script Web App  (/exec)                                       │
 │  Api.gs   doPost: {fn, args, token} → whitelist → cek token & role        │
 │           doGet : ?health=1 → JSON;  tanpa parameter → aplikasi lama      │
 │  Code.gs  logika bisnis, FIFO, laporan, auth token (ScriptProperties 24j) │
 │  Setup.gs pembuatan sheet & migrasi                                       │
 └───────────────────────────────────────────────────────────────────────────┘
                                   │
                                   ▼
                     Google Spreadsheet (database)
```

- **Satu sumber kode tampilan.** `Index.html`, `Stylesheet.html`, `LoginAssets.html`, `ApiClient.html`, dan `JavaScript.html` dipakai oleh Apps Script (link lama) dan oleh build GitHub Pages.
- **API:** body `{ fn, args, token }`, lalu respons `{ ok: true, data }` atau `{ ok: false, error: { code, message } }`. Hanya fungsi di whitelist `_apiFns()` (Api.gs) yang bisa dipanggil. Token dan role dicek di gerbang dan di setiap fungsi, dan role tidak pernah diambil dari klien.
- **Login:** token sesi dibuat sendiri (bukan akun Google), disimpan di Script Properties, berlaku 24 jam. Link lama dan GitHub Pages memakai token yang sama.

## Struktur folder

```
Code.gs, Setup.gs, Api.gs        backend Apps Script
Index.html                       kerangka halaman (include file lain)
Stylesheet.html, LoginAssets.html
ApiClient.html                   jembatan serverApi.call (fetch / google.script.run)
JavaScript.html                  seluruh logika tampilan
appsscript.json, .clasp.json, .claspignore   konfigurasi Apps Script / clasp
pages.config.json                URL API (/exec) untuk build GitHub Pages
pages/                           head.html (tag PWA), manifest.webmanifest, sw.js
assets/icons/                    ikon PWA & favicon
tools/build-pages.js             build → _site/ (tidak di-commit)
.github/workflows/pages.yml      build + deploy GitHub Pages otomatis
push.bat                         clasp push (backend)
simpan.bat                       git commit + push (memicu deploy frontend)
deploy-ulang.bat                 picu ulang deploy Pages tanpa perubahan kode
login.bat / logout.bat / pull.bat   clasp login / logout / pull
```

## Deploy backend (Apps Script)

1. Jalankan `push.bat`. Ini mengunggah file yang terdaftar di `.claspignore`; daftarkan di sana bila menambah file `.gs`/`.html` baru.
2. Di editor Apps Script: **Deploy → Manage deployments → Edit (ikon pensil) → Version: New version → Deploy**.
   - Execute as: **Me**. Who has access: **Anyone**.
   - Selalu **edit deployment yang sama** supaya URL `/exec` tidak berubah.
3. Cek: buka `https://script.google.com/macros/s/<ID>/exec?health=1`. Hasilnya harus `{"ok":true,...}`.

Perubahan backend **tidak** perlu build ulang frontend, kecuali URL `/exec` berubah.

## Deploy frontend (GitHub Pages)

1. Pastikan `pages.config.json` berisi URL `/exec`:
   ```json
   { "apiUrl": "https://script.google.com/macros/s/AKfy.../exec" }
   ```
2. Jalankan `simpan.bat`, isi pesan commit. Push ke `main` memicu workflow **Deploy GitHub Pages**: job `build` membuat `_site/` dan mengunggah artifact, lalu job `deploy` mempublikasikannya. Hasilnya tampil dalam 1–2 menit (lihat tab **Actions**).
3. Untuk deploy ulang tanpa perubahan, jalankan `deploy-ulang.bat` atau buka GitHub → Actions → Deploy GitHub Pages → **Run workflow**.

Build lokal (opsional, butuh Node.js):

```
node tools/build-pages.js
```

Build sengaja gagal bila `apiUrl` kosong atau salah, masih ada scriptlet `<? ?>`, atau ada skrip inline yang rusak.

## Setup pertama kali (sheet baru)

1. Buat Google Sheet, buka **Extensions → Apps Script**, lalu `push.bat` (atau salin file manual).
2. Opsional: isi Script Property `ADMIN_PASSWORD_AWAL` (Project Settings → Script properties).
3. Jalankan `initialSetup()` sekali. Password admin awal tampil di log eksekusi (dibuat acak bila property kosong). **Segera ganti setelah login.**
4. Deploy Web App (lihat di atas), lalu isi `pages.config.json`.

## Troubleshooting

| Gejala | Penyebab / solusi |
|---|---|
| "API tidak dapat diakses…" | Deployment bukan **Anyone**, URL `/exec` salah, atau deployment belum dibuat versi baru setelah `push.bat`. |
| "Fungsi tidak diizinkan: xxx" | Fungsi server baru belum didaftarkan di `_apiFns()` (Api.gs). |
| Kembali ke login dengan "Sesi Anda sudah berakhir" | Token kedaluwarsa (24 jam) atau dicabut. Login lagi. |
| "Tidak ada koneksi internet" / "Server terlalu lama merespons" | Jaringan putus atau Apps Script lambat. Coba lagi. |
| Workflow gagal di langkah Build | Baca log: biasanya `apiUrl` kosong/salah. |
| Workflow gagal di Deploy | Settings → Pages → Source harus **GitHub Actions**. |
| Tampilan lama setelah deploy | Muat ulang halaman. Service worker memakai network-first, jadi versi baru terpakai saat online. |
