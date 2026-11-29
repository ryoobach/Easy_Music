@echo off
title Easy Music - Web
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-easy-music.ps1"
if errorlevel 1 pause
