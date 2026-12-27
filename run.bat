@echo off
title WILD & FAST - 3D Desert Rally Racing
cd /d "%~dp0"

echo ============================================
echo    WILD ^& FAST - 3D Desert Rally Racing
echo ============================================
echo.

where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERROR] Node.js is not installed or not in PATH.
    echo Please install Node.js from https://nodejs.org/ and try again.
    pause
    exit /b 1
)

if not exist "node_modules" (
    echo Installing dependencies...
    call npm install
    if %errorlevel% neq 0 (
        echo [ERROR] npm install failed.
        pause
        exit /b 1
    )
)

echo Starting game server and opening your browser...
echo (Keep this window open while playing; press Ctrl+C to stop.)
echo.

call npx vite --open

pause
