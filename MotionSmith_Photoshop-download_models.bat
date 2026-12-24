@echo off
rem Delayed expansion stays off: it would drop every "!" of a folder name.
setlocal EnableExtensions DisableDelayedExpansion

:: ============================================================================
rem MotionSmith LensArt for Adobe Photoshop - Model Downloader
:: ============================================================================
:: Downloads the models that the plugin's workflows use into ComfyUI\models,
:: with the exact folders and file names that the workflows expect.
:: No Hugging Face token or Civitai account is needed.
:: Run with --help for the options.
:: ============================================================================

set "SCRIPT_DIR=%~dp0"
set "TARGET="
set "DO_KLEIN=0"
set "DO_SDXL=0"
set "DO_ENHANCE=0"
set "PACK_SELECTED=0"
set "AUTO_YES=0"
set "DL_OK=0"
set "DL_SKIP=0"
set "DL_FAIL=0"
set "HF=https://huggingface.co"

:parse_args
if "%~1"=="" goto :args_done
if /I "%~1"=="--help" goto :show_help
if /I "%~1"=="-h" goto :show_help
if /I "%~1"=="--dir" (
    if "%~2"=="" (
        echo [ERROR] --dir requires a folder path.
        exit /b 1
    )
    set "TARGET=%~2"
    shift
    shift
    goto :parse_args
)
if /I "%~1"=="--klein" (
    set "DO_KLEIN=1"
    set "PACK_SELECTED=1"
    shift
    goto :parse_args
)
if /I "%~1"=="--sdxl" (
    set "DO_SDXL=1"
    set "PACK_SELECTED=1"
    shift
    goto :parse_args
)
if /I "%~1"=="--enhance" (
    set "DO_ENHANCE=1"
    set "PACK_SELECTED=1"
    shift
    goto :parse_args
)
if /I "%~1"=="--all" (
    set "DO_KLEIN=1"
    set "DO_SDXL=1"
    set "DO_ENHANCE=1"
    set "PACK_SELECTED=1"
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
echo MotionSmith LensArt for Photoshop - Model Downloader
echo.
echo Usage: %~nx0 [options]
echo   --dir ^<path^>    ComfyUI folder or models folder ^(default: ComfyUI next to this file^)
echo   --klein         FLUX.2 Klein 4B: fill, replace, img2img, txt2img, outpaint ^(16.1 GB^)
echo   --sdxl          RealVisXL V5.0 Lightning and ControlNet Union ^(9.5 GB^)
echo   --enhance       SeedVR2 Sharpen and Z-Image Turbo Add detail ^(16.8 GB, 8.7 GB after Klein^)
echo   --all           Everything above ^(34.3 GB^)
echo   --yes, -y       No questions and no pause at the end ^(Klein if no pack is named^)
echo   --help, -h      Show this help message
exit /b 0

:args_done
call :main
set "RESULT=%errorlevel%"
if "%AUTO_YES%"=="0" (
    echo.
    pause
)
exit /b %RESULT%

:: ----------------------------------------------------------------------------
:main
echo ============================================================================
echo  MotionSmith LensArt for Photoshop - Model Downloader
echo ============================================================================

where curl.exe >nul 2>&1
if errorlevel 1 (
    echo [ERROR] curl.exe was not found. Windows 10 and 11 include it.
    exit /b 1
)

if not defined TARGET if exist "%SCRIPT_DIR%main.py" set "TARGET=%SCRIPT_DIR%."
if not defined TARGET if exist "%SCRIPT_DIR%ComfyUI\main.py" set "TARGET=%SCRIPT_DIR%ComfyUI"
if not defined TARGET if "%AUTO_YES%"=="0" (
    echo ComfyUI was not found next to this file.
    set /p "TARGET=Path of your ComfyUI folder: "
)
if defined TARGET set "TARGET=%TARGET:"=%"
if not defined TARGET (
    echo [ERROR] ComfyUI was not found. Run the setup first, or use --dir.
    exit /b 1
)
for %%I in ("%TARGET%\.") do set "TARGET=%%~fI"

rem Accepts the ComfyUI folder, the folder of the portable build, or a models folder.
set "MODELS_DIR="
if exist "%TARGET%\ComfyUI\main.py" set "MODELS_DIR=%TARGET%\ComfyUI\models"
if exist "%TARGET%\main.py" set "MODELS_DIR=%TARGET%\models"
if not defined MODELS_DIR if exist "%TARGET%\checkpoints\" set "MODELS_DIR=%TARGET%"
if not defined MODELS_DIR (
    echo [ERROR] No ComfyUI or models folder at "%TARGET%".
    exit /b 1
)
echo  Models folder : "%MODELS_DIR%"
for /f "usebackq delims=" %%G in (`powershell -NoProfile -Command "[math]::Floor((New-Object IO.DriveInfo ([IO.Path]::GetPathRoot($env:MODELS_DIR))).AvailableFreeSpace / 1e9)" 2^>nul`) do echo  Free space    : %%G GB
echo ============================================================================
echo.

if "%PACK_SELECTED%"=="0" (
    call :choose
    if errorlevel 1 exit /b 0
)

if "%DO_KLEIN%"=="1" call :pack_klein
if "%DO_SDXL%"=="1" call :pack_sdxl
if "%DO_ENHANCE%"=="1" call :pack_enhance

echo.
echo ============================================================================
echo  %DL_OK% downloaded, %DL_SKIP% already there, %DL_FAIL% failed
if %DL_FAIL% GTR 0 echo  Run this file again: downloads continue where they stopped.
if %DL_FAIL% EQU 0 echo  Restart ComfyUI and Photoshop so that the panel finds the new models.
echo ============================================================================
if %DL_FAIL% GTR 0 exit /b 2
exit /b 0

:: ----------------------------------------------------------------------------
:choose
if "%AUTO_YES%"=="1" (
    set "DO_KLEIN=1"
    exit /b 0
)
echo Which models do you want?
echo   [1] Klein 4B - fill, replace, img2img, txt2img, outpaint ^(16.1 GB^), start here
echo   [2] SDXL     - RealVisXL V5.0 Lightning and ControlNet ^(9.5 GB^)
echo   [3] Enhance  - Sharpen and Add detail ^(16.8 GB, 8.7 GB if you have Klein 4B^)
echo   [4] All      - everything above ^(34.3 GB^)
echo   [0] Cancel
echo.
set "CHOICE=1"
set /p "CHOICE=Enter choice [1-4, 0] (default 1): "
set "CHOICE=%CHOICE:"=%"
if "%CHOICE%"=="1" set "DO_KLEIN=1" & exit /b 0
if "%CHOICE%"=="2" set "DO_SDXL=1" & exit /b 0
if "%CHOICE%"=="3" set "DO_ENHANCE=1" & exit /b 0
if "%CHOICE%"=="4" set "DO_KLEIN=1" & set "DO_SDXL=1" & set "DO_ENHANCE=1" & exit /b 0
echo Nothing selected.
exit /b 1

:: ----------------------------------------------------------------------------
:: call :dl <path under models> <url> <SHA-256>
:pack_klein
echo.
echo === Klein 4B ===
call :dl "diffusion_models\flux-2-klein-4b.safetensors" "%HF%/Comfy-Org/Flux-2-Klein-4B/resolve/main/split_files/diffusion_models/flux-2-klein-4b.safetensors" ec3d4e733a771f61c052fb4856c48b336c55eaf2c65487c2a1faeb9bbda7a343
call :qwen
call :dl "vae\flux2-vae.safetensors" "%HF%/Comfy-Org/Flux-2-Klein-4B/resolve/main/split_files/vae/flux2-vae.safetensors" 868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3
goto :eof

:pack_sdxl
echo.
echo === SDXL and ControlNet ===
call :dl "checkpoints\SDXL\realvisxlV50_v50LightningBakedvae_full_fp16.safetensors" "%HF%/SG161222/RealVisXL_V5.0_Lightning/resolve/main/RealVisXL_V5.0_Lightning_fp16.safetensors" fabcadd9330dcc4f9702063428d40b9d4d07168d8acefc819b8d1d9db466b3ec
call :dl "controlnet\SDXL\controlnet-union-sdxl-1.0_promax.safetensors" "%HF%/xinsir/controlnet-union-sdxl-1.0/resolve/main/diffusion_pytorch_model_promax.safetensors" 9fae2e50cb431bfcbe05822b59ec2228df545ef27f711dea8949e9f4ed9f7cdc
goto :eof

:pack_enhance
echo.
echo === Enhance: SeedVR2 and Z-Image Turbo ===
call :dl "diffusion_models\seedvr2_3b_fp8_e4m3fn.safetensors" "%HF%/Comfy-Org/SeedVR2/resolve/main/diffusion_models/seedvr2_3b_fp8_e4m3fn.safetensors" a0226eaa2c3e6f47ae5ce83225120f16479da890ced1a3bc32b1a14619787914
call :dl "vae\seedvr2_ema_vae_fp16.safetensors" "%HF%/Comfy-Org/SeedVR2/resolve/main/vae/seedvr2_ema_vae_fp16.safetensors" 20678548f420d98d26f11442d3528f8b8c94e57ee046ef93dbb7633da8612ca1
call :dl "diffusion_models\z_image_turbo_nvfp4.safetensors" "%HF%/Comfy-Org/Z-Image-Turbo/resolve/main/split_files/diffusion_models/z_image_turbo_nvfp4.safetensors" a553c889dbcb910de4c98293237573219a37007c1074a3f04576646a088bd5c8
if "%DO_KLEIN%"=="0" call :qwen
call :dl "vae\ae.safetensors" "%HF%/Comfy-Org/Z-Image-Turbo/resolve/main/split_files/vae/ae.safetensors" afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38
goto :eof

:qwen
call :dl "text_encoders\qwen_3_4b.safetensors" "%HF%/Comfy-Org/Flux-2-Klein-4B/resolve/main/split_files/text_encoders/qwen_3_4b.safetensors" 6c671498573ac2f7a5501502ccce8d2b08ea6ca2f661c458e708f36b36edfc5a
goto :eof

:: ----------------------------------------------------------------------------
:: A file gets its final name only after its checksum is right. An existing file
:: is never replaced.
:dl
set "DEST=%MODELS_DIR%\%~1"
set "PART=%DEST%.part"
if exist "%DEST%" (
    echo [SKIP] %~1 ^(already there^)
    set /a DL_SKIP+=1
    goto :eof
)
for %%F in ("%DEST%") do if not exist "%%~dpF" mkdir "%%~dpF"

echo.
echo [DOWN] %~1
set "TRY=0"
rem A complete .part must not be requested again: the server refuses that.
if not exist "%PART%" goto :dl_try
call :verify %3
if not errorlevel 1 goto :dl_done
:dl_try
set /a TRY+=1
curl.exe -L --fail --continue-at - --connect-timeout 30 --speed-limit 1000 --speed-time 60 --progress-bar -o "%PART%" "%~2"
if not errorlevel 1 goto :dl_check
if %TRY% GEQ 3 goto :dl_failed
echo        Download interrupted, trying again...
ping -n 4 127.0.0.1 >nul
goto :dl_try

:dl_check
echo        Checking the file...
call :verify %3
if not errorlevel 1 goto :dl_done
echo        The checksum is wrong. The file will be downloaded again next time.
del /Q "%PART%"
:dl_failed
echo [FAIL] %~1
set /a DL_FAIL+=1
goto :eof

:dl_done
move /Y "%PART%" "%DEST%" >nul
if errorlevel 1 goto :dl_failed
echo [DONE] %~1
set /a DL_OK+=1
goto :eof

:verify
certutil -hashfile "%PART%" SHA256 | findstr /I /X "%~1" >nul
exit /b %errorlevel%
