@echo off
rem Delayed expansion stays off: it would drop every "!" of a folder name.
setlocal EnableExtensions DisableDelayedExpansion

:: ============================================================================
rem MotionSmith LensArt for Adobe Photoshop - ComfyUI Backend Setup
:: ============================================================================
:: Installs ComfyUI, or uses the one you have, and adds what the plugin needs:
::   - motionsmith_ps          from motionsmith_ps-<version>.zip next to this file
::   - comfyui_controlnet_aux  depth and line maps for SDXL ControlNet
:: Run with --help for the options.
:: ============================================================================

set "SCRIPT_DIR=%~dp0"
set "TARGET_DIR="
set "CUDA_TAG=auto"
set "MINIMAL=0"
set "DO_UPDATE=0"
set "AUTO_YES=0"

:parse_args
if "%~1"=="" goto :args_done
if /I "%~1"=="--help" goto :show_help
if /I "%~1"=="-h" goto :show_help
if /I "%~1"=="--dir" (
    if "%~2"=="" (
        echo [ERROR] --dir requires a folder path.
        exit /b 1
    )
    set "TARGET_DIR=%~2"
    shift
    shift
    goto :parse_args
)
if /I "%~1"=="--cuda" (
    if "%~2"=="" (
        echo [ERROR] --cuda requires auto, cu126, cu128, cu130, or cpu.
        exit /b 1
    )
    set "CUDA_TAG=%~2"
    shift
    shift
    goto :parse_args
)
if /I "%~1"=="--minimal" (
    set "MINIMAL=1"
    shift
    goto :parse_args
)
if /I "%~1"=="--update" (
    set "DO_UPDATE=1"
    shift
    goto :parse_args
)
if /I "%~1"=="--yes" (
    set "AUTO_YES=1"
    shift
    goto :parse_args
)
if /I "%~1"=="-y" (
    set "AUTO_YES=1"
    shift
    goto :parse_args
)
echo [ERROR] Unknown option: %~1
echo Run "%~nx0 --help" for usage.
exit /b 1

:show_help
echo MotionSmith LensArt for Photoshop - ComfyUI Backend Setup
echo.
echo Usage: %~nx0 [options]
echo   --dir ^<path^>      ComfyUI folder to use or create ^(default: ComfyUI next to this file^)
echo   --cuda ^<tag^>      PyTorch build: auto ^(default, by graphics card^), cu126, cu128, cu130, or cpu
echo   --minimal         Skip comfyui_controlnet_aux ^(SDXL ControlNet will not work^)
echo   --update          Update ComfyUI and comfyui_controlnet_aux with git pull
echo   --yes, -y         No questions and no pause at the end
echo   --help, -h        Show this help message
exit /b 0

:args_done
set "CUDA_OK="
for %%T in (auto cu126 cu128 cu130 cpu) do if /I "%CUDA_TAG%"=="%%T" set "CUDA_OK=1"
if not defined CUDA_OK (
    echo [ERROR] Unknown --cuda value: "%CUDA_TAG%". Use auto, cu126, cu128, cu130, or cpu.
    exit /b 1
)
call :main
set "RESULT=%errorlevel%"
if "%AUTO_YES%"=="0" (
    echo.
    pause
)
exit /b %RESULT%

:: ----------------------------------------------------------------------------
:main
set "PROBLEMS="
echo ============================================================================
echo  MotionSmith LensArt for Photoshop - ComfyUI Backend Setup
echo ============================================================================

if not defined TARGET_DIR if exist "%SCRIPT_DIR%main.py" set "TARGET_DIR=%SCRIPT_DIR%."
if not defined TARGET_DIR if exist "%SCRIPT_DIR%ComfyUI\main.py" set "TARGET_DIR=%SCRIPT_DIR%ComfyUI"
if not defined TARGET_DIR if "%AUTO_YES%"=="0" (
    echo  If you already have ComfyUI, enter its folder.
    echo  Press Enter to install a new one next to this file.
    set /p "TARGET_DIR=ComfyUI folder: "
)
if defined TARGET_DIR set "TARGET_DIR=%TARGET_DIR:"=%"
if not defined TARGET_DIR set "TARGET_DIR=%SCRIPT_DIR%ComfyUI"
rem Full path without a trailing backslash: the launcher runs from another folder.
for %%I in ("%TARGET_DIR%\.") do set "TARGET_DIR=%%~fI"
rem The folder of the portable build is accepted too.
if exist "%TARGET_DIR%\ComfyUI\main.py" set "TARGET_DIR=%TARGET_DIR%\ComfyUI"

