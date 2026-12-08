@echo off
setlocal
cd /d C:\api-dados || exit /b 1
curl.exe -fLsS --max-time 60 "https://raw.githubusercontent.com/richardfinardi/columbia/main/backend/INSTALAR_SALES.ps1" -o INSTALAR_SALES.ps1
if errorlevel 1 exit /b 1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File ".\INSTALAR_SALES.ps1"
if errorlevel 1 exit /b 1
echo.
echo Reinicie a API pelo BAT habitual.
endlocal
