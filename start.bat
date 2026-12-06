@echo off
chcp 65001 >nul
cd /d "%~dp0"
node cli/menu.js %*
if errorlevel 1 (
  echo.
  echo Da xay ra loi khi chay menu. Nhan phim bat ky de dong...
  pause >nul
)
