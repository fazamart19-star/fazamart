@echo off
cd /d "%~dp0"
echo PERINGATAN: file lokal akan ditimpa dengan versi di Apps Script.
choice /m "Lanjutkan pull"
if errorlevel 2 (
    echo Dibatalkan.
    pause
    exit /b 0
)
call clasp pull
pause
