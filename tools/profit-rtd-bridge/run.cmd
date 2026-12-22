@echo off
setlocal
if not exist "%~dp0bin\bridge.exe" (
  call "%~dp0build.cmd" || exit /b 1
)
"%~dp0bin\bridge.exe" %*
endlocal
