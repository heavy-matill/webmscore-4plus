import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [muse, build, soundfontPath] = process.argv.slice(2);
if (!muse || !build || !soundfontPath) throw new Error('Expected MuseScore path, build path and SoundFont path');
const { createScoreInspector } = await import(pathToFileURL(join(build, 'score-inspector.mjs')).href);
const { createScoreAudioRenderer } = await import(pathToFileURL(join(build, 'score-audio-renderer.mjs')).href);
const inspector = await createScoreInspector({ wasmBinary: await readFile(join(build, 'score-engine.wasm')) });
const renderer = await createScoreAudioRenderer({ wasmBinary: await readFile(join(build, 'score-audio.wasm')) });
const soundfont = await readFile(soundfontPath);
const score = await readFile(join(muse, 'src', 'engraving', 'tests', 'timesig_data', 'endOfMeasureMMRChange.mscz'));
const midi = inspector.exportMidi(score);

function checkWav(wav, sampleRate) {
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    const text = (offset, size) => String.fromCharCode(...wav.subarray(offset, offset + size));
    assert.equal(text(0, 4), 'RIFF');
    assert.equal(view.getUint32(4, true), wav.length - 8);
    assert.equal(text(8, 8), 'WAVEfmt ');
    assert.equal(view.getUint32(16, true), 16);
    assert.equal(view.getUint16(20, true), 1);
    assert.equal(view.getUint16(22, true), 2);
    assert.equal(view.getUint32(24, true), sampleRate);
    assert.equal(view.getUint32(28, true), sampleRate * 4);
    assert.equal(view.getUint16(32, true), 4);
    assert.equal(view.getUint16(34, true), 16);
    assert.equal(text(36, 4), 'data');
    assert.equal(view.getUint32(40, true), wav.length - 44);
    const seconds = (wav.length - 44) / (sampleRate * 4);
    assert.ok(seconds > 4 && seconds < 12, `unexpected audio duration: ${seconds}`);
    let peak = 0;
    for (let offset = 44; offset < wav.length; offset += 2) {
        peak = Math.max(peak, Math.abs(view.getInt16(offset, true)));
    }
    assert.ok(peak > 100, 'audio is silent');
}

assert.throws(() => renderer.renderMidi('invalid', soundfont), TypeError);
assert.throws(() => renderer.renderMidi(new Uint8Array(), soundfont), /must not be empty/);
assert.throws(() => renderer.renderMidi(midi, soundfont, { sampleRate: 1 }), RangeError);
assert.throws(() => renderer.renderMidi(midi, soundfont, { maxSeconds: 0 }), RangeError);
assert.throws(() => renderer.renderMidi(new Uint8Array([0, 1, 2]), soundfont), /Invalid MIDI/);
assert.throws(() => renderer.renderMidi(midi, new Uint8Array([0, 1, 2])), /failed to load SoundFont/);
assert.throws(() => renderer.renderMidi(midi, soundfont, { maxSeconds: 0.01 }), /maximum duration/);
const invalidTempo = midi.slice();
const tempoEvent = invalidTempo.findIndex((byte, i) =>
    byte === 0xff && invalidTempo[i + 1] === 0x51 && invalidTempo[i + 2] === 3);
assert.ok(tempoEvent >= 0);
invalidTempo.fill(0, tempoEvent + 3, tempoEvent + 6);
assert.throws(() => renderer.renderMidi(invalidTempo, soundfont), /Invalid MIDI tempo/);
const invalidPort = midi.slice();
const portEvent = invalidPort.findIndex((byte, i) =>
    byte === 0xff && invalidPort[i + 1] === 0x21 && invalidPort[i + 2] === 1 && invalidPort[i + 3] === 0);
