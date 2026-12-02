@echo off
setlocal
cd /d "%~dp0"
where git >nul 2>nul
if errorlevel 1 (
    echo Git belum terpasang. Unduh dari https://git-scm.com/download/win
    pause
    exit /b 1
)

echo === Perubahan yang akan disimpan ===
git status --short
echo.
set "PESAN="
set /p "PESAN=Pesan commit (Enter = Update): "
if not defined PESAN set "PESAN=Update"

git add -A
git commit -m "%PESAN%"
if errorlevel 1 echo Tidak ada perubahan baru untuk di-commit, lanjut push commit yang belum terkirim.

echo.
echo Mengirim ke GitHub (branch main)...
git push -u origin main
if errorlevel 1 (
    echo.
    echo PUSH GAGAL. Periksa koneksi / login GitHub, lalu jalankan lagi.
    pause
    exit /b 1
)

echo.
echo Selesai. GitHub Pages dipublikasikan otomatis dalam 1-2 menit.
echo Pantau di: https://github.com/fazamart19-star/fazamart/actions
pause
