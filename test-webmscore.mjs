import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import { imagePng, imageScore as makeImageScore } from './test-image-fixture.mjs';

function decodePng(bytes) {
    assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16);
    const height = view.getUint32(20);
    assert.equal(view.getUint8(24), 8);
    assert.equal(view.getUint8(25), 6);
    const chunks = [];
    for (let offset = 8; offset < bytes.length;) {
        const size = view.getUint32(offset);
        const type = new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8));
        if (type === 'IDAT') chunks.push(bytes.subarray(offset + 8, offset + 8 + size));
        offset += size + 12;
        if (type === 'IEND') break;
    }
    const raw = inflateSync(Buffer.concat(chunks));
    const stride = width * 4;
    assert.equal(raw.length, (stride + 1) * height);
    const pixels = new Uint8Array(stride * height);
    for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)];
        assert.ok(filter <= 4);
        for (let x = 0; x < stride; x++) {
            const left = x >= 4 ? pixels[y * stride + x - 4] : 0;
            const above = y ? pixels[(y - 1) * stride + x] : 0;
            const upperLeft = y && x >= 4 ? pixels[(y - 1) * stride + x - 4] : 0;
            let prediction = 0;
            if (filter === 1) prediction = left;
            if (filter === 2) prediction = above;
            if (filter === 3) prediction = Math.floor((left + above) / 2);
            if (filter === 4) {
                const p = left + above - upperLeft;
                const a = Math.abs(p - left), b = Math.abs(p - above), c = Math.abs(p - upperLeft);
                prediction = a <= b && a <= c ? left : b <= c ? above : upperLeft;
            }
            pixels[y * stride + x] = (raw[y * (stride + 1) + x + 1] + prediction) & 255;
        }
    }
    return { width, height, pixels };
}

const [muse, build, soundfontPath] = process.argv.slice(2);
const { default: WebMscore, rasterizePng } = await import(pathToFileURL(join(build, 'webmscore.mjs')).href);
const { createScoreInspector } = await import(pathToFileURL(join(build, 'score-inspector.mjs')).href);
const { createMD4 } = await import(pathToFileURL(join(build, 'resource-hash.mjs')).href);
const { PDFDocument, PDFName } = await import(pathToFileURL(join(build, 'pdf-lib.mjs')).href);
const scoreBytes = await readFile(join(muse, 'src', 'engraving', 'tests', 'timesig_data', 'endOfMeasureMMRChange.mscz'));
const original = Uint8Array.from(scoreBytes);
const otherBytes = await readFile(join(muse, 'demos', 'Amazing_grace.mscz'));
const mscxBytes = await readFile(join(muse, 'src', 'engraving', 'tests', 'timesig_data', 'endOfMeasureTie.mscx'));

await WebMscore.ready;
assert.equal(await WebMscore.version(), 470);
await assert.rejects(() => WebMscore.setLogLevel(-1), RangeError);
await assert.rejects(() => WebMscore.setLogLevel(1.5), RangeError);
await WebMscore.setLogLevel(0);
const fixtureInspector = await createScoreInspector();
const imageId = (await createMD4()).init().update(imagePng).digest();
const imageScore = await WebMscore.load('mscz',
    makeImageScore(fixtureInspector, mscxBytes, `${imageId}.png`, imagePng));
