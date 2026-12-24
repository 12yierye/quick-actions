@echo off
rem DSH offline uninstaller wrapper for dsh-quick-actions.
rem ASCII only: status text comes from install.ps1 (UTF-8).
chcp 65001 >nul
setlocal EnableExtensions
title DSH uninstaller - dsh-quick-actions
set "PLUGIN=dsh-quick-actions"
set "SCRIPT=%~dp0install.ps1"
set "TARGET=%~1"
set "SCRIPTED=0"
if not "%TARGET%"=="" set "SCRIPTED=1"
if "%SCRIPTED%"=="1" goto normalize

:menu
echo.
echo ============================================================
echo  DSH - %PLUGIN% - Offline uninstaller
echo ============================================================
echo   D = DSH Desktop client profile
echo   W = Web server profile (npx @deepseek-ai/dsh web)
echo   B = Both (Desktop + Web)
echo   A = Auto (Desktop when present, otherwise Web)
echo   N = Cancel
echo.
choice /c DWABN /n /m "Select target [D/W/B/A/N]: "
if errorlevel 5 goto cancel
if errorlevel 4 set "TARGET=auto" & goto normalize
if errorlevel 3 set "TARGET=both" & goto normalize
if errorlevel 2 set "TARGET=web" & goto normalize
set "TARGET=desktop"
goto normalize

:cancel
echo.
echo Cancelled.
pause
exit /b 0

:normalize
if /i "%TARGET%"=="d" set "TARGET=desktop"
if /i "%TARGET%"=="desktop" goto run
if /i "%TARGET%"=="w" set "TARGET=web"
if /i "%TARGET%"=="web" goto run
if /i "%TARGET%"=="b" set "TARGET=both"
if /i "%TARGET%"=="both" goto run
if /i "%TARGET%"=="a" set "TARGET=auto"
if /i "%TARGET%"=="auto" goto run
echo.
echo Unknown target: %TARGET%
echo Use D / W / B / A (or desktop / web / both / auto).
pause
exit /b 1

:run
if not exist "%SCRIPT%" (
  echo.
  echo Missing install.ps1 next to this file: "%SCRIPT%"
  pause
  exit /b 1
)
echo.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%" -Uninstall -Target %TARGET%
set "RC=%ERRORLEVEL%"
echo.
if not "%RC%"=="0" echo Uninstaller finished with exit code %RC%.
if "%SCRIPTED%"=="1" exit /b %RC%
pause
exit /b %RC%
