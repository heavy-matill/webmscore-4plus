import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { appendZipEntry, imagePng, imageScore as makeImageScore } from './test-image-fixture.mjs';

const [muse, build] = process.argv.slice(2);
const { createScoreInspector } = await import(pathToFileURL(join(build, 'score-inspector.mjs')).href);
const messages = [];
const inspector = await createScoreInspector({
    wasmBinary: await readFile(join(build, 'score-engine.wasm')),
    print: line => messages.push(line),
    printErr: line => messages.push(line),
});
const cases = [
    ['src/engraving/tests/chordsymbol_data/add-to-fret.mscz', { version: 460, staves: 1, measures: 1, pages: 1 }],
    ['src/engraving/tests/timesig_data/endOfMeasureMMRChange.mscz', { version: 470, staves: 2, measures: 3, pages: 1 }],
    ['demos/Amazing_grace.mscz', { version: 206, staves: 4, measures: 17, pages: 2 }],
    ['demos/All_Dudes.mscz', { version: 206, staves: 2, measures: 37, pages: 2 }],
];
const scores = await Promise.all(cases.map(([file]) => readFile(join(muse, ...file.split('/')))));

assert.throws(() => inspector.setLogLevel(3), RangeError);
assert.throws(() => inspector.setLogLevel('1'), RangeError);
inspector.setLogLevel(0);
messages.length = 0;
inspector.inspect(scores[2]);
assert.throws(() => inspector.addFont(new Uint8Array([0])), /Fonts must be added before/);
assert.ok(!messages.some(line => line.includes('FontsDatabase::actualFont')));
inspector.setLogLevel(1);
messages.length = 0;
inspector.inspect(scores[3]);
assert.ok(messages.some(line => line.includes('FontsDatabase::actualFont')));
inspector.setLogLevel(2);
inspector.inspect(scores[2]);
inspector.setLogLevel(1);

