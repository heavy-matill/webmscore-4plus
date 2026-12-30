# MuseScore 4.7 Qt-free WebAssembly smoke test

This is a feasibility test, not a WebMScore replacement. It compiles MuseScore
4.7.8's engraving engine for WebAssembly without Qt and lays out scores. An
experimental browser/Node.js inspector reports the score format version, staff
count, measure count, page count, and score metadata tags. It can also inspect
MusicXML and Guitar Pro, export MusicXML and MIDI, and produce experimental SVG
pages from supported inputs, including a restricted subset of embedded PNG images.
An optional FluidSynth build renders scores to WAV, FLAC, MP3, or OGG Vorbis
using a supplied SoundFont. It does not provide real-time playback or implement
the full WebMScore API.

The test uses MuseScore's FreeType/HarfBuzz font engine and score renderer, but
uses a minimal configuration, a read-only resource filesystem, and a limited
font and resource registry. Unsupported service operations abort the WebAssembly
instance; create a new inspector to continue.
Unavailable fonts can fall back to Edwin or Bravura;
page layout is not guaranteed to match MuseScore. Passing these fixtures does
not establish support for arbitrary scores.

On Windows, with the MuseScore source from `setup.ps1`, Emscripten 4.0.7,
CMake, Ninja, Python, and Node.js available, install the Node.js dependencies
with `npm ci` before building (Emscripten may download its
FreeType and HarfBuzz ports on the first build):

```powershell
.\build-smoke.ps1
```

For an upstream source update, see [Updating MuseScore](UPGRADING_MUSESCORE.md).

By default the script uses `tools\emsdk\upstream\emscripten` and
`tools\ninja\ninja.exe`. Use `-EmscriptenRoot` or `-NinjaPath` to select other
installations. Set `EM_CONFIG` if the SDK uses a non-default configuration.
The generated `build\wasm-no-qt\score-smoke.cjs` is a Node-only test executable
and expects the score path and MuseScore source directory as arguments; further
score paths may follow to load multiple scores in one process. The script
verifies the four fixtures, repeated loading, empty, invalid, and missing input,
and missing resources. It also builds and tests the inspector below.

For an additional rendering-path diagnostic, run the script with `-PaintProbe`.
It traverses the first page of each fixture and checks that MuseScore issues
clipping, path, polygon, music-symbol, and text operations. The probe only counts
operations; it does not produce or validate an image or SVG.

## Experimental browser inspector

Serve `build\wasm-no-qt` over HTTP with `score-inspector.mjs`,
`score-engine.mjs`, `score-engine.wasm`, and `resource-hash.mjs` together. For example:

```js
import { createScoreInspector } from './score-inspector.mjs';

const inspector = await createScoreInspector();
const response = await fetch('score.mscz');
if (!response.ok) throw new Error(`Score download failed: ${response.status}`);
const bytes = new Uint8Array(await response.arrayBuffer());
const { version, staves, measures, pages, title, tags } = inspector.inspect(bytes);
const svg = inspector.renderSvg(bytes, 0); // zero-based page index
const musicXml = inspector.exportMusicXml(bytes);
const midi = inspector.exportMidi(bytes); // Uint8Array containing a Standard MIDI File
const imported = inspector.inspectMusicXml(new TextEncoder().encode(musicXml));
const xmlBytes = new TextEncoder().encode(musicXml);
const importedSvg = inspector.renderMusicXmlSvg(xmlBytes, 0);
const importedMidi = inspector.exportMusicXmlMidi(xmlBytes);
const mxl = inspector.exportMxl(bytes);
const extractedXml = inspector.extractMxl(mxl);
const packagedMscz = inspector.packMscx(mscxBytes);
const guitarMscz = inspector.importGuitarPro(guitarBytes);
```

The inspector's methods are synchronous, throw on invalid input, and destroy
each loaded score after processing. For browser applications, the optional
worker wrapper runs the same operations off the main thread. Serve
`score-worker.mjs` and `score-inspector-worker.mjs` alongside the engine:

`packMscx` packages the supplied bytes without validating the score; inspect
the result to validate it. It does not include external resources.

```js
import { createWorkerScoreInspector } from './score-worker.mjs';

const worker = await createWorkerScoreInspector();
try {
    const svg = await worker.renderSvg(bytes, 0);
    const midi = await worker.exportMidi(bytes);
} finally {
    worker.close();
}
```

