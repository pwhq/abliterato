@echo off
setlocal
if not defined ABIMG_HOME set "ABIMG_HOME=%~dp0"
set HF_HUB_OFFLINE=1
set TRANSFORMERS_OFFLINE=1
set HF_DATASETS_OFFLINE=1
set HF_HUB_DISABLE_TELEMETRY=1
set DO_NOT_TRACK=1
if /i "%~1"=="gui" (
  if exist "%~dp0app\dist\Abliterato-win32-x64\Abliterato.exe" (
    start "" "%~dp0app\dist\Abliterato-win32-x64\Abliterato.exe"
    exit /b 0
  )
  if exist "%~dp0node_modules\electron\dist\electron.exe" (
    start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0app"
    exit /b 0
  )
  echo error: Install workspace dependencies or build the desktop app. 1>&2
  exit /b 1
)
if not exist "%~dp0app\vendor\portable\win32-x64\abimg.exe" (
  echo error: Build the portable engine first. See docs/release.md. 1>&2
  exit /b 1
)
"%~dp0app\vendor\portable\win32-x64\abimg.exe" %*
exit /b %ERRORLEVEL%
