@echo off
setlocal
cd /d "%~dp0"
curl.exe -fL --max-time 45 "https://raw.githubusercontent.com/richardfinardi/columbia/main/travar/INSTALAR_TRAVA_M14.ps1?v=20261215-guard3" -o "%TEMP%\INSTALAR_TRAVA_M14.ps1"
if errorlevel 1 goto erro
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%TEMP%\INSTALAR_TRAVA_M14.ps1" -PastaApi "C:\api-dados"
if errorlevel 1 goto erro
del "%TEMP%\INSTALAR_TRAVA_M14.ps1" >nul 2>&1
pause
exit /b 0
:erro
echo Falha na instalacao. Confira a mensagem acima.
pause
exit /b 1
