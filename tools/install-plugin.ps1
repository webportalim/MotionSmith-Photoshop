# Registers uxp-plugin with Photoshop for the current user, for machines without Creative Cloud
# or the UXP Developer Tool. The folder is linked, so code changes apply at the next Photoshop start.
#   install-plugin.ps1            install or update
#   install-plugin.ps1 -Remove    undo
param([switch]$Remove)
$ErrorActionPreference = 'Stop'

if (Get-Process Photoshop -ErrorAction SilentlyContinue) { throw 'Close Photoshop first.' }

$source = Join-Path (Split-Path $PSScriptRoot) 'uxp-plugin'
$manifest = [IO.File]::ReadAllText("$source\manifest.json") | ConvertFrom-Json
$id = $manifest.id
$uxp = Join-Path $env:APPDATA 'Adobe\UXP'
$external = Join-Path $uxp 'Plugins\External'
$registry = Join-Path $uxp 'PluginsInfo\v1\PS.json'

# Other plugins in the file are kept.
$plugins = @()
if (Test-Path $registry) {
    $plugins = @(([IO.File]::ReadAllText($registry) | ConvertFrom-Json).plugins | Where-Object { $_.pluginId -ne $id })
}

# Only links are removed, never a real folder.
if (Test-Path $external) {
    Get-ChildItem $external -Directory -Filter "${id}_*" | ForEach-Object {
        if ($_.LinkType -ne 'Junction') { throw "$($_.FullName) is not a link made by this script." }
        [IO.Directory]::Delete($_.FullName)
    }
}

if (-not $Remove) {
    $folder = "${id}_$($manifest.version)"
    New-Item -ItemType Directory -Force $external, (Split-Path $registry) | Out-Null
    New-Item -ItemType Junction -Path "$external\$folder" -Target $source | Out-Null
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

if ((Test-Path $registry) -or -not $Remove) {
    [IO.File]::WriteAllText($registry, (ConvertTo-Json @{ plugins = $plugins } -Depth 10))
}
if ($Remove) { "Removed $id" } else { "Installed $id $($manifest.version) -> $source" }
