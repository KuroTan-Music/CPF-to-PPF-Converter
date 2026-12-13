@echo off
setlocal
set "SCRIPT=%~dp0app\main.ps1"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File "%SCRIPT%"
if errorlevel 1 pause
