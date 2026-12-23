# Builds the two installable files into dist: the Photoshop plugin (.ccx) and the ComfyUI package (.zip).
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem

$root = Split-Path $PSScriptRoot
$version = ([IO.File]::ReadAllText("$root\uxp-plugin\manifest.json") | ConvertFrom-Json).version
$dist = Join-Path $root 'dist'
New-Item -ItemType Directory -Force $dist | Out-Null

# Entries are written one by one: Windows PowerShell's own zip functions use backslashes in names.
function New-Package($source, $prefix, $target) {
    if (Test-Path $target) { [IO.File]::Delete($target) }
    $zip = [IO.Compression.ZipFile]::Open($target, 'Create')
    try {
        Get-ChildItem $source -Recurse -File | Where-Object { $_.FullName -notmatch '\\__pycache__\\' } | ForEach-Object {
            $name = $prefix + $_.FullName.Substring($source.Length + 1).Replace('\', '/')
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $name)
        }
    }
    finally { $zip.Dispose() }
    "$target ($([math]::Round((Get-Item $target).Length / 1KB)) KB)"
}

New-Package "$root\uxp-plugin" '' "$dist\MotionSmith-LensArt-Photoshop-$version.ccx"
New-Package "$root\comfy-package" 'motionsmith_ps/' "$dist\motionsmith_ps-$version.zip"
