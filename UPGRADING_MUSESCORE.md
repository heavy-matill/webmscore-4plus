# Updating MuseScore

This prototype uses MuseScore `v4.7.8` at commit
`f40e076428f6d549a05bb20cba7ac155c449a057`. It relies on internal MuseScore
interfaces and on MuseScore's Qt-free build configuration, so changing the
source version is a port and verification task, not just a dependency update.
The instructions below describe the current Windows/PowerShell build. They do
not imply that a later release has already been tested.

## 1. Select and check out the source

1. Select an upstream release tag and record its full commit ID. Review its
   release notes and changes to engraving, file formats, import/export,
   rendering, audio, resources, and the Qt-free build.
2. Record the current revision and check for local changes:

   ```powershell
   git -C .\MuseScore rev-parse HEAD
   git -C .\MuseScore status --short --untracked-files=all
   ```

   Preserve any local work before switching revisions. The checkout is ignored
   by this repository, so its changes will not appear in the root Git status.
3. Fetch the chosen tag, compare it with the old revision, and switch to it.
   The checkout created by `setup.ps1` is shallow, so fetch any missing history
   needed for the comparison. Replace `vX.Y.Z` with the selected release:

   ```powershell
   $old = (git -C .\MuseScore rev-parse HEAD).Trim()
   $tag = 'vX.Y.Z'
   git -C .\MuseScore fetch --depth 1 origin "refs/tags/${tag}:refs/tags/${tag}"
   if ($LASTEXITCODE -ne 0) { throw 'Failed to fetch the MuseScore tag.' }
   git -C .\MuseScore --no-pager diff --stat $old $tag
   if ($LASTEXITCODE -ne 0) { throw 'Failed to compare MuseScore revisions.' }
   git -C .\MuseScore switch --detach $tag
   if ($LASTEXITCODE -ne 0) { throw 'Failed to switch MuseScore revisions.' }
   git -C .\MuseScore rev-parse HEAD
   ```

   Verify that the final commit is the intended one. If the release requires
   submodules or other source dependencies, follow its setup instructions too.
4. Update `$museScoreTag` in [setup.ps1](setup.ps1) and record the selected
   commit in this guide. `setup.ps1` clones MuseScore only when the directory
   does not exist: changing the tag there **does not update an existing
   checkout**, and the script does not independently verify the commit ID.
   Keep the selected tag and recorded commit consistent.

Keep the existing Emscripten and Ninja versions initially, unless the new
release requires different versions. If changing them, update and test their
pins in `setup.ps1` separately. Emscripten 4.0.7 is the currently tested SDK.

## 2. Port the integration

Review the upstream diff before changing the local adapters. In particular:

- [build-smoke.ps1](build-smoke.ps1) configures
  `MuseScore\tools\check_build_without_qt`, selects the engraving and Guitar
  Pro targets, lists internal source files and compiler definitions, embeds
  fonts/styles/chords, and exports the score ABI. Update paths, targets,
  flags, and resource lists if upstream changes them. Keep the build headless
  and Qt-free unless the project requirements change.
- [score-smoke.cpp](score-smoke.cpp), [smoke-services.h](smoke-services.h),
  [musicxml-services.h](musicxml-services.h), and the font and image provider
  headers implement or register MuseScore services. Adapt changed interfaces,
  ownership/lifetime rules, initialization, loading, layout, and saving.
  Unsupported service operations can abort the WASM instance; exercise the
  affected paths rather than merely making the code compile.
- [musicxml-export.cpp](musicxml-export.cpp), [midi-export.h](midi-export.h),
  [msc-xml-container.h](msc-xml-container.h), [score-metadata.h](score-metadata.h),
  and [score-positions.h](score-positions.h) depend on internal score,
  playback, serialization, and layout behavior. Recheck import/export,
  excerpts, metadata, repeats, timing, and position semantics. The independent
  [midi-import.mjs](midi-import.mjs) adapter also needs review if the MusicXML
  importer or percussion mapping changes.
- [svg-provider.h](svg-provider.h), [scaled-font-provider.h](scaled-font-provider.h),
  [smoke-fonts-database.h](smoke-fonts-database.h), and
  [node-png.mjs](node-png.mjs) rely on rendering and font behavior. Revalidate
  DPI scaling, glyphs, fallback fonts, clipping, images, and page dimensions.
  The `webmscore_478_font_` alias is shared by the SVG producer and Node PNG
  consumer; if it changes, update and test both sides together.
