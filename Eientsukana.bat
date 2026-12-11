@echo off
setlocal DisableDelayedExpansion

set "python_command=py.exe -3"
%python_command% -c "import sqlite3.__main__, sys; sys.exit(sys.version_info < (3, 12))" >nul 2>&1
if not errorlevel 1 goto launch

set "python_command=python.exe"
%python_command% -c "import sqlite3.__main__, sys; sys.exit(sys.version_info < (3, 12))" >nul 2>&1
if not errorlevel 1 goto launch

chcp 65001 >nul
echo Для запуска Eientsukana установите Python 3.12 или новее. 1>&2
pause
exit /b 1

:launch
if /i "%~1"=="/sqlite" goto open_database

%python_command% "%~dp0web\server.py"
set "result=%errorlevel%"
if not "%result%"=="0" pause
exit /b %result%

:open_database
set "database=%~dp0Eientsukana.db"
if not exist "%database%" (
    %python_command% -m sqlite3 "%database%" "PRAGMA user_version = 1;"
    if errorlevel 1 exit /b 1
)

%python_command% -m sqlite3 "%database%"
exit /b %errorlevel%
