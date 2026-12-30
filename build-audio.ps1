param(
    [string]$EmscriptenRoot = "$PSScriptRoot\tools\emsdk\upstream\emscripten",
    [string]$NinjaPath = "$PSScriptRoot\tools\ninja\ninja.exe",
    [string]$TestSoundFont = '',
    [int]$Jobs = 2
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$build = Join-Path $root 'build\wasm-audio'
$output = Join-Path $root 'build\wasm-no-qt'
$ninja = (Resolve-Path $NinjaPath).Path
$toolchain = (Resolve-Path (Join-Path $EmscriptenRoot 'cmake\Modules\Platform\Emscripten.cmake')).Path
if ($Jobs -lt 1) { throw 'Jobs must be at least 1.' }
if (-not (Test-Path -LiteralPath "$root\MuseScore\src\framework\audio\thirdparty\fluidsynth\fluidsynth.cmake")) {
    throw 'MuseScore source is missing. Run setup.ps1 first.'
}
if ($TestSoundFont -and -not (Test-Path -LiteralPath $TestSoundFont -PathType Leaf)) {
    throw 'Test SoundFont not found.'
}

& cmake -S "$root\audio" -B $build -G Ninja "-DCMAKE_MAKE_PROGRAM=$ninja" `
    "-DCMAKE_TOOLCHAIN_FILE=$toolchain" -DCMAKE_BUILD_TYPE=Release
if ($LASTEXITCODE -ne 0) { throw "Audio configure failed: $LASTEXITCODE" }
& cmake --build $build --parallel $Jobs
if ($LASTEXITCODE -ne 0) { throw "Audio build failed: $LASTEXITCODE" }

New-Item -ItemType Directory -Path $output -Force | Out-Null
Copy-Item -LiteralPath "$build\score-audio.mjs" -Destination $output -Force
Copy-Item -LiteralPath "$build\score-audio.wasm" -Destination $output -Force
Copy-Item -LiteralPath "$root\audio\score-audio-renderer.mjs" -Destination $output -Force
if ($TestSoundFont) {
    & node --stack-size=8192 "$root\test-score-audio.mjs" "$root\MuseScore" $output $TestSoundFont
    if ($LASTEXITCODE -ne 0) { throw "Audio renderer test failed: $LASTEXITCODE" }
    & node --stack-size=8192 "$root\test-webmscore.mjs" "$root\MuseScore" $output $TestSoundFont
    if ($LASTEXITCODE -ne 0) { throw "WebMscore audio test failed: $LASTEXITCODE" }
}
