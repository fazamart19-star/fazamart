@echo off
setlocal
cd /d "%~dp0"
REM Memicu ulang workflow GitHub Pages tanpa perubahan kode (commit kosong + push).
REM Alternatif tanpa commit: GitHub -> Actions -> Deploy GitHub Pages -> Run workflow.
where git >nul 2>nul
if errorlevel 1 (
    echo Git belum terpasang. Unduh dari https://git-scm.com/download/win
    pause
    exit /b 1
)

git commit --allow-empty -m "Picu ulang deploy GitHub Pages"
if errorlevel 1 (
    echo Gagal membuat commit kosong.
    pause
    exit /b 1
)
git push origin main
if errorlevel 1 (
    echo PUSH GAGAL. Periksa koneksi / login GitHub, lalu jalankan lagi.
    pause
    exit /b 1
)
echo.
echo Deploy ulang dipicu. Pantau di: https://github.com/fazamart19-star/fazamart/actions
pause
