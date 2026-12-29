@echo off
setlocal
cd /d "%~dp0"

set "VENV_PY=%~dp0.venv\Scripts\python.exe"
set "LOCAL_PY=%~dp0..\Python314\python.exe"

if exist "%VENV_PY%" (
    "%VENV_PY%" run.py
) else if exist "%LOCAL_PY%" (
    echo Virtual environment not found. Running with local Python314...
    "%LOCAL_PY%" run.py
) else (
    echo Local Python not found. Falling back to system python...
    python run.py
)

if errorlevel 1 (
    echo.
    echo Server exited with an error. Check the output above.
    pause
)