assert.throws(() => inspector.inspect(new Uint8Array()), /score is empty/);
assert.throws(() => inspector.inspect('not bytes'), TypeError);
assert.throws(() => inspector.inspect(new TextEncoder().encode('not a zip')), /failed to load score|failed to open mscz/);
assert.throws(() => inspector.exportMusicXml(new Uint8Array()), /score is empty/);
assert.throws(
    () => inspector.exportMusicXml(new TextEncoder().encode('not a zip')),
    /failed to load score|failed to open mscz/,
);
const imageScore = await readFile(join(muse, 'demos', 'Reunion.mscz'));
assert.throws(() => inspector.exportMusicXml(imageScore), /does not support scores containing images/);
assert.throws(() => inspector.exportMxl(imageScore), /does not support scores containing images/);
assert.throws(() => inspector.generateExcerpts(imageScore), /cannot preserve|does not support scores containing images/);
assert.throws(() => inspector.renderSvg(scores[1], -1), RangeError);
assert.throws(() => inspector.renderSvg(scores[1], 0.5), RangeError);
assert.throws(() => inspector.renderSvg(scores[1], 1), /page index is out of range/);
const svg = inspector.renderSvg(scores[1]);
assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
assert.ok(/viewBox="0 0 [0-9.]+ [0-9.]+"/.test(svg));
for (const part of ['<clipPath ', '<polyline ', '<text ', 'data:font/otf;base64,', 'Composer / arranger']) {
    assert.ok(svg.includes(part), `SVG missing ${part}`);
}
const fretSvg = inspector.renderSvg(scores[0]);
assert.ok(fretSvg.includes('>3</text>'), 'SVG is missing the fret number');
assert.equal(inspector.inspect(scores[1]).version, 470);
const legacySvg = inspector.renderSvg(scores[2]);
const legacySecondPage = inspector.renderSvg(scores[2], 1);
assert.ok(legacySecondPage.startsWith('<svg '));
assert.notEqual(legacySvg, legacySecondPage);
assert.throws(() => inspector.renderSvg(scores[2], 2), /page index is out of range/);
for (const page of [0, 1]) assert.ok(inspector.renderSvg(scores[3], page).startsWith('<svg '));
const embeddedFonts = output => new Map(
    [...output.matchAll(/@font-face\{font-family:([^;]+);src:url\(data:font\/otf;base64,([^)]*)/g)]
        .map(([, name, data]) => [name, data]),
);
const currentFonts = embeddedFonts(svg);
const legacyFonts = embeddedFonts(legacySvg);
let sharedFonts = 0;
for (const [name, data] of legacyFonts) {
    if (currentFonts.has(name)) {
        assert.equal(currentFonts.get(name), data, `font family ${name} identifies different font data`);
        sharedFonts++;
    }
}
assert.ok(sharedFonts > 0, 'expected a shared embedded font');
const clipPaths = output => new Map(
    [...output.matchAll(/<clipPath id="([^"]+)"[^>]*>.*?<\/clipPath>/g)].map(([path, id]) => [id, path]),
);
const currentClips = clipPaths(svg);
for (const [id, path] of clipPaths(legacySecondPage)) {
    if (currentClips.has(id)) assert.equal(currentClips.get(id), path, `clip id ${id} identifies different geometry`);
}
for (let i = 0; i < scores.length; i++) {
    const padded = new Uint8Array(scores[i].length + 2);
    padded.set(scores[i], 1);
    const { tags, title, ...stats } = inspector.inspect(padded.subarray(1, -1));
    assert.deepEqual(stats, cases[i][1]);
    assert.equal(typeof tags, 'object');
    assert.equal(typeof title, 'string');
    if (i === 1) {
        assert.equal(tags.workTitle, 'Untitled score');
        assert.equal(tags.composer, 'Composer / arranger');
    }
    if (i === 3) assert.equal(tags.copyright, 'Copyright \u00a9 2011 Outside Shore Music');
}
const { tags, title: repeatedTitle, ...repeated } = inspector.inspect(scores[0]);
assert.deepEqual(repeated, cases[0][1]);
assert.equal(tags.workTitle, 'Untitled score');
assert.equal(repeatedTitle, 'Untitled score');
const xml = inspector.exportMusicXml(scores[1]);
assert.match(xml, /<score-partwise\b/);
assert.match(xml, /<part-list>/);
assert.match(xml, /<measure\b/);
assert.match(xml, /<note(?:\s|>)/);
assert.match(xml, /Composer \/ arranger/);
const imported = inspector.inspectMusicXml(new TextEncoder().encode(xml));
assert.equal(imported.version, null);
assert.equal(imported.staves, 2);
assert.equal(imported.measures, 3);
assert.equal(imported.tags.composer, 'Composer / arranger');
const xmlBytes = new TextEncoder().encode(xml);
assert.match(inspector.reexportMusicXml(xmlBytes), /<score-partwise\b/);
assert.ok(inspector.renderMusicXmlSvg(xmlBytes).startsWith('<svg '));
assert.throws(() => inspector.renderMusicXmlSvg(xmlBytes, 1), /page index is out of range/);
assert.throws(() => inspector.exportMusicXmlMidi(new TextEncoder().encode('<score-partwise>')), /failed to import MusicXML/);
function zipEntry(bytes, name) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocd = bytes.length - 22;
    while (eocd >= 0 && view.getUint32(eocd, true) !== 0x06054b50) eocd--;
    assert.ok(eocd >= 0, 'ZIP directory missing');
    let offset = view.getUint32(eocd + 16, true);
    const entries = view.getUint16(eocd + 10, true);
    for (let i = 0; i < entries; i++) {
        assert.equal(view.getUint32(offset, true), 0x02014b50);
        const method = view.getUint16(offset + 10, true);
        const size = view.getUint32(offset + 20, true);
        const nameLength = view.getUint16(offset + 28, true);
        const extraLength = view.getUint16(offset + 30, true);
        const commentLength = view.getUint16(offset + 32, true);
        const entryName = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
        if (entryName === name) {
            const local = view.getUint32(offset + 42, true);
            assert.equal(view.getUint32(local, true), 0x04034b50);
            const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
            const data = bytes.subarray(start, start + size);
            assert.ok(method === 0 || method === 8);
            return method === 8 ? inflateRawSync(data) : data;
        }
        offset += 46 + nameLength + extraLength + commentLength;
    }
    assert.fail(`missing ZIP entry ${name}`);
}
const { createMD4 } = await import(pathToFileURL(join(build, 'resource-hash.mjs')).href);
const resourceHash = await createMD4();
const imageSource = await readFile(join(muse, 'src', 'engraving', 'tests', 'timesig_data', 'endOfMeasureTie.mscx'));
const validId = resourceHash.init().update(imagePng).digest();
const validImage = makeImageScore(inspector, imageSource, `${validId}.png`, imagePng);
assert.match(inspector.renderSvg(validImage), /data:image\/png;base64,/);
const reunionPng = zipEntry(imageScore, 'Pictures/81b117335547a98751fd5bc61c677b86.');
const reunionId = resourceHash.init().update(reunionPng).digest();
const reunionImage = makeImageScore(inspector, imageSource, `${reunionId}.`, reunionPng);
assert.match(inspector.renderSvg(reunionImage), /data:image\/png;base64,/);
const invalidPng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const invalidId = resourceHash.init().update(invalidPng).digest();
assert.throws(() => inspector.renderSvg(makeImageScore(inspector, imageSource, `${invalidId}.png`, invalidPng)),
    /does not support scores containing images/);
