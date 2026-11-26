@echo off
title Multimediatama AI Bot - Local Worker
color 0B

echo =======================================================
echo    MULTIMEDIATAMA AI BOT - LOCAL WORKER (WRANGLER)
echo =======================================================
echo.

where node >nul 2>nul
if %ERRORLEVEL% NEQ 0 (
    color 0C
    echo [ERROR] Node.js belum terinstall di komputer ini!
    echo Unduh dari: https://nodejs.org/
    echo.
    pause
    exit /b
)

cd /d "%~dp0"

if not exist "node_modules\" (
    echo [INFO] Menginstall dependencies...
    call npm install
)

echo.
echo =======================================================
echo  Menjalankan Cloudflare Worker di Komputer Lokal...
echo  (Tekan 'b' untuk buka browser, 'x' untuk keluar)
echo =======================================================
echo.

call npm run dev

pause
