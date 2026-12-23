@echo off
title Bot memecoin (simulation)
set ACTION=%1
if "%ACTION%"=="" set ACTION=start
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1" %ACTION%
echo.
pause