assert.throws(() => inspector.renderSvg(makeImageScore(inspector, imageSource, `${invalidId}.png`)),
    /does not support scores containing images/);
assert.throws(() => inspector.renderSvg(makeImageScore(inspector, imageSource, `${validId}.svg`, imagePng)),
    /does not support scores containing images/);
const generatedScore = inspector.generateExcerpts(scores[2]);
assert.deepEqual(Uint8Array.from(zipEntry(generatedScore, 'Thumbnails/thumbnail.png')),
    Uint8Array.from(zipEntry(scores[2], 'Thumbnails/thumbnail.png')));
const existingExcerpt = inspector.exportExcerpt(scores[1], 0);
for (const name of ['audiosettings.json', 'viewsettings.json']) {
    assert.deepEqual(Uint8Array.from(zipEntry(existingExcerpt, name)),
        Uint8Array.from(zipEntry(scores[1], `Excerpts/0_Flute_1/${name}`)));
}
const chords = await readFile(join(muse, 'src', 'engraving', 'data', 'chords', 'chords_std.xml'));
const scoreWithChords = appendZipEntry(scores[1], 'chordlist.xml', chords);
assert.deepEqual(Uint8Array.from(zipEntry(inspector.exportExcerpt(scoreWithChords, 0), 'chordlist.xml')),
    Uint8Array.from(chords));
const unknownResource = appendZipEntry(scores[1], 'custom-resource.bin', new Uint8Array([1]));
assert.throws(() => inspector.exportExcerpt(unknownResource, 0), /cannot preserve MSCZ resource/);
assert.throws(() => inspector.exportMscx(unknownResource), /cannot preserve MSCZ resource/);
assert.throws(() => inspector.exportMscx(scoreWithChords), /cannot preserve MSCZ resource/);
const uncompressed = inspector.exportMscx(scores[1]);
assert.match(new TextDecoder().decode(uncompressed), /<files>/);
const repacked = inspector.packMscx(uncompressed);
assert.deepEqual(inspector.inspect(repacked), inspector.inspect(scores[1]));
assert.deepEqual(JSON.parse(inspector.exportMetadata(repacked)), JSON.parse(inspector.exportMetadata(scores[1])));
for (const name of ['score_style.mss', 'audiosettings.json', 'Excerpts/0_Flute_1/0_Flute_1.mscx']) {
    assert.equal(new TextDecoder().decode(zipEntry(repacked, name)).trim(),
        new TextDecoder().decode(zipEntry(scores[1], name)).trim());
}
assert.throws(() => inspector.packMscx(new TextEncoder().encode(
    '<files><file name="../score.mscx"><![CDATA[x]]></file></files>')), /unsupported or duplicate/);
