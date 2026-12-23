@echo off
setlocal
cd /d "%~dp0"
REM Unggah backend ke Apps Script lalu terbitkan versi baru pada deployment yang SAMA,
REM sehingga URL /exec tidak berubah. ID deployment diambil dari pages.config.json.

where clasp >nul 2>nul
if errorlevel 1 (
    echo clasp belum terpasang. Jalankan: npm install -g @google/clasp
    pause
    exit /b 1
)
set "ID="
for /f "usebackq delims=" %%i in (`node -p "require('./pages.config.json').apiUrl.match(/\/s\/([\w-]+)\/exec$/)[1]"`) do set "ID=%%i"
if not defined ID (
    echo apiUrl di pages.config.json kosong atau bukan URL /exec.
    pause
    exit /b 1
)

echo Perintah ini langsung mengubah server yang sedang dipakai.
set "PESAN="
set /p "PESAN=Keterangan versi (Enter = Update; Ctrl+C untuk batal): "
if not defined PESAN set "PESAN=Update"

echo.
echo [1/3] Mengunggah file ke Apps Script...
call clasp push -f
if errorlevel 1 (
    echo.
    echo GAGAL MENGUNGGAH. Server belum berubah. Jalankan login.bat bila belum login.
    pause
    exit /b 1
)

echo.
echo [2/3] Menerbitkan versi baru...
call clasp update-deployment %ID% -d "%PESAN%"
if errorlevel 1 (
    echo.
    echo GAGAL MENERBITKAN. File sudah terunggah, tetapi server masih memakai versi lama.
    echo Jalankan deploy.bat lagi, atau terbitkan manual: Deploy - Manage deployments - Edit.
    pause
    exit /b 1
)

echo.
echo [3/3] Memeriksa server...
node -e "fetch(require('./pages.config.json').apiUrl+'?health=1').then(r=>r.json()).then(j=>process.exit(j.ok?0:1)).catch(()=>process.exit(1))"
if errorlevel 1 (
    echo.
    echo PERINGATAN: versi sudah diterbitkan, tetapi server tidak menjawab dengan benar.
    echo Buka aplikasi untuk memastikan. Di Apps Script, pastikan "Who has access" = Anyone.
    pause
    exit /b 1
)

echo.
echo Selesai. Server sudah memakai kode terbaru.
echo Bila halaman web juga berubah, jalankan simpan.bat.
pause
