@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Stahuji minutova data NQ a ES od roku 2010 (HistData.com, zdarma)...
echo Prvni stazeni trva par minut, priste se stahne jen aktualni rok.
echo.
python tools\stahni_dlouha_data.py %*
if errorlevel 1 (
  echo.
  echo Nepodarilo se spustit Python. Nainstaluj ho z https://www.python.org/downloads/
)
echo.
explorer data
pause
