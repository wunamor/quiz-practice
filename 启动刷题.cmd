@echo off
chcp 65001 >nul
setlocal
set "SERVER=%~dp0_工具\quiz_server.py"
set "BUNDLED=C:\Users\Study\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\pythonw.exe"

if exist "%BUNDLED%" (
  start "" "%BUNDLED%" "%SERVER%" --open
  exit /b 0
)
where pythonw >nul 2>nul
if %errorlevel%==0 (
  start "" pythonw "%SERVER%" --open
  exit /b 0
)
where python >nul 2>nul
if %errorlevel%==0 (
  start "" /min python "%SERVER%" --open
  exit /b 0
)
echo 没找到 Python，请先安装 Python 3.8 或更高版本。
pause
