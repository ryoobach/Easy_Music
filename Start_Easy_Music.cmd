@echo off
title Easy Music
rem Run the local HTTP server without leaving a console window open.
start "" powershell.exe -NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0start-easy-music.ps1"
exit /b 0