assert.ok(portEvent >= 0);
invalidPort[portEvent + 3] = 1;
assert.throws(() => renderer.renderMidi(invalidPort, soundfont), /multiple MIDI ports/);
const missingPreset = Uint8Array.from([
    0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 1, 1, 0xe0,
    0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 15,
    0, 0xc9, 126, 0, 0x99, 60, 100, 96, 0x99, 60, 0, 0, 0xff, 0x2f, 0,
]);
assert.throws(() => renderer.renderMidi(missingPreset, soundfont), /requested MIDI bank or program/);
const wav = renderer.renderScore(inspector, score, soundfont, { sampleRate: 22050 });
checkWav(wav, 22050);
const sf3 = await readFile(join(muse, 'share', 'sound', 'FluidR3Mono_GM.sf3'));
checkWav(renderer.renderMidi(midi, sf3, { sampleRate: 22050 }), 22050);
const drumEvents = [
    0, 0x99, 36, 100, 0x83, 0x60, 0x89, 36, 0,
    0, 0x99, 36, 100, 0x83, 0x60, 0x99, 36, 0,
    0, 0xff, 0x2f, 0,
];
const drumMidi = new Uint8Array([
    0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 1, 1, 0xe0,
    0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, drumEvents.length, ...drumEvents,
]);
const drumWav = renderer.renderMidi(drumMidi, sf3, { sampleRate: 22050 });
const drumView = new DataView(drumWav.buffer, drumWav.byteOffset, drumWav.byteLength);
let drumPeak = 0;
for (let offset = 44; offset < drumWav.length; offset += 2) {
    drumPeak = Math.max(drumPeak, Math.abs(drumView.getInt16(offset, true)));
}
assert.ok(drumPeak > 100, 'drum audio is silent');
const repeated = renderer.renderMidi(midi, soundfont, { sampleRate: 22050 });
assert.deepEqual(repeated, wav);
checkWav(renderer.renderMidi(midi, soundfont, { sampleRate: 44100 }), 44100);
const flac = renderer.renderFlac(midi, soundfont, { sampleRate: 22050 });
assert.equal(new TextDecoder().decode(flac.subarray(0, 4)), 'fLaC');
const flacView = new DataView(flac.buffer, flac.byteOffset, flac.byteLength);
const streamInfo = flacView.getBigUint64(18);
assert.equal(Number(streamInfo >> 44n), 22050);
assert.equal(Number((streamInfo >> 41n) & 7n) + 1, 2);
assert.equal(Number((streamInfo >> 36n) & 31n) + 1, 16);
assert.equal(Number(streamInfo & 0xfffffffffn), (wav.length - 44) / 4);
assert.ok(flac.subarray(26, 42).some(byte => byte !== 0), 'FLAC stream checksum is missing');
assert.throws(() => renderer.renderFlac(midi, soundfont, { maxSeconds: 0.01 }), /maximum duration/);
const mp3 = renderer.renderMp3(midi, soundfont, { sampleRate: 22050 });
assert.ok(mp3.length > 1000 && mp3[0] === 0xff && (mp3[1] & 0xe0) === 0xe0);
assert.match(new TextDecoder('latin1').decode(mp3.subarray(0, 256)), /Info|Xing/);
assert.throws(() => renderer.renderMp3(midi, soundfont, { maxSeconds: 0.01 }), /maximum duration/);
const ogg = renderer.renderOgg(midi, soundfont, { sampleRate: 22050 });
assert.equal(new TextDecoder().decode(ogg.subarray(0, 4)), 'OggS');
assert.ok(ogg.length > 1000 && new TextDecoder('latin1').decode(ogg.subarray(0, 128)).includes('vorbis'));
assert.throws(() => renderer.renderOgg(midi, soundfont, { maxSeconds: 0.01 }), /maximum duration/);
const stream = renderer.startMidi(midi, soundfont, { sampleRate: 22050 });
const wavView = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
for (let block = 0; block < 8; block++) {
    const chunk = stream.read(512);
    assert.equal(chunk.done, false);
    assert.equal(chunk.left.length, 512);
    assert.equal(chunk.right.length, 512);
    for (let i = 0; i < 512; i++) {
        const left = Math.max(-1, Math.min(1, chunk.left[i]));
        const right = Math.max(-1, Math.min(1, chunk.right[i]));
        assert.equal(Math.trunc(left < 0 ? left * 32768 : left * 32767),
            wavView.getInt16(44 + (block * 512 + i) * 4, true));
        assert.equal(Math.trunc(right < 0 ? right * 32768 : right * 32767),
            wavView.getInt16(46 + (block * 512 + i) * 4, true));
    }
}
const replacement = renderer.startMidi(midi, soundfont);
assert.throws(() => stream.read(), /stream is closed/);
replacement.close();
assert.throws(() => replacement.read(), /stream is closed/);
console.log('Experimental audio renderer checks passed.');
