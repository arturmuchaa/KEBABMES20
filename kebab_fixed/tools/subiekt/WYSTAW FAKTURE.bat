@echo off
title PROTRIMA - Subiekt
set PS=%SystemRoot%\SysWOW64\WindowsPowerShell\v1.0\powershell.exe
if not exist "%PS%" set PS=powershell.exe
"%PS%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0faktury.ps1" -Reczna
pause
