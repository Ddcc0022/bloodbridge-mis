@echo off
title BloodBridge MIS + Mobile HTTPS Tunnel
cd /d "%~dp0"
echo ========================================================
echo   1. Khoi dong BloodBridge MIS Server (localhost:3456)
echo   2. Mo duong ham HTTPS mien phi de dien thoai dung GPS & Push
echo ========================================================
start "BloodBridge Server" cmd /c "node server.js"
timeout /t 2 /nobreak >nul
echo.
echo Dang tao link HTTPS cong khai qua localhost.run (SSH)...
echo Hay copy link https://... hien ra ben duoi va dan vao nut
echo "Tai ve Dien thoai" tren giao dien web de lay ma QR!
echo.
ssh -o StrictHostKeyChecking=no -R 80:localhost:3456 nokey@localhost.run
pause