rem A folder with other files in it cannot become a new ComfyUI.
if exist "%TARGET_DIR%\main.py" goto :target_ok
dir /A /B "%TARGET_DIR%" 2>nul | findstr "^" >nul
if errorlevel 1 goto :target_ok
echo [ERROR] "%TARGET_DIR%" is not empty and has no ComfyUI in it.
echo         Enter the folder that contains main.py, or an empty folder.
exit /b 1
:target_ok

call :find_package
if not defined PACKAGE if not exist "%TARGET_DIR%\custom_nodes\motionsmith_ps\__init__.py" (
    echo [ERROR] motionsmith_ps-^<version^>.zip is not next to this file.
    echo         Extract the whole downloaded .zip first, then run this file from that folder.
    exit /b 1
)

if /I "%CUDA_TAG%"=="auto" call :detect_cuda
echo  ComfyUI folder  : "%TARGET_DIR%"
if exist "%TARGET_DIR%\main.py" (echo  Mode            : use the existing ComfyUI) else echo  Mode            : new installation, several GB
echo  PyTorch build   : %CUDA_TAG% ^(only if PyTorch is missing^)
echo ============================================================================
echo  Close ComfyUI before you continue.
echo.
set "CONFIRM="
if "%AUTO_YES%"=="0" set /p "CONFIRM=Proceed? [Y/n]: "
if /I "%CONFIRM%"=="n" (
    echo Cancelled.
    exit /b 0
)

:: 1. ComfyUI
where git >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Git was not found. Install it from https://git-scm.com/download/win
    echo         and run this file again.
    exit /b 1
)
call :find_python
if errorlevel 1 exit /b 1

echo.
echo [1/5] ComfyUI
if exist "%TARGET_DIR%\main.py" goto :have_comfy
git clone https://github.com/Comfy-Org/ComfyUI.git "%TARGET_DIR%"
if errorlevel 1 (
    echo [ERROR] ComfyUI could not be downloaded.
    exit /b 1
)
goto :comfy_ok
:have_comfy
echo       Found.
if "%DO_UPDATE%"=="1" (
    git -C "%TARGET_DIR%" pull --ff-only
    if errorlevel 1 call :problem "ComfyUI could not be updated"
)
:comfy_ok

:: 2. Python environment, PyTorch, ComfyUI requirements
echo.
echo [2/5] Python packages
if defined PY_EXE goto :have_env
set "PY_EXE=%TARGET_DIR%\.venv\Scripts\python.exe"
%SYS_PY% -m venv "%TARGET_DIR%\.venv"
if errorlevel 1 (
    echo [ERROR] The Python environment could not be created.
    exit /b 1
)
:have_env
echo       Python: "%PY_EXE%"

rem Only --index-url: with --extra-index-url pip prefers PyPI's newer build, which is CPU-only on Windows.
rem A CPU-only PyTorch left by an earlier run is replaced when a CUDA build is wanted.
"%PY_EXE%" -c "import sys, torch, torchvision, torchaudio; sys.exit(0 if '%CUDA_TAG%'.lower() == 'cpu' or torch.version.cuda else 1)" >nul 2>&1
if not errorlevel 1 goto :torch_ok
"%PY_EXE%" -m pip install --force-reinstall torch torchvision torchaudio --index-url "https://download.pytorch.org/whl/%CUDA_TAG%"
if errorlevel 1 (
    echo [ERROR] PyTorch could not be installed. Check the connection, the free disk space and --cuda.
    exit /b 1
)
:torch_ok
"%PY_EXE%" -m pip install -r "%TARGET_DIR%\requirements.txt"
if errorlevel 1 (
    echo [ERROR] The ComfyUI requirements could not be installed.
    exit /b 1
)

:: 3. Custom nodes
echo.
echo [3/5] Custom nodes
set "NODES=%TARGET_DIR%\custom_nodes"
if not exist "%NODES%" mkdir "%NODES%"
if "%MINIMAL%"=="0" call :install_aux
call :install_package