Worker operations return promises and copy the input without detaching it.
Closing the worker rejects outstanding operations. This browser worker wrapper
does not implement the full WebMScore API.
SVG output embeds its fonts and may be large. Embedded PNG images are supported
experimentally when their score references match their resource identifiers.
The supported subset is non-interlaced, 8-bit grayscale, RGB, grayscale-alpha,
or RGBA PNG, with dimensions at most 4096 pixels and decompressed scanlines
at most 64 MiB. Missing, malformed, or unsupported image resources are rejected
for SVG rendering. Unsupported clipping masks, composition modes, brush
patterns, cosmetic pens, some text alignment operations, and missing font
glyphs are also rejected. Font substitution and layout can differ from MuseScore;
do not assume pixel-identical output. Layout metrics are scaled from the
Qt-free font engine's 360 DPI to engraving's 1200 DPI.
SVG pages have a transparent background by default.
The build copies `resource-hash.mjs` and `hash-wasm.LICENSE` alongside the
engine; include both when distributing it.
MusicXML import and export reject scores containing images, which this
prototype cannot preserve. The MusicXML importer reports parser errors but does
not perform full schema validation. For imported MusicXML, `version` is `null`.
Export uses MuseScore's defaults, including layout but excluding invisible
elements. Results are experimental, and font fallbacks can change layout.
MIDI export uses MuseScore's compatibility playback renderer and writes a
format-1 file with a conductor track and one track per staff. It expands repeats
and includes RPN setup by default; pass `false` for either option to disable it.
It rejects unsupported event values, ports, channels, and time signatures.
Like MuseScore's compatibility MIDI exporter, it marks key signatures as
major regardless of mode. Playback differences from MuseScore, including
instrument sounds, remain possible.
`tags` contains the score's metadata tag names and string values, not the full
WebMScore metadata schema. The generated engine embeds MuseScore resources and
is large.

For the browser integration check, serve the repository root on localhost and
open `test-browser.html`. This check requires the MuseScore source fixtures and
compares one rendered page with its embedded MuseScore thumbnail.

## Experimental audio export

After building the score engine, build MuseScore's bundled FluidSynth without
Qt using the same SDK and Ninja paths:

```powershell
.\build-audio.ps1
```

Provide `-TestSoundFont path\to\file.sf2` to run the audio regression test.
No SoundFont is included; provide a licensed, General MIDI-compatible SF2 or
SF3 covering the score's instruments. The audio build uses Emscripten's Ogg
and Vorbis ports, downloaded on the first build if not already cached.
Serve the generated `score-audio-renderer.mjs`, `score-audio.mjs`, and
`score-audio.wasm` with the score engine. For example:

```js
import { createScoreAudioRenderer } from './score-audio-renderer.mjs';

const response = await fetch('soundfont.sf2');
if (!response.ok) throw new Error(`SoundFont download failed: ${response.status}`);
const soundfont = new Uint8Array(await response.arrayBuffer());
const renderer = await createScoreAudioRenderer();
const wav = renderer.renderScore(inspector, bytes, soundfont);
const flac = renderer.renderFlac(inspector.exportMidi(bytes), soundfont);
const mp3 = renderer.renderMp3(inspector.exportMidi(bytes), soundfont);
const ogg = renderer.renderOgg(inspector.exportMidi(bytes), soundfont);
// Or, with the browser worker:
const workerWav = await worker.exportWav(bytes, soundfont);
const next = await worker.synthAudio(bytes, soundfont);
const { done, chunk } = await next();
```

The renderer accepts this engine's format-1 MIDI via `renderMidi`,
`renderFlac`, `renderMp3`, and `renderOgg`. Rendering is synchronous unless
called through the worker. WAV contains 16-bit stereo PCM, FLAC is lossless,
and MP3 and OGG Vorbis are lossy. The compressed formats are encoded from
the same 16-bit PCM render. Optional
`{ sampleRate, maxSeconds }` defaults to 44100 Hz and 600 seconds. Missing
SoundFont presets, nonzero MIDI ports, unsupported MIDI events, and output
longer than the configured maximum are rejected. This is offline rendering,
not streaming playback; long scores use substantial memory. The audio follows
the compatibility MIDI renderer, not MuseScore's current playback engine.
For incremental float PCM, `renderer.startMidi(midi, soundfont)` returns a
stream with `read(frameCount)` and `close()` methods; starting another render
closes the previous stream. The worker also supports `exportMusicXmlWav` and
`synthMusicXmlAudio` for uncompressed MusicXML input. Worker synthesis returns
an asynchronous iterator function producing 512-frame, 44.1 kHz planar float32
stereo chunks. Call it with `true` to cancel; starting another synthesis
invalidates earlier worker iterators.

## Partial WebMScore-shaped interface

`webmscore.mjs` provides an experimental subset of the original async API:

```js
import WebMscore from './webmscore.mjs';

const score = await WebMscore.load('mscz', bytes);
try {
    const pages = await score.npages();
    const svg = await score.saveSvg(0);
    const png = await score.savePng(0);
    const pdf = await score.savePdf();
    const xml = await score.saveXml();
    const midi = await score.saveMidi();
    await score.setSoundFont(soundfont);
    const wav = await score.saveAudio('wav');
} finally {
    score.destroy();
}
```

    For the browser worker version of this interface:

    ```js
    import WebMscoreWorker from './webmscore-worker-client.mjs';

    const score = await WebMscoreWorker.load('mscz', bytes);
    try {
        const svg = await score.saveSvg();
    } finally {
        await score.destroy(false);
    }
    ```

    Each instance has its own worker and SoundFont. Inputs are copied rather than
    detached. Engraving runs in the worker; PNG rasterization and PDF assembly run
    in the calling browser context. `destroy()` destroys the score, while
    `destroy(false)` terminates the worker and rejects pending requests.

