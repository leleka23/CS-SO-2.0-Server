@echo off
chcp 65001 >nul
title CS:SO 2.0 - Server Panel
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Node.js не найден. Установите Node.js 18+ с https://nodejs.org
  echo.
  pause
  exit /b 1
)
node "panel\server.js" --open
if errorlevel 1 (
  echo.
  echo  Панель завершилась с ошибкой. Проверьте сообщения выше.
  pause
)