try {
    let imagePage = -1;
    let imageSvg;
    for (let page = 0; page < await imageScore.npages(); page++) {
        const svg = await imageScore.saveSvg(page);
        if (svg.includes('data:image/png;base64,')) {
            imagePage = page;
            imageSvg = svg;
            break;
        }
    }
    assert.ok(imagePage >= 0, 'embedded PNG was not found on any page');
    const withImage = decodePng(await imageScore.savePng(imagePage));
    const withoutImage = decodePng(await rasterizePng(imageSvg.replace(/<image\b[^>]*\/>/g, ''), false));
    assert.equal(withImage.width, withoutImage.width);
    assert.equal(withImage.height, withoutImage.height);
    let changed = 0;
    for (let i = 0; i < withImage.pixels.length; i += 4) {
        if (withImage.pixels[i] !== withoutImage.pixels[i]
            || withImage.pixels[i + 1] !== withoutImage.pixels[i + 1]
            || withImage.pixels[i + 2] !== withoutImage.pixels[i + 2]
            || withImage.pixels[i + 3] !== withoutImage.pixels[i + 3]) changed++;
    }
    assert.ok(changed > 100, 'embedded PNG did not affect the rendered pixels');
} finally {
    imageScore.destroy();
}
await assert.rejects(() => WebMscore.load('midi', scoreBytes), /MIDI import: invalid header/);
await assert.rejects(() => WebMscore.load('unknown', scoreBytes), /Unsupported score input format/);
await assert.rejects(() => WebMscore.load('mscz', 'invalid'), TypeError);
await assert.rejects(() => WebMscore.load('mscz', scoreBytes, [new Uint8Array([0])]), /invalid custom font/);
await assert.rejects(() => WebMscore.load('mscz', scoreBytes, ['font']), TypeError);
await assert.rejects(() => WebMscore.load('mscz', scoreBytes, [new Uint8Array()]), /font is empty/);
await assert.rejects(() => WebMscore.load('mscz', scoreBytes, [], 'no'), TypeError);
function midiFixture(events) {
    const length = events.length;
    return new Uint8Array([
        0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 1, 0xe0,
        0x4d, 0x54, 0x72, 0x6b, length >>> 24, (length >>> 16) & 255, (length >>> 8) & 255, length & 255,
        ...events,
    ]);
}
function midiFormat1(tracks) {
    const bytes = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, tracks.length, 1, 0xe0];
    for (const events of tracks) {
        const length = events.length;
        bytes.push(0x4d, 0x54, 0x72, 0x6b, length >>> 24, (length >>> 16) & 255,
            (length >>> 8) & 255, length & 255, ...events);
    }
    return new Uint8Array(bytes);
}
function midiNotes(data) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let position = 14;
    const notes = [];
    const variable = () => {
        let value = 0, byte;
        do {
            byte = data[position++];
            value = value * 128 + (byte & 127);
        } while (byte & 128);
        return value;
    };
    while (position < data.length) {
        const end = position + 8 + view.getUint32(position + 4);
        position += 8;
        let tick = 0;
        while (position < end) {
            tick += variable();
            const status = data[position++];
            if (status === 0xff) {
                position++;
                const length = variable();
                position += length;
            } else {
                const kind = status & 0xf0;
                const pitch = data[position++];
                const value = kind === 0xc0 || kind === 0xd0 ? 0 : data[position++];
                if (kind === 0x80 || kind === 0x90) notes.push({ tick, pitch, velocity: value, channel: status & 15 });
            }
        }
    }
    return notes;
}
const midiBytes = midiFixture([
    0, 0xff, 3, 4, 76, 101, 97, 100,
    0, 0xff, 0x51, 3, 7, 0xa1, 0x20,
    0, 0xff, 0x58, 4, 4, 2, 24, 8,
    0, 0xc0, 40,
    0, 0x90, 60, 100,
    0x81, 0x70, 64, 80,
    0x81, 0x70, 0x80, 60, 0,
    0x81, 0x70, 64, 0,
    120, 0x90, 67, 90,
    0x8a, 0x28, 0x80, 67, 0,
    0, 0xff, 0x2f, 0,
]);
const upstreamMidi = await WebMscore.load('midi', await readFile(join(muse, 'test', 'MIDI1.MID')));
try {
    assert.equal((await upstreamMidi.metadata()).measures, 4);
    const steps = [...(await upstreamMidi.saveXml()).matchAll(/<step>([A-G])<\/step>/g)].map(match => match[1]);
    assert.deepEqual(steps, ['C', 'D', 'E', 'F', 'G', 'F', 'E', 'D', 'C', 'B', 'A', 'G', 'F', 'E', 'D', 'C']);
    assert.ok((await upstreamMidi.saveSvg()).startsWith('<svg '));
} finally {
    upstreamMidi.destroy();
}
const drumBytes = midiFixture([
    0, 0x99, 36, 100,
    0, 42, 80,
    0x83, 0x60, 0x89, 36, 0,
    0, 42, 0,
    0, 0x99, 38, 90,
    0, 35, 70,
    0, 44, 60,
    0, 46, 50,
    0x83, 0x60, 0x89, 38, 0,
    0, 35, 0,
    0, 44, 0,
    0, 46, 0,
    0, 0xff, 0x2f, 0,
]);
const drumScore = await WebMscore.load('midi', drumBytes);
try {
    assert.equal((await drumScore.metadata()).parts[0].hasDrumStaff, 'true');
    const xml = await drumScore.saveXml();
    assert.match(xml, /<unpitched>/);
    for (const pitch of [36, 37, 39, 43, 45, 47]) {
        assert.match(xml, new RegExp(`<midi-unpitched>${pitch}</midi-unpitched>`));
    }
    assert.match(xml, /<notehead>x<\/notehead>/);
    assert.match(xml, /<notehead>circle-x<\/notehead>/);
    assert.ok((await drumScore.saveSvg()).startsWith('<svg '));
    const notes = midiNotes(await drumScore.saveMidi()).filter(note => note.velocity > 0);
    notes.sort((a, b) => a.pitch - b.pitch);
    assert.deepEqual(notes.map(({ pitch, velocity, channel }) => [pitch, velocity, channel]),
        [[35, 70, 9], [36, 100, 9], [38, 90, 9], [42, 80, 9], [44, 60, 9], [46, 50, 9]]);
    for (const note of notes) {
        assert.ok(Math.abs(note.tick - ([36, 42].includes(note.pitch) ? 0 : 480)) <= 1);
    }
} finally {
    drumScore.destroy();
}
await assert.rejects(() => WebMscore.load('midi', midiFixture([
    0, 0x99, 52, 100, 0x83, 0x60, 0x89, 52, 0, 0, 0xff, 0x2f, 0,
])), /unsupported percussion note 52/);
const drumPitches = Array.from({ length: 47 }, (_, index) => index + 35).filter(pitch => pitch !== 52 && pitch !== 62);
const drumEvents = drumPitches.flatMap(pitch => [0, 0x99, pitch, 90, 60, 0x89, pitch, 0]);
const kitScore = await WebMscore.load('midi', midiFixture([...drumEvents, 0, 0xff, 0x2f, 0]));
try {
    const notes = midiNotes(await kitScore.saveMidi()).filter(note => note.velocity > 0);
    assert.deepEqual(notes.map(note => note.pitch), drumPitches);
    assert.ok(notes.every(note => note.channel === 9 && note.velocity === 90));
    for (const [index, note] of notes.entries()) assert.ok(Math.abs(note.tick - index * 60) <= 1);
    assert.ok((await kitScore.saveSvg()).startsWith('<svg '));
} finally {
    kitScore.destroy();
}
const mixedLyrics = midiFormat1([
    [0, 0x90, 60, 90, 0x83, 0x60, 0x80, 60, 0, 0, 0xff, 0x2f, 0],
    [0, 0x99, 36, 90, 0x83, 0x60, 0x89, 36, 0, 0, 0xff, 0x2f, 0],
    [0, 0xff, 5, 2, 72, 105, 0, 0xff, 0x2f, 0],
]);
const mixedScore = await WebMscore.load('midi', mixedLyrics);
try {
    assert.match(await mixedScore.saveXml(), /<text>Hi<\/text>/);
    assert.equal((await mixedScore.metadata()).parts.filter(part => part.hasDrumStaff === 'true').length, 1);
} finally {
    mixedScore.destroy();
}
for (const format of ['mid', 'midi']) {
    const midiScore = await WebMscore.load(format, midiBytes);
    try {
        assert.equal((await midiScore.metadata()).measures, 2);
        const xml = await midiScore.saveXml();
        assert.match(xml, /<part-name>Lead<\/part-name>/);
        assert.match(xml, /<midi-program>41<\/midi-program>/);
        assert.match(xml, /<step>C<\/step>/);
        assert.match(xml, /<step>E<\/step>/);
        assert.match(xml, /<step>G<\/step>/);
        assert.match(xml, /<tie type="start"\/>/);
        assert.match(xml, /<tie type="stop"\/>/);
        const renderedMidi = await midiScore.saveMidi();
        assert.equal(new TextDecoder().decode(renderedMidi.subarray(0, 4)), 'MThd');
        const actualNotes = midiNotes(renderedMidi);
        assert.deepEqual(actualNotes.map(({ pitch, velocity }) => [pitch, velocity]),
            [[60, 100], [64, 80], [60, 0], [64, 0], [67, 90], [67, 0]]);
        for (const [index, tick] of [0, 240, 480, 720, 840, 2160].entries()) {
            assert.ok(Math.abs(actualNotes[index].tick - tick) <= 1);
        }
        assert.ok((await midiScore.saveSvg()).startsWith('<svg '));
    } finally {
        midiScore.destroy();
    }
}
const multitrackMidi = midiFormat1([
    [0, 0xff, 0x58, 4, 4, 2, 24, 8, 0x8f, 0, 0xff, 0x58, 4, 3, 2, 24, 8, 0, 0xff, 0x2f, 0],
    [0, 0x90, 60, 90, 0x83, 0x60, 0x80, 60, 0, 0x8b, 0x20, 0x90, 62, 90,
        0x83, 0x60, 0x80, 62, 0, 0, 0xff, 0x2f, 0],
]);
const fastMidi = await WebMscore.load('midi', multitrackMidi, [], false);
try {
    assert.equal((await fastMidi.metadata()).pages, 0);
    assert.equal((await fastMidi.metadata()).measures, 2);
    assert.match(await fastMidi.saveXml(), /<beats>3<\/beats>/);
    assert.equal(await fastMidi.npages(), 1);
    const reopenedMidi = await WebMscore.load('mscz', await fastMidi.saveMsc());
    try {
        assert.equal((await reopenedMidi.metadata()).measures, 2);
    } finally {
        reopenedMidi.destroy();
    }
} finally {
    fastMidi.destroy();
}
const lyricMidi = midiFormat1([
    [0, 0xff, 5, 4, 72, 101, 108, 45, 0x83, 0x60, 0xff, 5, 2, 108, 111, 0, 0xff, 0x2f, 0],
    [0, 0x90, 60, 90, 0x83, 0x60, 0x80, 60, 0, 0, 0x90, 62, 90,
        0x83, 0x60, 0x80, 62, 0, 0, 0xff, 0x2f, 0],
]);
const lyricScore = await WebMscore.load('midi', lyricMidi);
try {
    const xml = await lyricScore.saveXml();
    assert.match(xml, /<syllabic>begin<\/syllabic>[\s\S]*?<text>Hel<\/text>/);
    assert.match(xml, /<syllabic>end<\/syllabic>[\s\S]*?<text>lo<\/text>/);
} finally {
    lyricScore.destroy();
}
const karaoke = midiFixture([
    0, 0xff, 1, 19, ...new TextEncoder().encode('@KMIDI KARAOKE FILE'),
    0, 0xff, 1, 6, ...new TextEncoder().encode('@TSong'),
    0, 0xff, 1, 4, ...new TextEncoder().encode('Sing'),
    0, 0x90, 60, 90, 0x83, 0x60, 0x80, 60, 0, 0, 0xff, 0x2f, 0,
]);
const karaokeScore = await WebMscore.load('kar', karaoke);
try {
    assert.equal(await karaokeScore.title(), 'Song');
    assert.match(await karaokeScore.saveXml(), /<text>Sing<\/text>/);
} finally {
    karaokeScore.destroy();
}
await assert.rejects(() => WebMscore.load('midi', midiFixture([
    0, 0x90, 60, 100, 1, 0x80, 60, 0, 0, 0xff, 0x2f, 0,
])), /too short after quantization/);
await assert.rejects(() => WebMscore.load('midi', midiFixture([
    0, 0xb0, 64, 127, 0, 0xff, 0x2f, 0,
])), /expressive MIDI/);
await assert.rejects(() => WebMscore.load('midi', midiFixture([
    0, 0x90, 60, 100, 0, 0xff, 0x2f, 0,
])), /unterminated notes/);
await assert.rejects(() => WebMscore.load('midi', midiFixture([
    0, 0x90, 60, 100, 0x83, 0x60, 0xff, 0x58, 4, 3, 2, 24, 8,
    0x83, 0x60, 0x80, 60, 0, 0, 0xff, 0x2f, 0,
])), /measure boundary/);
await assert.rejects(() => WebMscore.load('kar', midiFixture([
    0, 0xff, 1, 2, 47, 65, 0, 0x90, 60, 90, 0x83, 0x60, 0x80, 60, 0,
    0, 0xff, 0x2f, 0,
])), /lyric line break/);
await assert.rejects(() => WebMscore.load('midi', midiFormat1([
    [0, 0xff, 5, 1, 65, 0, 0xff, 0x2f, 0],
    [0, 0x90, 60, 90, 0x83, 0x60, 0x80, 60, 0, 0, 0xff, 0x2f, 0],
    [0, 0x91, 64, 90, 0x83, 0x60, 0x81, 64, 0, 0, 0xff, 0x2f, 0],
])), /unambiguously/);
await assert.rejects(() => WebMscore.load('midi', midiFixture([
    0, 0x90, 60, 90, 0x83, 0x60, 0x80, 60, 0,
])), /missing end-of-track/);
await assert.rejects(() => WebMscore.load('midi', midiFixture([
    0, 0xff, 0x21, 1, 1, 0, 0xff, 0x2f, 0,
])), /multiple MIDI ports/);
const fallbackScoreBytes = new TextEncoder().encode(new TextDecoder().decode(mscxBytes).replace(
    '<Measure>', '<VBox><height>10</height><Text><style>title</style><text>AƀB</text></Text></VBox><Measure>'));
