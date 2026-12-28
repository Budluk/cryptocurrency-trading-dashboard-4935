@echo off
setlocal
set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not exist "%CSC%" (
  echo csc.exe do .NET Framework 4 nao encontrado.
  exit /b 1
)
if not exist "%~dp0bin" mkdir "%~dp0bin"
"%CSC%" /nologo /target:exe /out:"%~dp0bin\bridge.exe" /r:System.Web.Extensions.dll /r:System.Core.dll "%~dp0Bridge.cs" "%~dp0ProfitDll.cs"
if errorlevel 1 (
  echo Falha ao compilar o bridge.
  exit /b 1
)
echo Bridge compilado em "%~dp0bin\bridge.exe"
endlocal