const automation = appendZipEntry(scores[2], 'automation.json', new TextEncoder().encode('[{"test":1}]'));
assert.throws(() => inspector.exportExcerpt(automation, 0), /cannot preserve score automation/);
assert.equal(inspector.inspect(scores[1]).staves, 2);
const tablature = inspector.packMscx(await readFile(join(muse, 'src', 'engraving', 'tests', 'capo_data', 'capo_bend.mscx')));
const tablatureExcerpt = inspector.exportExcerpt(inspector.generateExcerpts(tablature), 0);
assert.equal(inspector.inspect(tablatureExcerpt).staves, 2);
const tablatureXml = new TextDecoder().decode(zipEntry(tablatureExcerpt, 'excerpt.mscx'));
const ids = new Set();
let links = 0;
for (const [, tag, id] of tablatureXml.matchAll(/<(eid|linkedTo)>([^<]+)<\/\1>/g)) {
    if (tag === 'eid') ids.add(id);
    else {
        assert.ok(ids.has(id), 'excerpt link target must have been serialized first');
        links++;
    }
}
assert.ok(links > 0, 'linked tablature staves lost their links');
const mxl = inspector.exportMxl(scores[1]);
assert.match(new TextDecoder().decode(zipEntry(mxl, 'META-INF/container.xml')), /full-path="score\.xml"/);
assert.match(new TextDecoder().decode(zipEntry(mxl, 'score.xml')), /<score-partwise\b/);
const originalMxl = mxl.slice();
const extracted = inspector.extractMxl(mxl);
assert.equal(inspector.inspectMusicXml(extracted).measures, 3);
assert.equal(inspector.inspectMusicXml(inspector.extractMxl(inspector.exportMusicXmlMxl(xmlBytes))).staves, 2);
const helloMxl = await readFile(join(muse, 'src', 'importexport', 'musicxml', 'tests', 'data', 'testHello.mxl'));
const hello = inspector.inspectMusicXml(inspector.extractMxl(helloMxl));
assert.equal(hello.staves, 1);
assert.equal(hello.measures, 1);
assert.throws(() => inspector.extractMxl(new Uint8Array([0, 1, 2])), /compressed MusicXML/);
assert.deepEqual(mxl, originalMxl);
assert.throws(
    () => inspector.inspectMusicXml(new TextEncoder().encode('<score-partwise><part>')),
    /failed to import MusicXML/,
);
const imageXml = xml.replace('</score-partwise>', '<image source="image.png"/></score-partwise>');
assert.throws(
    () => inspector.inspectMusicXml(new TextEncoder().encode(imageXml)),
    /does not support scores containing images/,
);
for (const index of [0, 2, 3]) {
    assert.match(inspector.exportMusicXml(scores[index]), /<score-partwise\b/);
}

