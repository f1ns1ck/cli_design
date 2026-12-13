@echo off
setlocal
pushd "%~dp0" || exit /b 1
node scripts\install.mjs
if errorlevel 1 (
  echo Installation failed. See docs\windows.md
  pause
  exit /b 1
)
echo Installed. Open a new Codex chat and ask for AI Design Canvas.
popd
pause