- [audio\CMakeLists.txt](audio/CMakeLists.txt) references MuseScore's bundled
  FluidSynth, FLAC, LAME, and stb sources, including a version-specific FLAC
  path. Check dependency versions, build options, licenses, and the
  [audio engine](audio/audio-engine.cpp) and renderer interfaces. Audio uses
  the compatibility MIDI path, not MuseScore's current playback engine.
- Keep the exported function list in `build-smoke.ps1` consistent with the C++
  ABI and [score-inspector.mjs](score-inspector.mjs); likewise keep the audio
  exports and [score-audio-renderer.mjs](audio/score-audio-renderer.mjs)
  consistent. Check both direct and worker-facing
  [WebMscore](webmscore.mjs) APIs.
- Check the upstream **score format** version separately from the release
  number. `version()` currently returns `470` in `webmscore.mjs` and
  [webmscore-worker-client.mjs](webmscore-worker-client.mjs). Update these and
  their tests if the supported format version actually changes; do not assume
  that every patch release changes it.

If a new compiler, SDK, or dependency version makes existing CMake caches
incompatible, stop active builds and move the specific `build\wasm-no-qt` and
`build\wasm-audio` directories aside to unused names before rebuilding.
Preserve the old artifacts until the new build is verified. Do not edit the
generated files in `build` as a substitute for updating the sources or scripts.

## 3. Rebuild and verify

Install the existing Node dependencies with `npm ci` if they are missing.
Use the same SDK and Ninja paths for both builds; add `-EmscriptenRoot`,
`-NinjaPath`, and, if needed, `EM_CONFIG` as described in the README.
From the repository root:

```powershell
.\build-smoke.ps1
.\build-audio.ps1 -TestSoundFont 'C:\path\to\licensed-general-midi.sf2'
```

The score build runs the native smoke checks and the Node inspector and
WebMscore regressions. The audio command also runs the Node audio and
compatibility regressions; its tests additionally use the bundled
`MuseScore\share\sound\FluidR3Mono_GM.sf3` fixture. Run
`.\build-smoke.ps1 -PaintProbe` when investigating renderer changes. The
SoundFont must cover the instruments required by the tests.

The tests use MuseScore's fixture paths and some exact expected versions,
counts, content, and layout results. If a fixture moves or legitimately
changes, inspect the new input and output and update the test deliberately;
do not simply change expected values to make a failing test pass. Keep or add
representative older and newer scores to check backward compatibility.

For browser checks, serve the repository root, not just `build\wasm-no-qt`:

```powershell
python -m http.server 18783 --bind 127.0.0.1
```

Open `http://127.0.0.1:18783/test-browser.html` and
`http://127.0.0.1:18783/test-audio-browser.html?soundfont=MuseScore%2Fshare%2Fsound%2FFluidR3Mono_GM.sf3`
in a browser. Both pages must report `PASS`; the tests require the upstream
fixtures and the bundled SoundFont. Stop the local server afterwards.

Review more than build success:

- Load representative MSCZ and MSCX scores, including old and new file
  versions; check layout, metadata, custom fonts, images, and excerpts.
- Check MusicXML/MXL, Guitar Pro, and the documented MIDI/KAR import subset.
  Verify note pitches, percussion, lyrics, timing, and unsupported-input
  errors rather than only testing that files open.
- Inspect SVG and rendered PNG output, PDF page count, measure/segment
  positions, and MIDI repeat/timing behavior. Compare representative layout
  and audible results with the previous build and, where possible, the
  corresponding MuseScore release.
- Exercise WAV, FLAC, MP3, OGG, streaming, SoundFont errors, and browser
  workers. Verify the copied WASM, JavaScript modules, and license files are
  present together in `build\wasm-no-qt`.

Update [README.md](README.md) with the tested version, requirements, and any
changed limitations. Document regressions rather than claiming full
compatibility. Before distributing an updated build, review the upstream and
third-party licenses and corresponding-source obligations.

## Rollback

If the upgrade fails, preserve any local changes, switch the MuseScore
checkout back to the recorded old commit, and restore the old tag and adapter
changes. Restore the saved build directories or rebuild both components from
the old sources. Verify the checkout revision and rerun the relevant tests;
switching the source alone does not roll back generated WASM.