`load` accepts `mscz`, standalone `mscx`, `xml`, `musicxml`, `mxl`, `gp`,
`gpx`, `gtp`, `gp3`, `gp4`, `gp5`, `ptb`, `mid`, `midi`, and `kar`. Guitar Pro and PowerTab files are imported into a native
score and may not preserve unsupported Guitar Pro features or resources.
As with other inputs, malformed or unsupported content can abort the engine.
Plain MSCX input is wrapped in a new MSCZ container without external resources;
MuseScore 4's uncompressed `<files>` containers are also accepted.
`saveMsc('mscx')` preserves unchanged MSCX input or exports a MuseScore 4
uncompressed container with score, style, excerpt, and JSON files. Export
omits thumbnails and rejects resources it cannot represent, including images,
attached audio, and custom chord lists. The subset also supports
`ready`, `version`, `setLogLevel`, `title`, `titleFilenameSafe`, `saveMsc` for unchanged MSCZ
input, `metadata` / `saveMetadata`, measure and segment positions, excerpt selection, and
`saveMxl`, plus `synthAudio` / `synthAudioBatch` for 44.1 kHz planar float PCM
chunks. `savePng` rasterizes SVG at 96 DPI using browser canvas or, in Node.js,
the `@resvg/resvg-wasm` dependency. Node.js loads the embedded score fonts into
the rasterizer; its output can differ from browser canvas. Both inherit SVG's
font and drawing limitations and do not match MuseScore's PNG resolution.
`savePdf` creates a multipage PDF containing rasterized 96-DPI page images,
not vector notation. It requires `pdf-lib.mjs` alongside `webmscore.mjs`,
uses the same rendering limitations as PNG, requires browser canvas or Node.js,
and can use substantial memory for long scores. The build also copies
`pdf-lib.LICENSE.md`; include it when distributing the PDF library.
It retains a private copy of the input and reloads the score for each export;
it does not retain an editable engine score. Passing `false` as the fourth
argument to `load` skips layout during loading, metadata, and MIDI export;
metadata reports zero pages, and page-dependent operations perform layout on
demand. This reload-based implementation does not guarantee the speedup of
the original boost mode. The third `load` argument accepts an array (or a
promise of an array) of TrueType or OpenType font bytes. Each score with custom
fonts uses a separate engine, so fonts do not leak to other scores; font
collections and non-scalable fonts are rejected. Font substitution and SVG
rendering remain experimental. MIDI input is experimental: format 0 and 1
notes are quantized to 64th notes and imported through MusicXML. Channel 10
supports General MIDI percussion notes 35-81, except notes 52 and 62, whose
custom noteheads cannot be preserved. Other percussion notes are rejected.
Tempo, meter, key, initial program, volume, pan, note velocity, and unambiguously
matched lyric syllables are supported. KAR input also accepts basic karaoke
headers and lyric text. Unsupported metadata, lyric line breaks,
expressive controllers, nonzero MIDI ports, and notes too short after
quantization are rejected. Meter and key changes must fall on measure
boundaries. Input is limited to 64 parts, 4,096 measures, 100,000 notes, and
32 simultaneous notes per part. This import is not equivalent to MuseScore's
Qt-based importer.
`saveMsc` can also export imported MusicXML as MSCZ or MSCX.
Real-time playback is also not implemented.
`generateExcerpts` creates parts for visible instruments if the score has no
existing excerpts. Generation rejects MSCZ resources it cannot preserve,
including embedded images and automation, rather than silently dropping them.
Selecting an excerpt exports it as an independent score for the supported
rendering and playback operations. Selection preserves the chord list and the
excerpt's audio and view settings, falling back to the master settings when no
excerpt settings are present. It rejects embedded images, nonempty automation,
and archive resources it cannot preserve, including attached audio.
This interface is not a drop-in
replacement for WebMScore. Synthesis is limited to 600 seconds and batch sizes
to 1024 chunks. Starting another synthesis resets the shared stream used by
existing WebMScore-shaped iterators.
Positions use SVG viewBox coordinates and expanded-repeat playback times in
milliseconds. A score whose playback elements cannot be mapped to displayed
elements is rejected rather than returning incorrect positions. Position times
do not include compatibility MIDI's caesura adjustments and may differ from
rendered audio for scores with caesuras. Zero-width segments do not receive
playback events.

`setLogLevel(0 | 1 | 2)` controls the score engine's logging (off, normal, or
debug). If it is not called, engine logging is disabled after the first
successful `load`, as in WebMScore. FluidSynth and explicit error reporting are
not controlled by this setting.

For the browser audio test, serve the repository root and open
`test-audio-browser.html?soundfont=...`, where the parameter is a URL to a
test SoundFont served from the same origin.

The generated build contains MuseScore code and fonts; consult the upstream
project, FluidSynth, and font licenses before distributing it.
