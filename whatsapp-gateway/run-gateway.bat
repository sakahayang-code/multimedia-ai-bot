@echo off
title Multimediatama WhatsApp Gateway
color 0A

echo =======================================================
echo    MULTIMEDIATAMA AI BOT - WHATSAPP GATEWAY (BAILEYS)
echo =======================================================
echo.

:: 1. Cek apakah Node.js sudah terpasang
where node >nul 2>nul
if %ERRORLEVEL% NEQ 0 (
    color 0C
    echo [ERROR] Node.js belum terinstall di komputer ini!
    echo Silakan unduh dan install Node.js (LTS version) dari:
    echo https://nodejs.org/
    echo.
    pause
    exit /b
)

echo [OK] Node.js terdeteksi:
node -v
echo.

:: 2. Masuk ke folder script jika dijalankan dari luar
cd /d "%~dp0"

:: 3. Buat file .env jika belum ada
if not exist ".env" (
    echo [INFO] Menyiapkan file konfigurasi .env...
    copy ".env.example" ".env" >nul
    echo [OK] File .env berhasil dibuat dari template.
)

:: 4. Install dependencies jika folder node_modules belum ada
if not exist "node_modules\" (
    echo [INFO] Menginstall dependencies (pertama kali)... Mohon tunggu...
    call npm install
    if %ERRORLEVEL% NEQ 0 (
        color 0C
        echo [ERROR] Gagal menginstall dependencies. Periksa koneksi internet Anda.
        pause
        exit /b
    )
)

echo.
echo =======================================================
echo  Menjalankan WhatsApp Gateway di Port 3000...
echo  (Tekan Ctrl + C untuk menghentikan server)
echo =======================================================
echo.

call npm start

if %ERRORLEVEL% NEQ 0 (
    echo.
    echo [INFO] Server terhenti dengan error.
    pause
)
