@echo off
rem Delayed expansion stays off: it would drop every "!" of a folder name.
setlocal EnableExtensions DisableDelayedExpansion

:: ============================================================================
rem MotionSmith LensArt for Adobe Photoshop - Plugin Installer
:: ============================================================================
:: Installs the panel for the current Windows user. Creative Cloud is not needed.
::   - in the download:       from the .ccx file next to this file
::   - in the source folder:  links uxp-plugin with tools\install-plugin.ps1
:: Run with --help for the options.
:: ============================================================================

set "SELF=%~f0"
set "SCRIPT_DIR=%~dp0"
set "REMOVE=0"
set "AUTO_YES=0"

:parse_args
if "%~1"=="" goto :args_done
if /I "%~1"=="--help" goto :show_help
if /I "%~1"=="-h" goto :show_help
if /I "%~1"=="--remove" (
    set "REMOVE=1"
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
exit /b 1

:show_help
echo MotionSmith LensArt for Photoshop - plugin installer
echo.
echo   --remove     Remove the panel from Photoshop
echo   --yes, -y    Do not wait for a key at the end
exit /b 0

:args_done
echo.
echo  MotionSmith LensArt for Photoshop - plugin installer
echo.
set "PS_EXE=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
"%PS_EXE%" -NoProfile -ExecutionPolicy Bypass -Command "$t = [IO.File]::ReadAllText($env:SELF); & ([scriptblock]::Create($t.Substring($t.LastIndexOf('#POWERSHELL#'))))"
set "RESULT=%ERRORLEVEL%"
echo.
if "%AUTO_YES%"=="0" pause
exit /b %RESULT%

#POWERSHELL#
$ErrorActionPreference = 'Stop'
$temp = $null
try {
    if (Get-Process Photoshop -ErrorAction SilentlyContinue) { throw 'Photoshop is open. Close it and run this file again.' }
    $remove = $env:REMOVE -eq '1'

    $script = Join-Path $env:SCRIPT_DIR 'tools\install-plugin.ps1'
    if (Test-Path -LiteralPath $script) {
        & $script -Remove:$remove
    }
    else {
        $id = 'com.motionsmith.ps'
        $uxp = Join-Path $env:APPDATA 'Adobe\UXP'
        $external = Join-Path $uxp 'Plugins\External'
        $registry = Join-Path $uxp 'PluginsInfo\v1\PS.json'

        # The new files are unpacked and checked before the installed panel is touched.
        if (-not $remove) {
            $ccx = Get-ChildItem -LiteralPath $env:SCRIPT_DIR -Filter 'MotionSmith-LensArt-Photoshop-*.ccx' | Sort-Object LastWriteTime | Select-Object -Last 1
            if (-not $ccx) { throw 'The .ccx file is missing. Extract the whole .zip file first, then run this file from that folder.' }
            New-Item -ItemType Directory -Force $external, (Split-Path $registry) | Out-Null
            $temp = Join-Path $external ('tmp_' + [guid]::NewGuid().ToString('N'))
            Add-Type -AssemblyName System.IO.Compression.FileSystem
            [IO.Compression.ZipFile]::ExtractToDirectory($ccx.FullName, $temp)
            $manifest = [IO.File]::ReadAllText("$temp\manifest.json") | ConvertFrom-Json
            if ($manifest.id -ne $id) { throw "$($ccx.Name) is not the MotionSmith LensArt plugin." }
        }

        # Other plugins in the file are kept.
        $plugins = @()
        if (Test-Path -LiteralPath $registry) {
            $plugins = @(([IO.File]::ReadAllText($registry) | ConvertFrom-Json).plugins | Where-Object { $_ -and $_.pluginId -ne $id })
        }

        # A link is removed without its target, so a linked source folder is never emptied.
        if (Test-Path -LiteralPath $external) {
            Get-ChildItem -LiteralPath $external -Directory -Filter "${id}_*" | ForEach-Object {
                [IO.Directory]::Delete($_.FullName, -not $_.LinkType)
            }
        }

        if (-not $remove) {
            $folder = "${id}_$($manifest.version)"
            [IO.Directory]::Move($temp, "$external\$folder")
            $temp = $null
            $plugins += [pscustomobject]@{
                hostMinVersion = $manifest.host.minVersion
                name           = $manifest.name
                path           = "`$localPlugins\External\$folder"
                pluginId       = $id
                status         = 'enabled'
                type           = 'uxp'
                versionString  = $manifest.version
            }
        }
        if ((Test-Path -LiteralPath $registry) -or -not $remove) {
            [IO.File]::WriteAllText($registry, (ConvertTo-Json @{ plugins = $plugins } -Depth 10))
        }
        if ($remove) { "Removed $id" } else { "Installed MotionSmith LensArt $($manifest.version)" }
    }
    if (-not $remove) {
        ''
        'Start Photoshop and open Plugins > MotionSmith LensArt.'
        'ComfyUI must be running before you generate.'
    }
    exit 0
}
catch {
    Write-Host "[ERROR] $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
finally {
    if ($temp -and (Test-Path -LiteralPath $temp)) { [IO.Directory]::Delete($temp, $true) }
}
