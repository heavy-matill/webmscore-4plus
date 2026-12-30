param(
    [string]$EmscriptenRoot = "$PSScriptRoot\tools\emsdk\upstream\emscripten",
    [string]$NinjaPath = "$PSScriptRoot\tools\ninja\ninja.exe",
    [int]$Jobs = 2,
    [switch]$PaintProbe
)

$ErrorActionPreference = 'Continue'
$root = $PSScriptRoot
$muse = Join-Path $root 'MuseScore'
$build = Join-Path $root 'build\wasm-no-qt'
$toolchain = Join-Path $EmscriptenRoot 'cmake\Modules\Platform\Emscripten.cmake'
$empp = Join-Path $EmscriptenRoot 'em++.bat'
$ninjaPath = (Resolve-Path $NinjaPath -ErrorAction Stop).Path
$toolchain = (Resolve-Path $toolchain -ErrorAction Stop).Path
$empp = (Resolve-Path $empp -ErrorAction Stop).Path
if ($Jobs -lt 1) { throw 'Jobs must be at least 1.' }
if (-not (Test-Path "$muse\tools\check_build_without_qt\CMakeLists.txt")) {
    throw 'MuseScore source is missing. Run setup.ps1 first.'
}

& cmake -S "$muse\tools\check_build_without_qt" -B $build -G Ninja `
    "-DCMAKE_MAKE_PROGRAM=$ninjaPath" "-DCMAKE_TOOLCHAIN_FILE=$toolchain" `
    -DCMAKE_BUILD_TYPE=Debug -DMUSE_COMPILE_USE_UNITY=ON `
    -DPLATFORM_DETECTED=ON -DOS_IS_WASM=ON -DOS_IS_WIN=OFF `
    '-DCMAKE_CXX_FLAGS=-sUSE_ZLIB=1' '-DCMAKE_EXE_LINKER_FLAGS=-sUSE_ZLIB=1'
if ($LASTEXITCODE -ne 0) { throw "CMake configure failed: $LASTEXITCODE" }

& cmake --build $build --target engraving iex_guitarpro --parallel $Jobs
if ($LASTEXITCODE -ne 0) { throw "Engraving or Guitar Pro build failed: $LASTEXITCODE" }

$args = @(
    '-std=c++17', '-O0', '-g', '-DNO_QT_SUPPORT', '-DMUSE_MODULE_DRAW_USE_QTTEXTDRAW',
    '-DENGRAVING_NO_ACCESSIBILITY',
    '-DENGRAVING_NO_INTERNAL', '-DENGRAVING_NO_INTERACTIVE', '-DENGRAVING_NO_API',
    "-I$muse", "-I$muse\src", "-I$muse\src\engraving",
    "-I$muse\src\engraving\infrastructure", "-I$muse\src\framework",
    "-I$muse\src\framework\global", "-I$muse\src\framework\draw",
    "-I$muse\tools\check_build_without_qt",
    "-I$muse\thirdparty\dtl", "-I$build",
    "$root\score-smoke.cpp", "$muse\src\engraving\internal\engravingfont.cpp",
    "$muse\src\framework\draw\internal\fontprovider.cpp",
    "$muse\src\framework\draw\internal\fontsdatabase.cpp",
    "$muse\src\framework\draw\internal\fontsengine.cpp",
    "$muse\src\framework\draw\internal\fontfaceft.cpp",
    "$muse\src\framework\draw\internal\fontfacedu.cpp",
    '-sUSE_ZLIB=1', '-sUSE_FREETYPE=1', '-sUSE_HARFBUZZ=1',
    '-sALLOW_MEMORY_GROWTH=1'
)
$libraries = @(
    '-Wl,--start-group', "$build\engraving\libengraving.a", "$build\draw\libmuse_draw.a",
    "$build\global\libmuse_global.a", '-Wl,--end-group'
)
$smokeArgs = $args
if ($PaintProbe) { $smokeArgs += '-DSCORE_PAINT_PROBE' }
& $empp @smokeArgs @libraries '-sNODERAWFS=1' '-o' "$build\score-smoke.cjs"
if ($LASTEXITCODE -ne 0) { throw "Smoke-test link failed: $LASTEXITCODE" }

