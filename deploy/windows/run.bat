@echo off
title PolarTrade (simulation)
set ACTION=%1
if "%ACTION%"=="" set ACTION=start
if "%ACTION%"=="trading" title Bot de trading (demo)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1" %ACTION%
if not exist "%~dp0start.ps1" echo Un fichier du bot manque. Relance l'installation : elle repare le bot et garde tes reglages.
echo.
pause
