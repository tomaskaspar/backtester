@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Stahuji minutova data NQ a ES od roku 2010 (HistData.com, zdarma)...
echo Prvni stazeni trva par minut, priste se stahne jen aktualni rok.
echo.
python tools\stahni_dlouha_data.py %*
python tools\doplnit_yahoo.py
python tools\priprav_data_web.py
echo.
echo Pro web (GitHub): git add -A ^& git commit -m data ^& git push
if errorlevel 1 (
  echo.
  echo Nepodarilo se spustit Python. Nainstaluj ho z https://www.python.org/downloads/
)
echo.
explorer data
pause