function parseMidi(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let position = 0;
    const read = () => {
        assert.ok(position < bytes.length, 'unexpected end of MIDI file');
        return bytes[position++];
    };
    const word = () => (read() << 8) | read();
    const dword = () => ((word() * 0x10000) + word());
    const text = length => String.fromCharCode(...Array.from({ length }, read));
    const variable = () => {
        let value = 0;
        for (let i = 0; i < 4; i++) {
            const byte = read();
            value = (value << 7) | (byte & 127);
            if (!(byte & 128)) return value;
        }
        assert.fail('invalid MIDI variable-length value');
    };
    assert.equal(text(4), 'MThd');
    assert.equal(dword(), 6);
    assert.equal(word(), 1);
    const count = word();
    const division = word();
    assert.ok(division > 0 && division < 0x8000);
    const tracks = [];
    for (let i = 0; i < count; i++) {
        assert.equal(text(4), 'MTrk');
        const length = dword();
        const end = position + length;
        assert.ok(end <= view.byteLength, 'MIDI track extends past file');
        const events = [];
        let tick = 0;
        while (position < end) {
            tick += variable();
            const status = read();
            if (status === 0xff) {
                const type = read();
                const size = variable();
                assert.ok(position + size <= end, 'MIDI metadata extends past track');
                const data = bytes.slice(position, position + size);
                position += size;
                events.push({ tick, status, type, data });
            } else {
                assert.ok(status >= 0x80 && status < 0xf0, 'invalid MIDI status');
                const kind = status & 0xf0;
                const data = [read()];
                if (kind !== 0xc0 && kind !== 0xd0) data.push(read());
                assert.ok(data.every(value => value < 128), 'invalid MIDI data byte');
                events.push({ tick, status, data });
            }
            assert.ok(position <= end, 'MIDI event extends past track');
        }
        const last = events.at(-1);
        assert.equal(last?.type, 0x2f, 'MIDI track is missing end-of-track');
        assert.equal(last.data.length, 0);
        assert.equal(events.filter(event => event.type === 0x2f).length, 1);
        tracks.push(events);
    }
    assert.equal(position, bytes.length, 'unexpected bytes after MIDI tracks');
    return { division, tracks };
}

assert.throws(() => inspector.exportMidi(new Uint8Array()), /score is empty/);
assert.throws(() => inspector.exportMidi('not bytes'), TypeError);
assert.throws(
    () => inspector.exportMidi(new TextEncoder().encode('not a zip')),
    /failed to load score|failed to open mscz/,
);
const midi = inspector.exportMidi(scores[1]);
const originalMidi = midi.slice();
const parsedMidi = parseMidi(midi);
assert.equal(parsedMidi.tracks.length, 3);
const allMidiEvents = parsedMidi.tracks.flat();
const rpnControllers = events => events.filter(event =>
    (event.status & 0xf0) === 0xb0 && (event.data[0] === 100 || event.data[0] === 101));
assert.ok(rpnControllers(allMidiEvents).length >= 4);
const noRpn = parseMidi(inspector.exportMidi(scores[1], true, false)).tracks.flat();
assert.equal(rpnControllers(noRpn).length, 0);
assert.throws(() => inspector.exportMidi(scores[1], 0), TypeError);
assert.throws(() => inspector.exportMusicXmlMidi(xmlBytes, true, 'no'), TypeError);
assert.deepEqual(
    parsedMidi.tracks[0].filter(event => event.type === 0x51).map(event => [event.tick, ...event.data]),
    [[0, 7, 161, 32]],
);
assert.deepEqual(
    parsedMidi.tracks[0].filter(event => event.type === 0x58).map(event => [event.tick, ...event.data]),
    [[0, 6, 3, 24, 8], [1440, 3, 3, 24, 8], [2160, 6, 3, 24, 8]],
);
const noteOns = allMidiEvents.filter(event => (event.status & 0xf0) === 0x90 && event.data[1] > 0);
const noteOffs = allMidiEvents.filter(event =>
    (event.status & 0xf0) === 0x80 || ((event.status & 0xf0) === 0x90 && event.data[1] === 0));
assert.equal(noteOns.length, 3);
assert.ok(noteOns.every(event => event.data[0] === 67));
assert.equal(noteOffs.length, 3);
assert.ok(noteOffs.every(event => event.data[0] === 67));
assert.ok(noteOns.every(event => event.status === 0x91));
assert.ok(noteOffs.every(event => (event.status & 15) === 1));
for (let index = 0; index < noteOns.length; index++) {
    assert.ok(noteOffs[index].tick > noteOns[index].tick);
    if (index + 1 < noteOns.length) assert.ok(noteOffs[index].tick <= noteOns[index + 1].tick);
}
const importedMidi = parseMidi(inspector.exportMusicXmlMidi(xmlBytes));
assert.equal(rpnControllers(parseMidi(inspector.exportMusicXmlMidi(xmlBytes, false, false)).tracks.flat()).length, 0);
const importedNotes = importedMidi.tracks.flat().filter(event =>
    (event.status & 0xf0) === 0x90 && event.data[1] > 0);
