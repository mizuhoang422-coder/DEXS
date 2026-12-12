@echo off
chcp 65001 >nul
cd /d "%~dp0"
title DEXS - stop
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Stop.ps1"
ping -n 3 127.0.0.1 >nul
exit /b
