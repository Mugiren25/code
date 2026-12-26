@echo off
title PolarTrade (simulation)
set ACTION=%1
if "%ACTION%"=="" set ACTION=start
if "%ACTION%"=="trading" title Bot de trading (demo)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1" %ACTION%
echo.
pause
