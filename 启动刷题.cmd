@echo off
chcp 65001 >nul
setlocal
title 期末刷题本地服务
set "SERVER=%~dp0_工具\local_preview_server.mjs"

rem 启动本地预发布预览服务（Node）：显示本工作区未发布的新版 SPA 与本地题库，不连 MySQL。
where node >nul 2>nul
if not %errorlevel%==0 (
  echo 没找到 Node.js，请先安装 Node.js 18 或更高版本。
  pause
  exit /b 1
)

echo 正在启动期末刷题本地预览（当前工作区未发布版本），请稍候...
echo 启动后支持：[R] 快速重载题库  [B] 重建前端并重载  [S] 重启服务  [O] 打开浏览器  [Q] 退出
set "OPEN_FLAG=--open"
:run
if "%~1"=="" (
  node "%SERVER%" %OPEN_FLAG%
) else (
  node "%SERVER%" %*
)
set "RC=%ERRORLEVEL%"
if "%RC%"=="42" (
  echo.
  echo 正在重启本地预览服务（加载最新服务端脚本）...
  set "OPEN_FLAG="
  goto :run
)
if not "%RC%"=="0" (
  echo.
  echo 本地预览启动失败（退出码 %RC%）。
  pause
)
exit /b %RC%
