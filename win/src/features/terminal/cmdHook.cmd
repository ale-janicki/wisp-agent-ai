@echo off
if /i "%~1"=="C" goto start
<nul set /p "=@ESC@]6973;%WISP_MARK_NONCE%;D;%ERRORLEVEL%@ESC@\"
exit /b 0
:start
<nul set /p "=@ESC@]6973;%WISP_MARK_NONCE%;cmd=%~2@ESC@\@ESC@]6973;%WISP_MARK_NONCE%;C@ESC@\"
exit /b 0
