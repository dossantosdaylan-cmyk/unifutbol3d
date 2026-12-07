@echo off
chcp 65001 >nul
cd /d "%~dp0"
title UNIFUTBOL 3D
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [ERROR] Falta Node.js. Instalalo desde https://nodejs.org ^(version LTS, siguiente-siguiente^) y volve a abrir este archivo.
  echo.
  pause
  exit /b 1
)
start "" "http://localhost:3000/juego.html?sala=LOCAL"
start "" "http://localhost:3000/control.html?sala=LOCAL"
node server\server.js
echo.
pause
