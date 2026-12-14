@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Stahuji skutecna data NQ a ES (Yahoo Finance)...
echo.
python tools\stahni_data.py %*
if errorlevel 1 (
  echo.
  echo Nepodarilo se spustit Python. Nainstaluj ho z https://www.python.org/downloads/
)
echo.
explorer data
pause