rem Only when cv2 is missing: a second OpenCV package would overwrite the one other nodes use.
"%PY_EXE%" -c "import cv2" >nul 2>&1
if not errorlevel 1 goto :cv_ok
"%PY_EXE%" -m pip install opencv-python-headless
if errorlevel 1 call :problem "OpenCV could not be installed"
:cv_ok

:: 4. Launcher
echo.
echo [4/5] Launcher
set "LAUNCHER=%TARGET_DIR%\run_comfyui_lensart.bat"
(
    echo @echo off
    echo cd /d "%%~dp0"
    echo rem With another ComfyUI on this port the panel would connect to that one.
    echo if not "%%~1"=="" goto start
    echo netstat -an -p TCP ^| findstr /R /C:":8188  *0\.0\.0\.0:0 " ^>nul
    echo if errorlevel 1 goto start
    echo echo Port 8188 is in use, probably by a ComfyUI that is already open.
    echo echo Close its window and run this file again.
    echo pause
    echo exit /b 1
    echo :start
    echo "%PY_EXE%" -s main.py --listen 127.0.0.1 --port 8188 %%*
    echo pause
) > "%LAUNCHER%"
echo       "%LAUNCHER%"
rem The panel's Start ComfyUI button opens motionsmithcomfyui://start. Web pages can open it too, so
rem the address itself (%%1) is never passed on.
set "URL_KEY=HKCU\Software\Classes\motionsmithcomfyui"
reg add "%URL_KEY%" /ve /d "URL:MotionSmith ComfyUI" /f >nul && reg add "%URL_KEY%" /v "URL Protocol" /d "" /f >nul && reg add "%URL_KEY%\shell\open\command" /ve /d "\"%SystemRoot%\System32\cmd.exe\" /c \"\"%LAUNCHER%\"\"" /f >nul
if errorlevel 1 call :problem "The Start ComfyUI button of the panel could not be registered"

:: 5. Start ComfyUI once without the server
echo.
echo [5/5] Checking...
set "CHECK_LOG=%TEMP%\motionsmith_ps_setup_check.log"
set "CPU_ARG="
if /I "%CUDA_TAG%"=="cpu" set "CPU_ARG=--cpu"
pushd "%TARGET_DIR%"
"%PY_EXE%" -s main.py --quick-test-for-ci --database-url "sqlite:///:memory:" %CPU_ARG% > "%CHECK_LOG%" 2>&1
if errorlevel 1 call :problem "ComfyUI does not start, see %CHECK_LOG%"
popd
findstr /C:"IMPORT FAILED" "%CHECK_LOG%" | findstr /I "motionsmith_ps comfyui_controlnet_aux" >nul
if not errorlevel 1 call :problem "A custom node does not load, see %CHECK_LOG%"
if /I "%CUDA_TAG%"=="cpu" goto :gpu_ok
"%PY_EXE%" -c "import sys, torch; sys.exit(0 if torch.cuda.is_available() and torch.zeros(1).cuda().add(1).item() == 1 else 1)" >nul 2>&1
if errorlevel 1 call :problem "PyTorch cannot use the graphics card, update the NVIDIA driver or try another --cuda value"
:gpu_ok

echo.
echo ============================================================================
if defined PROBLEMS (
    echo  Setup finished WITH PROBLEMS:
    echo    "%PROBLEMS%"
    echo  Fix them and run this file again.
) else (
    echo  Setup finished.
)
netstat -an -p TCP | findstr /R /C:":8188  *0\.0\.0\.0:0 " >nul
if not errorlevel 1 echo  ComfyUI is still open. Close its window, the panel works only after a restart.
echo ============================================================================
echo  Next steps:
echo    1. Run MotionSmith_Photoshop-download_models.bat to get the models.
echo    2. Close Photoshop and run MotionSmith_Photoshop-install_plugin.bat to install the panel.
echo    3. In Photoshop, open Plugins ^> MotionSmith LensArt and press Start ComfyUI.
echo       Or start it yourself: "%LAUNCHER%"
echo ============================================================================
if defined PROBLEMS exit /b 2
exit /b 0

