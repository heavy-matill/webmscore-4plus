# Downloads the MuseScore sources and the build tools into this folder. Nothing is installed system-wide.
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$root = $PSScriptRoot
$museScoreTag = "v4.7.8"
$emsdkVersion = "4.0.7"
$ninjaVersion = "1.12.1"

function Invoke-Checked([scriptblock]$Command) {
    & $Command
    if ($LASTEXITCODE -ne 0) { throw "Command failed with exit code ${LASTEXITCODE}: $Command" }
}

if (-not (Test-Path "$root\MuseScore")) {
    Invoke-Checked { git -c core.longpaths=true -c advice.detachedHead=false clone --quiet --depth 1 --branch $museScoreTag https://github.com/musescore/MuseScore.git "$root\MuseScore" }
}

if (-not (Test-Path "$root\tools\emsdk")) {
    Invoke-Checked { git -c advice.detachedHead=false clone --quiet --depth 1 https://github.com/emscripten-core/emsdk.git "$root\tools\emsdk" }
}
Invoke-Checked { & "$root\tools\emsdk\emsdk.bat" install $emsdkVersion }
Invoke-Checked { & "$root\tools\emsdk\emsdk.bat" activate $emsdkVersion }

if (-not (Test-Path "$root\tools\ninja\ninja.exe")) {
    New-Item -ItemType Directory -Force "$root\tools\ninja" | Out-Null
    $zip = "$root\tools\ninja\ninja.zip"
    Invoke-WebRequest "https://github.com/ninja-build/ninja/releases/download/v$ninjaVersion/ninja-win.zip" -OutFile $zip
    Expand-Archive $zip "$root\tools\ninja" -Force
    Remove-Item $zip
}