const fontlessScore = await WebMscore.load('mscx', fallbackScoreBytes);
await assert.rejects(() => fontlessScore.saveSvg(), /missing font glyph/);
const freeSerif = new Uint8Array(await readFile(join(muse, 'fonts', 'FreeSerif.ttf')));
const fontScore = await WebMscore.load('mscx', fallbackScoreBytes, Promise.resolve([freeSerif]));
try {
    const svg = await fontScore.saveSvg();
    assert.match(svg, /font-family="[^"]+,[^"]+"/);
    assert.match(svg, /AƀB/);
    assert.deepEqual([...((await fontScore.savePng()).subarray(0, 8))], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.equal(new TextDecoder().decode((await fontScore.saveMidi()).subarray(0, 4)), 'MThd');
    await WebMscore.setLogLevel(0);
    await assert.rejects(() => fontlessScore.saveSvg(), /missing font glyph/);
} finally {
    fontScore.destroy();
    fontlessScore.destroy();
}
await assert.rejects(() => WebMscore.load('mscx', new TextEncoder().encode('<invalid/>')), /failed to load score/);
await assert.rejects(() => WebMscore.load('gp', new Uint8Array(31)), /truncated/);
await assert.rejects(() => WebMscore.load('gp', new Uint8Array(32)), /unsupported Guitar Pro/);
const guitarDir = join(muse, 'src', 'importexport', 'guitarpro', 'tests', 'data');
const malformedGuitar = new Uint8Array(await readFile(join(guitarDir, 'tempo.gp5')));
malformedGuitar[0] = 255;
await assert.rejects(() => WebMscore.load('gp5', malformedGuitar), /header length/);
for (const format of ['gp', 'gpx', 'gp3', 'gp4', 'gp5']) {
    const data = await readFile(join(guitarDir, `tempo.${format}`));
    const guitar = await WebMscore.load(format, data);
    try {
        assert.equal((await guitar.metadata()).measures, 3);
        const xml = await guitar.saveXml();
        const reference = await WebMscore.load('mscx', await readFile(join(guitarDir, `tempo.${format}-ref.mscx`)));
        try {
            const pitches = text => [...text.matchAll(/<pitch>[\s\S]*?<\/pitch>/g)].map(match => match[0]);
            assert.ok(pitches(xml).length > 0);
            assert.deepEqual(pitches(xml), pitches(await reference.saveXml()));
        } finally {
            reference.destroy();
        }
        const gtp = await WebMscore.load('gtp', await readFile(join(guitarDir, 'tempo.gp5')));
        assert.equal((await gtp.metadata()).measures, 3);
        gtp.destroy();
        const powerTab = await WebMscore.load('ptb', await readFile(join(guitarDir, 'ptb-baseline.ptb')));
        assert.equal((await powerTab.metadata()).parts.length, 2);
        assert.equal((await powerTab.saveXml()).match(/<pitch>/g).length, 2);
        powerTab.destroy();
        assert.equal(new TextDecoder().decode((await guitar.saveMidi()).subarray(0, 4)), 'MThd');
        const restored = await WebMscore.load('mscz', await guitar.saveMsc());
        try {
            assert.equal((await restored.metadata()).measures, 3);
            assert.match(await restored.saveXml(), /<pitch>/);
        } finally {
            restored.destroy();
        }
    } finally {
        guitar.destroy();
    }
}
const originalMscx = Uint8Array.from(mscxBytes);
const nativeXml = await WebMscore.load('mscx', mscxBytes);
mscxBytes.fill(0);
assert.deepEqual(await nativeXml.saveMsc('mscx'), originalMscx);
const nativeXmlCopy = await nativeXml.saveMsc('mscx');
nativeXmlCopy.fill(0);
assert.deepEqual(await nativeXml.saveMsc('mscx'), originalMscx);
assert.ok((await nativeXml.saveSvg()).startsWith('<svg '));
assert.match(await nativeXml.saveXml(), /<score-partwise\b/);
assert.equal(new TextDecoder().decode((await nativeXml.saveMidi()).subarray(0, 4)), 'MThd');
const packed = await nativeXml.saveMsc();
assert.equal(new TextDecoder().decode(packed.subarray(0, 2)), 'PK');
const packedView = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
assert.equal(packedView.getUint32(packed.length - 22, true), 0x06054b50);
assert.equal(packedView.getUint16(packed.length - 2, true), 0);
const reopened = await WebMscore.load('mscz', packed);
assert.equal(await reopened.title(), await nativeXml.title());
assert.equal(await reopened.npages(), await nativeXml.npages());
reopened.destroy();
nativeXml.destroy();
const score = await WebMscore.load('mscz', scoreBytes);
scoreBytes.fill(0);
const fastScore = await WebMscore.load('mscz', original, [], false);
const fastMetadata = await fastScore.metadata();
assert.equal(fastMetadata.measures, 3);
assert.equal(fastMetadata.title, 'Untitled score');
assert.equal(fastMetadata.pages, 0);
assert.deepEqual(fastMetadata, { ...await score.metadata(), pages: 0 });
assert.deepEqual(await fastScore.saveMidi(), await score.saveMidi());
assert.deepEqual(await fastScore.saveMidi(false, false), await score.saveMidi(false, false));
assert.equal(await fastScore.npages(), 1);
assert.ok((await fastScore.saveSvg()).startsWith('<svg '));
fastScore.destroy();
const other = await WebMscore.load('mscz', otherBytes);
const fastOther = await WebMscore.load('mscz', otherBytes, [], false);
assert.deepEqual(await fastOther.saveMidi(), await other.saveMidi());
assert.deepEqual(await fastOther.metadata(), { ...await other.metadata(), pages: 0 });
fastOther.destroy();
assert.equal(await score.npages(), 1);
assert.equal(await score.title(), 'Untitled score');
assert.equal(await score.titleFilenameSafe(), 'Untitled_score');
const metadata = await score.metadata();
assert.equal(metadata.title, 'Untitled score');
assert.equal(metadata.composer, 'Composer / arranger');
assert.equal(metadata.fileVersion, 470);
assert.equal(metadata.pages, 1);
assert.equal(metadata.measures, 3);
assert.equal(metadata.timesig, '6/8');
assert.ok(metadata.duration > 0);
assert.equal(metadata.parts.length, 2);
assert.ok(metadata.parts.every(part => typeof part.program === 'number' && typeof part.instrumentId === 'string'));
assert.ok(metadata.pageFormat.width > 0 && metadata.pageFormat.height > 0);
assert.ok(metadata.textFramesData.titles.includes('Untitled score'));
assert.equal(metadata.excerpts.length, 2);
assert.deepEqual(metadata.excerpts.map(excerpt => excerpt.id), [0, 1]);
assert.ok(metadata.excerpts.every(excerpt => excerpt.title && excerpt.parts.length === 1));
assert.deepEqual(metadata.excerpts.map(excerpt => excerpt.parts[0].program), [73, 73]);
assert.deepEqual(JSON.parse(await score.saveMetadata()), metadata);
await score.generateExcerpts();
assert.deepEqual(await score.saveMsc(), original);
const measurePositions = await score.measurePositions();
const segmentPositions = await score.segmentPositions();
assert.ok(measurePositions.elements.length > 0 && measurePositions.events.length > 0);
assert.ok(segmentPositions.elements.length >= measurePositions.elements.length);
assert.deepEqual(measurePositions.events.map(event => event.position), [0, 1500, 2250]);
assert.deepEqual(segmentPositions.events.map(event => event.position), [0, 1500, 2250, 2750, 3250]);
assert.deepEqual(measurePositions.pageSize, { width: 9924, height: 14028 });
assert.deepEqual(JSON.parse(await score.savePositions()), measurePositions);
await assert.rejects(() => score.savePositions('segments'), TypeError);
assert.equal(await other.npages(), 2);
const otherMetadata = await other.metadata();
assert.equal(otherMetadata.title, 'AMAZING GRACE');
assert.equal(otherMetadata.hasLyrics, 'true');
assert.match(otherMetadata.lyrics, /^Amazing grace how sweet the sound/);
assert.equal(otherMetadata.timesig, '9/8');
assert.equal(otherMetadata.parts.length, 4);
assert.equal(otherMetadata.pageFormat.width, 210);
const otherPositions = await other.measurePositions();
assert.equal(otherPositions.elements.length, 17);
assert.ok(otherPositions.elements.some(element => element.page === 1));
const generated = await WebMscore.load('mscz', otherBytes);
assert.equal((await generated.metadata()).excerpts.length, 0);
await assert.rejects(() => generated.setExcerptId(4), /out of range/);
assert.equal((await generated.metadata()).excerpts.length, 0);
assert.deepEqual(await generated.saveMsc(), new Uint8Array(otherBytes));
await generated.setExcerptId(2);
assert.equal(await generated.getExcerptId(), 2);
assert.equal((await generated.metadata()).excerpts.length, 4);
await generated.setExcerptId(-1);
await generated.generateExcerpts();
const generatedMetadata = await generated.metadata();
assert.equal(generatedMetadata.excerpts.length, 4);
assert.ok(generatedMetadata.excerpts.every(excerpt => excerpt.parts.length === 1));
assert.equal(generatedMetadata.lyrics, otherMetadata.lyrics);
const generatedBytes = await generated.saveMsc();
const generatedXml = await generated.saveXml();
await generated.setExcerptId(2);
const partXml = await generated.saveXml();
const noteSignatures = xml => (xml.match(/<note(?:\s[^>]*)?>[\s\S]*?<\/note>/g) || []).map(note =>
    (note.match(/<pitch>[\s\S]*?<\/pitch>|<rest\s*\/>|<duration>[^<]+<\/duration>|<tie\s[^>]*\/>/g) || []).join(''));
const masterPart = generatedXml.match(/<part id="P3">[\s\S]*?<\/part>/);
assert.ok(masterPart);
assert.ok(noteSignatures(masterPart[0]).length > 0);
assert.deepEqual(noteSignatures(partXml), noteSignatures(masterPart[0]));
const generatedPart = await WebMscore.load('mscz', await generated.saveMsc());
assert.equal((await generatedPart.metadata()).parts.length, 1);
generatedPart.destroy();
await generated.setExcerptId(-1);
await generated.generateExcerpts();
assert.deepEqual(await generated.saveMsc(), generatedBytes);
const generatedReopened = await WebMscore.load('mscz', generatedBytes);
assert.deepEqual((await generatedReopened.metadata()).excerpts, generatedMetadata.excerpts);
generatedReopened.destroy();
generated.destroy();
const tablatureBytes = await readFile(join(muse, 'src', 'engraving', 'tests', 'capo_data', 'capo_bend.mscx'));
const tablature = await WebMscore.load('mscx', tablatureBytes);
await tablature.setExcerptId(0);
const tablaturePart = await WebMscore.load('mscz', await tablature.saveMsc());
const tablatureMetadata = await tablaturePart.metadata();
assert.equal(tablatureMetadata.parts.length, 1);
assert.equal(tablatureMetadata.parts[0].hasPitchedStaff, 'true');
assert.equal(tablatureMetadata.parts[0].hasTabStaff, 'true');
assert.ok((await tablaturePart.saveXml()).includes('<note'));
tablaturePart.destroy();
tablature.destroy();
assert.equal(await score.getExcerptId(), -1);
await score.setExcerptId(-1);
await assert.rejects(() => score.setExcerptId(-2), RangeError);
await score.setExcerptId(0);
assert.equal(await score.getExcerptId(), 0);
const excerptPdf = await PDFDocument.load(await score.savePdf());
assert.equal(excerptPdf.getPageCount(), await score.npages());
assert.equal((await score.metadata()).parts.length, 2);
assert.ok((await score.saveSvg()).startsWith('<svg '));
const [excerptPng, concurrentPng] = await Promise.all([score.savePng(), score.savePng()]);
assert.deepEqual(excerptPng, concurrentPng);
assert.ok(decodePng(excerptPng).pixels.some((value, i) => i % 4 === 3 && value > 0));
assert.ok((await score.measurePositions()).events.length > 0);
assert.match(await score.saveXml(), /<score-partwise\b/);
assert.equal(new DataView((await score.saveMidi()).buffer).getUint16(10), 2);
const partOne = await WebMscore.load('mscz', await score.saveMsc());
assert.equal((await partOne.metadata()).parts.length, 1);
assert.equal((await partOne.metadata()).parts[0].name, 'Flute 1');
partOne.destroy();
await score.setExcerptId(1);
assert.equal(await score.getExcerptId(), 1);
const partTwo = await WebMscore.load('mscz', await score.saveMsc());
assert.equal((await partTwo.metadata()).parts.length, 1);
assert.equal((await partTwo.metadata()).parts[0].name, 'Flute 2');
partTwo.destroy();
const partTwoXml = await WebMscore.load('mscx', await score.saveMsc('mscx'));
assert.equal((await partTwoXml.metadata()).parts[0].name, 'Flute 2');
partTwoXml.destroy();
await assert.rejects(() => score.setExcerptId(2), /out of range/);
assert.equal(await score.getExcerptId(), 1);
await score.setExcerptId(-1);
assert.deepEqual(await score.saveMsc(), original);
const mscz = await score.saveMsc();
mscz.fill(0);
assert.deepEqual(await score.saveMsc(), original);
const scoreMscx = await score.saveMsc('mscx');
const restoredMscx = await WebMscore.load('mscx', scoreMscx);
assert.deepEqual(await restoredMscx.metadata(), await score.metadata());
restoredMscx.destroy();
await assert.rejects(() => score.saveMsc('invalid'), /Only MSCZ/);
const musicXml = await score.saveXml();
assert.match(musicXml, /<score-partwise\b/);
const mxl = await score.saveMxl();
assert.equal(new TextDecoder().decode(mxl.subarray(0, 2)), 'PK');
const compressed = await WebMscore.load('mxl', mxl);
assert.equal(await compressed.npages(), 1);
assert.match(await compressed.saveXml(), /<score-partwise\b/);
assert.equal(new TextDecoder().decode((await compressed.saveMxl()).subarray(0, 2)), 'PK');
compressed.destroy();
const imported = await WebMscore.load('musicxml', new TextEncoder().encode(musicXml));
const fastImported = await WebMscore.load('musicxml', new TextEncoder().encode(musicXml), [], false);
assert.equal((await fastImported.metadata()).measures, 3);
assert.deepEqual(await fastImported.saveMidi(), await imported.saveMidi());
fastImported.destroy();
const changedTitleXml = musicXml.replace('>Untitled score</credit-words>', '>Visible/Title</credit-words>');
assert.notEqual(changedTitleXml, musicXml);
const changedTitle = await WebMscore.load('xml', new TextEncoder().encode(changedTitleXml));
assert.equal(await changedTitle.title(), 'Visible/Title');
assert.equal(await changedTitle.titleFilenameSafe(), 'Visible_Title');
changedTitle.destroy();
assert.equal(await imported.npages(), 1);
assert.match(await imported.saveXml(), /<score-partwise\b/);
assert.equal((await imported.metadata()).title, 'Untitled score');
assert.ok((await imported.measurePositions()).elements.length > 0);
assert.ok((await imported.saveSvg()).startsWith('<svg '));
assert.equal(new TextDecoder().decode((await imported.saveMidi()).subarray(0, 4)), 'MThd');
const importedMscz = await imported.saveMsc();
const importedMscx = await WebMscore.load('mscx', await imported.saveMsc('mscx'));
assert.equal((await importedMscx.metadata()).measures, (await imported.metadata()).measures);
importedMscx.destroy();
assert.equal(new TextDecoder().decode(importedMscz.subarray(0, 2)), 'PK');
const importedNative = await WebMscore.load('mscz', importedMscz);
assert.equal(await importedNative.title(), await imported.title());
assert.equal((await importedNative.metadata()).measures, (await imported.metadata()).measures);
assert.equal((await importedNative.metadata()).parts.length, (await imported.metadata()).parts.length);
assert.ok((await importedNative.saveSvg()).startsWith('<svg '));
assert.equal(new TextDecoder().decode((await importedNative.saveMidi()).subarray(0, 4)), 'MThd');
importedNative.destroy();
const legacyImported = await WebMscore.load('musicxml', new TextEncoder().encode(await other.saveXml()));
const legacyNative = await WebMscore.load('mscz', await legacyImported.saveMsc());
const legacyImportedMetadata = await legacyImported.metadata();
const legacyNativeMetadata = await legacyNative.metadata();
assert.equal(legacyNativeMetadata.measures, legacyImportedMetadata.measures);
assert.equal(legacyNativeMetadata.parts.length, legacyImportedMetadata.parts.length);
assert.equal(legacyNativeMetadata.lyrics, legacyImportedMetadata.lyrics);
assert.equal(legacyNativeMetadata.hasLyrics, 'true');
await legacyImported.generateExcerpts();
assert.equal((await legacyImported.metadata()).excerpts.length, legacyImportedMetadata.parts.length);
legacyNative.destroy();
legacyImported.destroy();
const svg = await score.saveSvg();
assert.ok(svg.startsWith('<svg '));
const pdf = await PDFDocument.load(await score.savePdf());
assert.equal(pdf.getPageCount(), 1);
const pdfPage = pdf.getPage(0);
const [, svgWidth, svgHeight] = /^<svg\b[^>]*\bwidth="([\d.]+)in"[^>]*\bheight="([\d.]+)in"/.exec(svg);
assert.ok(Math.abs(pdfPage.getWidth() - Number(svgWidth) * 72) < 0.001);
assert.ok(Math.abs(pdfPage.getHeight() - Number(svgHeight) * 72) < 0.001);
assert.ok(pdfPage.node.Resources().lookup(PDFName.of('XObject')).keys().length > 0);
assert.equal((await PDFDocument.load(await other.savePdf())).getPageCount(), 2);
assert.equal((await PDFDocument.load(await imported.savePdf())).getPageCount(), await imported.npages());
const png = decodePng(await score.savePng());
assert.ok(png.width > 700 && png.height > 1000);
assert.deepEqual([...png.pixels.subarray(0, 4)], [0, 0, 0, 0]);
assert.ok(png.pixels.some((value, i) => i % 4 === 3 && value > 0));
const opaquePng = decodePng(await score.savePng(0, false, false));
assert.deepEqual([...opaquePng.pixels.subarray(0, 4)], [255, 255, 255, 255]);
const backgroundPng = decodePng(await score.savePng(0, true));
assert.deepEqual([...backgroundPng.pixels.subarray(0, 4)], [255, 255, 255, 255]);
await assert.rejects(() => score.savePng(1), /out of range/);
const { renderNodePng } = await import(pathToFileURL(join(build, 'node-png.mjs')).href);
const shapeOnly = decodePng(await renderNodePng(
    '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2"/></svg>', true));
assert.deepEqual([...shapeOnly.pixels.subarray(0, 4)], [0, 0, 0, 255]);
await assert.rejects(() => renderNodePng(
    '<svg xmlns="http://www.w3.org/2000/svg"><text>missing font</text></svg>', true), /unsupported text/);
await assert.rejects(() => score.savePng(0, false, 'yes'), TypeError);
const svgWithBackground = await score.saveSvg(0, true);
assert.ok(svgWithBackground.includes('<rect width="100%" height="100%" fill="white"/>'));
await assert.rejects(() => score.saveSvg(1), /page index is out of range/);
const midi = await score.saveMidi();
assert.equal(new TextDecoder().decode(midi.subarray(0, 4)), 'MThd');
assert.equal(new TextDecoder().decode((await score.saveMidi(false, false)).subarray(0, 4)), 'MThd');
await assert.rejects(() => score.saveMidi(1), TypeError);
assert.equal(WebMscore.hasSoundfont, false);
await assert.rejects(() => score.saveAudio('wav'), /soundfont is not set/i);
await assert.rejects(() => score.saveAudio('aac'), /Only WAV, FLAC, MP3 and OGG/);
if (soundfontPath) {
    const soundfont = await readFile(soundfontPath);
    await score.setSoundFont(soundfont);
    assert.equal(WebMscore.hasSoundfont, true);
    soundfont.fill(0);
    const wav = await score.saveAudio('wav');
    assert.equal(new TextDecoder().decode(wav.subarray(0, 4)), 'RIFF');
    assert.ok(wav.length > 44);
    const flac = await score.saveAudio('flac');
    assert.equal(new TextDecoder().decode(flac.subarray(0, 4)), 'fLaC');
    const streamInfo = new DataView(flac.buffer, flac.byteOffset, flac.byteLength).getBigUint64(18);
    assert.equal(Number(streamInfo >> 44n), 44100);
    assert.equal(Number(streamInfo & 0xfffffffffn), (wav.length - 44) / 4);
    const mp3 = await score.saveAudio('mp3');
    assert.ok(mp3.length > 1000 && mp3[0] === 0xff && (mp3[1] & 0xe0) === 0xe0);
    const ogg = await score.saveAudio('ogg');
    assert.equal(new TextDecoder().decode(ogg.subarray(0, 4)), 'OggS');
    await score.setExcerptId(1);
    assert.equal(new TextDecoder().decode((await score.saveAudio('wav')).subarray(0, 4)), 'RIFF');
    const partNext = await score.synthAudio();
    assert.equal((await partNext()).done, false);
    await score.setExcerptId(-1);
    const importedWav = await imported.saveAudio('wav');
    assert.equal(new TextDecoder().decode(importedWav.subarray(0, 4)), 'RIFF');
    const next = await score.synthAudio();
    const first = await next();
    assert.equal(first.done, false);
    assert.equal(first.startTime, 0);
    assert.equal(first.endTime, 512 / 44100);
    assert.equal(first.chunk.length, 4096);
    const cancelled = await next(true);
    assert.equal(cancelled.done, true);
    assert.equal(cancelled.chunk.length, 4096);
    assert.deepEqual(await next(), { done: true, startTime: -1, endTime: -1, chunk: new Uint8Array() });
    const batch = await score.synthAudioBatch(1, 3);
    const blocks = await batch();
    assert.equal(blocks.length, 3);
    assert.equal(blocks[0].startTime, 1);
    assert.ok(blocks.every(block => !block.done && block.chunk.length === 4096));
    const cancelledBatch = await batch(true);
    assert.ok(cancelledBatch.every(block => block.done));
    const previous = await score.synthAudio();
    assert.equal((await previous()).startTime, 0);
    const reset = await score.synthAudio(1);
    assert.equal((await previous()).startTime, 1);
    assert.equal((await reset()).startTime, 1 + 512 / 44100);
    const shared = await imported.synthAudio(0);
    assert.equal((await previous()).startTime, 0);
    assert.equal((await shared()).startTime, 512 / 44100);
    const finish = await score.synthAudio();
    let frames = 0;
    let last;
    do {
        last = await finish();
        assert.equal(last.chunk.length, 4096);
        frames += 512;
    } while (!last.done && frames < 44100 * 12);
    assert.ok(last.done && frames > 44100 * 4 && frames < 44100 * 12);
    assert.equal((await finish()).chunk.length, 0);
    await assert.rejects(() => score.synthAudio(-1), RangeError);
    await assert.rejects(() => score.synthAudioBatch(0, 0), RangeError);
    const drums = await WebMscore.load('midi', drumBytes);
    try {
        await drums.setSoundFont(await readFile(join(muse, 'share', 'sound', 'FluidR3Mono_GM.sf3')));
        const wav = await drums.saveAudio('wav');
        const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
        let peak = 0;
        for (let offset = 44; offset < wav.length; offset += 2) {
            peak = Math.max(peak, Math.abs(view.getInt16(offset, true)));
        }
        assert.ok(peak > 100, 'imported drum audio is silent');
    } finally {
        drums.destroy();
    }
}
assert.throws(() => score.destroy(false), /shared engine/);
score.destroy();
await assert.rejects(() => score.npages(), /destroyed/);
await assert.rejects(() => score.savePdf(), /destroyed/);
await assert.rejects(() => score.metadata(), /destroyed/);
assert.equal(await other.npages(), 2);
other.destroy();
imported.destroy();
console.log('Experimental WebMscore compatibility checks passed.');
