@echo off
cd /d "%~dp0"
REM Unggah backend (file di .claspignore) ke Apps Script.
echo Mengunggah file lokal ke Apps Script...
call clasp push -f
if errorlevel 1 (
    echo.
    echo CLASP PUSH GAGAL. Jalankan login.bat bila belum login.
    pause
    exit /b 1
)
echo.
echo Selesai diunggah. Agar URL /exec memakai kode baru:
echo   Apps Script - Deploy - Manage deployments - Edit (ikon pensil)
echo   - Version: New version - Deploy
pause
