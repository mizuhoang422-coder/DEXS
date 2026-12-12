@echo off
chcp 65001 >nul
cd /d "%~dp0"
title DEXS
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0launch.ps1"
if errorlevel 1 pause
exit /b
