@echo off
setlocal
cd /d "%~dp0\.."
where node >nul 2>&1 || (echo Node.js 22 is required. & pause & exit /b 1)
node scripts\agency-chatgpt.mjs --session owner --confirm-plan-only
set "RESULT=%ERRORLEVEL%"
echo Worker session ended. Check Headquarters before restarting.
pause
exit /b %RESULT%
