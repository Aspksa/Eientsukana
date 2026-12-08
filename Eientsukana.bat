@echo off
setlocal DisableDelayedExpansion
set "database=%~dp0Eientsukana.db"

py -3 -c "import sqlite3.__main__" >nul 2>&1
if not errorlevel 1 (
    set "python_command=py -3"
    goto open_database
)

python -c "import sqlite3.__main__" >nul 2>&1
if not errorlevel 1 (
    set "python_command=python"
    goto open_database
)

chcp 65001 >nul
echo Для запуска Eientsukana установите Python 3.12 или новее. 1>&2
pause
exit /b 1

:open_database
if not exist "%database%" (
    %python_command% -m sqlite3 "%database%" "PRAGMA user_version = 1;"
    if errorlevel 1 exit /b 1
)

%python_command% -m sqlite3 "%database%"
exit /b %errorlevel%
