@echo off
rem RMake USB kit - Windows launcher. Double-click for a menu, or: RMake-Windows.cmd check C:\path\to\project
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0rmake-windows.ps1" %*
set RC=%ERRORLEVEL%
if "%~1"=="" pause
exit /b %RC%