:: ----------------------------------------------------------------------------
:: Sets PY_EXE to the Python of an existing ComfyUI, or SYS_PY for a new environment.
:find_python
set "PY_EXE="
for %%P in ("%TARGET_DIR%\..\python_embeded\python.exe" "%TARGET_DIR%\.venv\Scripts\python.exe" "%TARGET_DIR%\venv\Scripts\python.exe") do if not defined PY_EXE if exist "%%~fP" set "PY_EXE=%%~fP"
if defined PY_EXE exit /b 0
set "SYS_PY="
for %%P in ("py -3.12" "py -3.13" "py -3.11" "python") do if not defined SYS_PY (
    %%~P -c "import sys; sys.exit(0 if (3, 11) <= sys.version_info[:2] <= (3, 13) and sys.maxsize > 2**32 else 1)" >nul 2>&1 && set "SYS_PY=%%~P"
)
if defined SYS_PY exit /b 0
echo [ERROR] 64-bit Python 3.12 was not found. Install it from
echo         https://www.python.org/downloads/windows/ and run this file again.
exit /b 1

:: ----------------------------------------------------------------------------
:detect_cuda
set "GPU_NAME="
set "GPU_DRIVER="
for /f "usebackq tokens=1,2 delims=," %%A in (`nvidia-smi --query-gpu^=name^,driver_version --format^=csv^,noheader 2^>nul`) do if not defined GPU_NAME (
    set "GPU_NAME=%%A"
    for /f "tokens=1 delims=. " %%M in ("%%B") do set "GPU_DRIVER=%%M"
)
if not defined GPU_DRIVER (
    echo [WARN] No NVIDIA graphics card or driver found: using the CPU build of PyTorch, which is very slow.
    set "CUDA_TAG=cpu"
    goto :eof
)
echo  Graphics card   : %GPU_NAME% ^(driver %GPU_DRIVER%^)
set "CUDA_TAG=cu126"
echo "%GPU_NAME%" | findstr /I /C:"RTX" /C:"GTX 16" >nul
if errorlevel 1 goto :eof
set "CUDA_TAG=cu130"
if %GPU_DRIVER% LSS 580 set "CUDA_TAG=cu128"
goto :eof

:: ----------------------------------------------------------------------------
:install_aux
set "AUX=%NODES%\comfyui_controlnet_aux"
if exist "%AUX%\" goto :aux_there
git clone --depth 1 https://github.com/Fannovel16/comfyui_controlnet_aux.git "%AUX%"
if errorlevel 1 (
    call :problem "comfyui_controlnet_aux was not downloaded"
    goto :eof
)
goto :aux_requirements
:aux_there
echo       comfyui_controlnet_aux found.
if "%DO_UPDATE%"=="1" (
    git -C "%AUX%" pull --ff-only
    if errorlevel 1 call :problem "comfyui_controlnet_aux could not be updated"
)
:aux_requirements
"%PY_EXE%" -m pip install -r "%AUX%\requirements.txt"
if errorlevel 1 call :problem "comfyui_controlnet_aux requirements failed"
goto :eof

:: ----------------------------------------------------------------------------
:find_package
set "PACKAGE="
for /f "delims=" %%F in ('dir /B /A-D /O:D "%SCRIPT_DIR%motionsmith_ps-*.zip" 2^>nul') do set "PACKAGE=%SCRIPT_DIR%%%F"
goto :eof

:: ----------------------------------------------------------------------------
:install_package
if not defined PACKAGE (
    echo       motionsmith_ps found, no new .zip next to this file.
    goto :eof
)
rem A linked folder belongs to a development copy and is left alone.
dir /AL /B "%NODES%" 2>nul | findstr /I /X "motionsmith_ps" >nul
if errorlevel 1 goto :extract_package
if exist "%NODES%\motionsmith_ps\__init__.py" (
    echo       motionsmith_ps is a link, nothing changed.
    goto :eof
)
rem The linked folder is gone. rmdir without /S removes only the link.
echo       motionsmith_ps is a broken link, replacing it.
rmdir "%NODES%\motionsmith_ps"
:extract_package
echo       Installing "%PACKAGE%"
"%SystemRoot%\System32\tar.exe" -xf "%PACKAGE%" -C "%NODES%"
if errorlevel 1 call :problem "motionsmith_ps could not be extracted"
if not exist "%NODES%\motionsmith_ps\__init__.py" call :problem "motionsmith_ps is incomplete"
goto :eof

:: ----------------------------------------------------------------------------
:problem
if defined PROBLEMS (set "PROBLEMS=%PROBLEMS%; %~1") else set "PROBLEMS=%~1"
goto :eof
