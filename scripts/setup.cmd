@echo off
setlocal
rem Launched from pwsh 7, Windows PowerShell inherits its module path and loses Get-FileHash and friends.
set "PSModulePath="
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1" %*