$cases = @(
    @("$muse\src\engraving\tests\chordsymbol_data\add-to-fret.mscz", 'score version=460 staves=1 measures=1 pages=1'),
    @("$muse\src\engraving\tests\timesig_data\endOfMeasureMMRChange.mscz", 'score version=470 staves=2 measures=3 pages=1'),
    @("$muse\demos\Amazing_grace.mscz", 'score version=206 staves=4 measures=17 pages=2'),
    @("$muse\demos\All_Dudes.mscz", 'score version=206 staves=2 measures=37 pages=2')
)
foreach ($case in $cases) {
    $output = & node --stack-size=8192 "$build\score-smoke.cjs" $case[0] $muse
    if ($LASTEXITCODE -ne 0) { throw "Smoke test failed for $($case[0]): $LASTEXITCODE" }
    $output | ForEach-Object { Write-Output $_ }
    if ($output -notcontains $case[1]) {
        throw "Smoke test returned unexpected score data for $($case[0])."
    }
    if ($PaintProbe) {
        $paint = @($output | Where-Object { $_ -like 'paint *' })
        if ($paint.Count -ne 1 -or $paint[0] -notmatch '(^| )clip=[1-9]\d*' -or
            $paint[0] -notmatch '(^| )path=[1-9]\d*' -or
            $paint[0] -notmatch '(^| )polygon=[1-9]\d*' -or
            $paint[0] -notmatch '(^| )symbol=[1-9]\d*' -or
            $paint[0] -notmatch '(^| )(text|rect-text)=[1-9]\d*') {
            throw "Paint probe did not observe clipping, paths, polygons, symbols, and text for $($case[0])."
        }
    }
}

$output = & node --stack-size=8192 "$build\score-smoke.cjs" $cases[0][0] $muse $cases[1][0] $cases[2][0] $cases[3][0] $cases[0][0]
if ($LASTEXITCODE -ne 0) { throw "Repeated score loading failed: $LASTEXITCODE" }
$scoreLines = @($output | Where-Object { $_ -like 'score version=*' })
$expected = @($cases[0][1], $cases[1][1], $cases[2][1], $cases[3][1], $cases[0][1])
if (($scoreLines -join "`n") -cne ($expected -join "`n")) {
    throw 'Repeated score loading returned unexpected results.'
}
Write-Output 'Repeated score loading checks passed.'

$emptyScore = [System.IO.Path]::GetTempFileName()
try {
    $failureCases = @(
        @("$emptyScore.missing", $muse, 'failed to open score'),
        @($emptyScore, $muse, 'score is empty'),
        @("$root\score-smoke.cpp", $muse, 'failed to load score:'),
        @($cases[0][0], "$emptyScore.missing", 'missing required resource:')
    )
    foreach ($case in $failureCases) {
        $output = & node --stack-size=8192 "$build\score-smoke.cjs" $case[0] $case[1] 2>&1
        if ($LASTEXITCODE -eq 0 -or (($output | Out-String) -notlike "*$($case[2])*")) {
            throw "Expected failure '$($case[2])' was not reported for $($case[0])."
        }
    }
    Write-Output 'Invalid input and missing resource checks passed.'
} finally {
    Remove-Item -LiteralPath $emptyScore
}

