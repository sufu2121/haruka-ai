@echo off
chcp 65001 >nul
title ことば - 일본어 AI 회화 서버
cd /d "%~dp0"
echo.
echo  ことば 서버를 시작합니다... (이 창을 닫으면 서버가 꺼집니다)
echo.
start "" http://localhost:3456
deno run --allow-net --allow-read --allow-write --allow-env server.js
pause
