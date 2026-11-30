@echo off
setlocal
set "PYTHONPATH=%~dp0..\lib\python;%PYTHONPATH%"
set "PYTHONDONTWRITEBYTECODE=1"
if "%TCS_PYTHON%"=="" (set "TCS_PYTHON=python")
"%TCS_PYTHON%" -m tcs_sdk %*
exit /b %ERRORLEVEL%
