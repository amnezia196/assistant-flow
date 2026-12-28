@echo off
setlocal
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-windows.ps1" %*
set "AF_INSTALL_EXIT=%ERRORLEVEL%"
echo.
pause
exit /b %AF_INSTALL_EXIT%
