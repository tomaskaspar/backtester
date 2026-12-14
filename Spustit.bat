@echo off
rem Otevre backtester v Google Chrome (kdyz Chrome neni, tak ve vychozim prohlizeci)
set "CHROME=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not exist "%CHROME%" set "CHROME=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not exist "%CHROME%" set "CHROME=%LocalAppData%\Google\Chrome\Application\chrome.exe"
if exist "%CHROME%" (
  start "" "%CHROME%" "file:///%~dp0index.html"
) else (
  start "" "%~dp0index.html"
)