assert.equal(importedNotes.length, 3);
assert.ok(importedNotes.every(event => event.data[0] === 67));
for (const index of [0, 2, 3]) {
    const parsed = parseMidi(inspector.exportMidi(scores[index]));
    assert.equal(parsed.tracks.length, cases[index][1].staves + 1);
    if (index !== 0) {
        assert.ok(parsed.tracks.flat().some(event => (event.status & 0xf0) === 0x90 && event.data[1] > 0));
    }
    if (index === 2) {
        for (let staff = 0; staff < 4; staff++) {
            const notes = parsed.tracks[staff + 1].filter(event =>
                (event.status & 0xf0) === 0x90 && event.data[1] > 0);
            assert.ok(notes.length > 0);
            assert.ok(notes.every(event => (event.status & 15) === staff));
        }
    }
}
const repeatScore = await readFile(join(muse, 'test', 'repeat-u.mscz'));
for (const ofSegments of [false, true]) {
    const positions = JSON.parse(inspector.exportPositions(repeatScore, ofSegments));
    assert.ok(positions.elements.length > 0 && positions.events.length > positions.elements.length);
    assert.ok(positions.pageSize.width > 0 && positions.pageSize.height > 0);
    assert.ok(positions.elements.every((item, index) => item.id === index && item.page >= 0
        && Number.isFinite(item.x) && Number.isFinite(item.y) && item.sx >= 0 && item.sy > 0));
    assert.ok(positions.events.every(event => event.elid >= 0 && event.elid < positions.elements.length
        && event.position >= 0));
    assert.ok(positions.events.every((event, index) => !index || event.position >= positions.events[index - 1].position));
    assert.ok(positions.events.some((event, index) => index > 0 && positions.events[index - 1].elid > event.elid));
}
assert.throws(() => inspector.exportPositions(repeatScore, 'segments'), TypeError);
const repeatedMidi = parseMidi(inspector.exportMidi(repeatScore));
const repeatedNoteOns = repeatedMidi.tracks.flat().filter(event =>
    (event.status & 0xf0) === 0x90 && event.data[1] > 0);
assert.equal(repeatedNoteOns.length, 266, 'repeat playback was not expanded as expected');
const unexpandedMidi = parseMidi(inspector.exportMidi(repeatScore, false));
const unexpandedNoteOns = unexpandedMidi.tracks.flat().filter(event =>
    (event.status & 0xf0) === 0x90 && event.data[1] > 0);
assert.ok(unexpandedNoteOns.length > 0 && unexpandedNoteOns.length < repeatedNoteOns.length,
    'repeat playback was unexpectedly expanded');
const portamentoFixture = await readFile(join(muse, 'src', 'engraving', 'tests', 'timesig_data', 'endOfMeasureTie.mscx'), 'utf8');
const portamentoXml = portamentoFixture
    .replace('<Channel>', '<Channel><MidiAction name="portamento-test"><controller ctrl="65" value="127"/></MidiAction>')
    .replace('<voice>', '<voice><StaffText><MidiAction channel="0" name="portamento-test"/><text>portamento</text></StaffText>');
assert.notEqual(portamentoXml, portamentoFixture);
const portamentoScore = inspector.packMscx(new TextEncoder().encode(portamentoXml));
const portamentoControllers = rpn => parseMidi(inspector.exportMidi(portamentoScore, true, rpn)).tracks.flat()
    .filter(event => (event.status & 0xf0) === 0xb0 && event.data[0] === 65);
assert.ok(portamentoControllers(true).some(event => event.data[1] === 127));
assert.equal(portamentoControllers(false).length, 0);
assert.deepEqual(midi, originalMidi, 'MIDI result changed after subsequent engine calls');
assert.deepEqual(inspector.exportMidi(scores[1]), originalMidi, 'repeated MIDI export changed');
console.log('Experimental score inspector checks passed.');
