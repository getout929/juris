@echo off
REM Windows : double-clique sur ce fichier pour lancer juris.
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js nest pas installe : voir INSTALLATION.txt & pause & exit /b 1)
node server.mjs
pause
