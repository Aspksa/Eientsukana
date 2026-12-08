@echo off
setlocal DisableDelayedExpansion
where py.exe >nul 2>&1
if errorlevel 1 goto python
py -3 "%~dp0web\server.py"
goto done

:python
python "%~dp0web\server.py"

:done
if not errorlevel 1 exit /b 0
pause
exit /b 1