$browserArgs = @(
    '-DSCORE_BROWSER', '-g0', '--no-entry', '-sMODULARIZE=1', '-sEXPORT_ES6=1',
    '-DMUSICXML_NO_INTERNAL', '-DMUSICXML_NO_INTERACTIVE', '-DMUSICXML_NO_VALIDATION',
    "-I$muse\src\importexport\musicxml",
    '-sEXPORT_NAME=createScoreEngine', '-sENVIRONMENT=web,worker,node',
    '-sSTACK_SIZE=5242880', '-sNO_EXIT_RUNTIME=1',
    "-sEXPORTED_FUNCTIONS=['_malloc','_free','_score_init','_score_set_log_level','_score_add_font','_score_inspect','_score_pack_mscx','_score_export_mscx','_score_inspect_musicxml','_score_import_guitarpro','_score_export_metadata','_score_export_musicxml_metadata','_score_export_positions','_score_export_musicxml_positions','_score_export_musicxml','_score_render_svg','_score_export_midi','_score_reexport_musicxml','_score_render_musicxml_svg','_score_export_musicxml_midi','_score_export_mxl','_score_export_musicxml_mxl','_score_export_musicxml_mscz','_score_generate_excerpts','_score_generate_musicxml_excerpts','_score_export_excerpt','_score_extract_mxl','_score_error','_score_version','_score_staves','_score_measures','_score_pages','_score_tags','_score_title','_score_musicxml','_score_musicxml_size','_score_svg','_score_svg_size','_score_midi','_score_midi_size']",
    "-sEXPORTED_RUNTIME_METHODS=['UTF8ToString','HEAPU8']",
    '--embed-file', "$muse\fonts@/resources/fonts",
    '--embed-file', "$muse\src\engraving\data\styles@/resources/src/engraving/data/styles",
    '--embed-file', "$muse\src\engraving\data\chords@/resources/src/engraving/data/chords",
    '--exclude-file', '*.sfd',
    '-o', "$build\score-engine.mjs"
)
$musicXmlSources = @(
    "$root\musicxml-export.cpp",
    "$muse\src\importexport\musicxml\internal\shared\musicxmlfonthandler.cpp",
    "$muse\src\importexport\musicxml\internal\shared\musicxmlsupport.cpp",
    "$muse\src\importexport\musicxml\internal\shared\musicxmltypes.cpp",
    "$muse\src\importexport\musicxml\internal\import\importmusicxmllogger.cpp",
    "$muse\src\importexport\musicxml\internal\import\importmusicxmlnoteduration.cpp",
    "$muse\src\importexport\musicxml\internal\import\importmusicxmlnotepitch.cpp",
    "$muse\src\importexport\musicxml\internal\import\importmusicxmlpass1.cpp",
    "$muse\src\importexport\musicxml\internal\import\importmusicxmlpass2.cpp",
    "$muse\src\importexport\musicxml\internal\import\musicxmlpart.cpp",
    "$muse\src\importexport\musicxml\internal\import\musicxmltupletstate.cpp",
    "$muse\src\importexport\musicxml\internal\import\musicxmlvoicedesc.cpp"
)
$browserLibraries = @(
    '-Wl,--start-group', "$build\guitarpro\libiex_guitarpro.a", "$build\engraving\libengraving.a",
    "$build\draw\libmuse_draw.a", "$build\global\libmuse_global.a", '-Wl,--end-group'
)
& $empp @args @musicXmlSources @browserLibraries @browserArgs
if ($LASTEXITCODE -ne 0) { throw "Browser score-engine link failed: $LASTEXITCODE" }
Copy-Item -LiteralPath "$root\score-inspector.mjs" -Destination "$build\score-inspector.mjs" -Force -ErrorAction Stop
Copy-Item -LiteralPath "$root\score-worker.mjs" -Destination "$build\score-worker.mjs" -Force -ErrorAction Stop
Copy-Item -LiteralPath "$root\score-inspector-worker.mjs" -Destination "$build\score-inspector-worker.mjs" -Force -ErrorAction Stop
Copy-Item -LiteralPath "$root\webmscore.mjs" -Destination "$build\webmscore.mjs" -Force -ErrorAction Stop
Copy-Item -LiteralPath "$root\midi-import.mjs" -Destination "$build\midi-import.mjs" -Force -ErrorAction Stop
Copy-Item -LiteralPath "$root\webmscore-worker.mjs" -Destination "$build\webmscore-worker.mjs" -Force -ErrorAction Stop
Copy-Item -LiteralPath "$root\webmscore-worker-client.mjs" -Destination "$build\webmscore-worker-client.mjs" -Force -ErrorAction Stop
Copy-Item -LiteralPath "$root\node_modules\hash-wasm\dist\index.esm.js" -Destination "$build\resource-hash.mjs" -Force -ErrorAction Stop
Copy-Item -LiteralPath "$root\node_modules\hash-wasm\LICENSE" -Destination "$build\hash-wasm.LICENSE" -Force -ErrorAction Stop
Copy-Item -LiteralPath "$root\node-png.mjs" -Destination "$build\node-png.mjs" -Force -ErrorAction Stop
Copy-Item -LiteralPath "$root\node_modules\pdf-lib\dist\pdf-lib.esm.min.js" -Destination "$build\pdf-lib.mjs" -Force -ErrorAction Stop
Copy-Item -LiteralPath "$root\node_modules\pdf-lib\LICENSE.md" -Destination "$build\pdf-lib.LICENSE.md" -Force -ErrorAction Stop
& node --stack-size=8192 "$root\test-score-inspector.mjs" $muse $build
if ($LASTEXITCODE -ne 0) { throw "Score inspector test failed: $LASTEXITCODE" }
& node --stack-size=8192 "$root\test-webmscore.mjs" $muse $build
if ($LASTEXITCODE -ne 0) { throw "WebMscore compatibility test failed: $LASTEXITCODE" }
