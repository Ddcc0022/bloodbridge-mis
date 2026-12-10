@echo off
title BloodBridge MIS Server
cd /d "%~dp0"
echo ========================================================
echo   Dang khoi dong BloodBridge MIS Server (cong 3456)...
echo   Mo trinh duyet tai: http://localhost:3456
echo ========================================================
start "" "http://localhost:3456"
node server.js
pause
