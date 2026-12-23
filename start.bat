@echo off
setlocal
title Source Offensive 2.0 - Dedicated Server (5v5)

cd /d "%~dp0"

set "SRV=cssods_win64.exe"
if not exist "%SRV%" set "SRV=cssods_win32.exe"
if not exist "%SRV%" (
    echo.
    echo [ERROR] cssods_win64.exe / cssods_win32.exe not found.
    echo         Put start.bat into the Counter-Strike Source folder.
    echo.
    pause
    exit /b 1
)

set "PORT=27015"
set "MAXPLAYERS=10"
set "STARTMAP=de_dust2_go"
set "GAMETYPE=0"
set "GAMEMODE=1"

cls
echo ============================================================
echo   Source Offensive 2.0 - Dedicated Server
echo   Mode: Competitive 5v5  ^|  Port: %PORT%  ^|  Map: %STARTMAP%
echo ------------------------------------------------------------
echo   Your IPv4 address(es):
for /f "tokens=2 delims=:" %%A in ('ipconfig ^| findstr /c:"IPv4"') do echo      %%A
echo ------------------------------------------------------------
echo   Friends connect with:   connect ^<IP^>:%PORT%
echo   RCON password: see csso\cfg\server.cfg
echo ============================================================
echo.

:restart
"%SRV%" -game csso -insecure -console -norestart +hostport %PORT% +maxplayers %MAXPLAYERS% +game_type %GAMETYPE% +game_mode %GAMEMODE% +map %STARTMAP% +sv_lan 1

echo.
echo [!] Server stopped (code %errorlevel%). Restarting in 10 seconds...
echo     Press Ctrl+C to abort.
timeout /t 10 /nobreak >nul
goto restart
