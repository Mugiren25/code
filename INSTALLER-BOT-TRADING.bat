@echo off
title Installation du bot de trading (demo)
if not exist "%~dp0deploy\windows\install.ps1" (
  echo.
  echo Le zip n'est pas extrait.
  echo Fais un clic droit sur Bot-de-trading.zip, puis "Extraire tout",
  echo et relance ce fichier depuis le dossier extrait.
  echo.
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0deploy\windows\install.ps1" -Trading
echo.
pause
