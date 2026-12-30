@echo off
setlocal
cd /d "%~dp0"
where.exe node.exe >nul 2>&1
if errorlevel 1 (
  echo DuckyTwister needs Node.js 24 LTS. See README.md.
  pause
  exit /b 1
)
if not exist "local-web\index.html" if not exist "output\local-web\index.html" if not exist "dist\index.html" (
  echo Missing local preview. Run npm ci and npm run build:local before starting.
  pause
  exit /b 1
)
if not exist "server\node_modules\sharp\package.json" goto restore
if not exist "server\node_modules\ws\package.json" goto restore
if not exist "server\node_modules\nodemailer\package.json" goto restore
if not exist "server\node_modules\pinyin-pro\package.json" goto restore
if not exist "server\node_modules\mediabunny\package.json" goto restore
goto serve
:restore
call npm.cmd ci --prefix server --omit=dev --no-audit --no-fund
if errorlevel 1 (
  pause
  exit /b 1
)
:serve
node.exe ops\local.mjs
if errorlevel 1 pause
