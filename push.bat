@echo off
cd /d "%~dp0"
echo Mengunggah file lokal ke Apps Script...
call clasp push -f
pause
