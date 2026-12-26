@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install-aimem.ps1" -SourceAimem "%~dp0dist\aimem.mjs" -Client claude -Apply
if errorlevel 1 (
  echo.
  echo aimem installation failed. Review the error above.
) else (
  echo.
  echo aimem installation completed.
  echo Restart Claude Code ^(or close and reopen the Claude desktop app^) so the new hooks and MCP server load.
)
pause
