import createAudioEngine from './score-audio.mjs';

function checkMidi(bytes) {
    let position = 0;
    const read = () => {
        if (position >= bytes.length) throw new Error('Invalid MIDI file');
        return bytes[position++];
    };
    const word = () => read() * 256 + read();
    const dword = () => word() * 65536 + word();
    const label = () => String.fromCharCode(read(), read(), read(), read());
    const variable = () => {
        let value = 0;
        for (let i = 0; i < 4; i++) {
            const byte = read();
            value = value * 128 + (byte & 127);
            if (!(byte & 128)) return value;
        }
        throw new Error('Invalid MIDI variable-length value');
    };
    if (label() !== 'MThd' || dword() !== 6 || word() !== 1) throw new Error('Expected format-1 MIDI from the score engine');
    const tracks = word();
    const division = word();
    if (!tracks || !division || division >= 0x8000) throw new Error('Invalid MIDI header');
    for (let track = 0; track < tracks; track++) {
        if (label() !== 'MTrk') throw new Error('Invalid MIDI track');
        const end = dword() + position;
        if (end > bytes.length) throw new Error('Truncated MIDI track');
        let ended = false;
        while (position < end) {
            variable();
            const status = read();
            if (status === 0xff) {
                const type = read();
                const length = variable();
                if (position + length > end) throw new Error('Truncated MIDI metadata');
                if (type === 0x21 && (length !== 1 || bytes[position] !== 0)) {
                    throw new Error('Audio rendering does not support multiple MIDI ports');
                }
                if (type === 0x51 && (length !== 3
                    || !(bytes[position] || bytes[position + 1] || bytes[position + 2]))) {
                    throw new Error('Invalid MIDI tempo');
                }
                if (type === 0x2f) {
                    if (length !== 0 || position !== end) throw new Error('Invalid MIDI end-of-track');
                    ended = true;
                }
                position += length;
            } else {
                if (status < 0x80 || status >= 0xf0) throw new Error('Unsupported MIDI event');
                const a = read();
                const b = (status & 0xf0) === 0xc0 || (status & 0xf0) === 0xd0 ? 0 : read();
                if (a > 127 || b > 127) throw new Error('Invalid MIDI event');
            }
            if (position > end) throw new Error('Truncated MIDI event');
        }
        if (!ended) throw new Error('MIDI track is missing end-of-track');
    }
    if (position !== bytes.length) throw new Error('Unexpected MIDI data');
}

export async function createScoreAudioRenderer(options = {}) {
    let aborted = false;
    const engine = await createAudioEngine({
        ...options,
        onAbort(reason) {
            aborted = true;
            if (options.onAbort) options.onAbort(reason);
        },
    });
    const blockSize = 1024;
    let active;
    function encodePcm(wav, format) {
        const samples = wav.subarray(44);
        const pointer = engine._malloc(samples.length);
        const label = format.toUpperCase();
        if (!pointer) throw new Error(`Failed to allocate ${label} input`);
        try {
            engine.HEAPU8.set(samples, pointer);
            const sampleRate = new DataView(wav.buffer, wav.byteOffset, wav.byteLength).getUint32(24, true);
            const encode = format === 'flac' ? engine._audio_encode_flac
                : format === 'mp3' ? engine._audio_encode_mp3 : engine._audio_encode_ogg;
            if (encode(pointer, samples.length, sampleRate) !== 0) {
                throw new Error(engine.UTF8ToString(engine._audio_error()));
            }
            const start = engine._audio_result() >>> 0;
            const size = engine._audio_result_size() >>> 0;
            if (!start || !size) throw new Error(`${label} encoder returned empty output`);
            return engine.HEAPU8.slice(start, start + size);
        } finally {
            if (!aborted) {
                engine._audio_result_clear();
                engine._free(pointer);
            }
        }
    }
    const renderer = {
        startMidi(midi, soundfont, { sampleRate = 44100, maxSeconds = 600 } = {}) {
            if (aborted) throw new Error('Audio engine aborted; create a new renderer');
            if (!(midi instanceof Uint8Array) || !(soundfont instanceof Uint8Array)) {
                throw new TypeError('Expected MIDI and SoundFont data as Uint8Array');
            }
            if (!midi.length || !soundfont.length) throw new Error('MIDI and SoundFont data must not be empty');
            if (midi.length > 0x7fffffff || soundfont.length > 0x7fffffff) {
                throw new RangeError('MIDI or SoundFont data is too large');
            }
            if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 96000) {
                throw new RangeError('Sample rate must be an integer between 8000 and 96000');
            }
            if (!Number.isFinite(maxSeconds) || maxSeconds <= 0 || maxSeconds > 3600) {
                throw new RangeError('Maximum duration must be greater than 0 and at most 3600 seconds');
            }
            checkMidi(midi);
            if (active) active.close();
            const midiPtr = engine._malloc(midi.length);
            if (!midiPtr) throw new Error('Failed to allocate MIDI data');
            let left = 0;
            let right = 0;
            let fileCreated = false;
            let closed = false;
            let frames = 0;
            const maxFrames = Math.floor(sampleRate * maxSeconds);
            function close() {
                if (closed) return;
                closed = true;
                if (!aborted) {
                    engine._audio_close();
                    if (fileCreated) engine.FS.unlink('/score-soundfont.sf2');
                    if (left) engine._free(left);
                    if (right) engine._free(right);
                    engine._free(midiPtr);
                }
                if (active === session) active = undefined;
            }
            const session = {
                read(count = 512) {
                    if (closed) throw new Error('Audio stream is closed');
                    if (!Number.isInteger(count) || count < 1 || count > blockSize) {
                        throw new RangeError(`Audio frame count must be between 1 and ${blockSize}`);
                    }
                    try {
                        count = Math.min(count, maxFrames - frames);
                        if (count <= 0) throw new Error('Audio exceeds maximum duration');
                        const status = engine._audio_render(left, right, count);
                        if (status < 0) throw new Error(engine.UTF8ToString(engine._audio_error()));
                        const leftSamples = engine.HEAPF32.slice(left >> 2, (left >> 2) + count);
                        const rightSamples = engine.HEAPF32.slice(right >> 2, (right >> 2) + count);
                        if (!leftSamples.every(Number.isFinite) || !rightSamples.every(Number.isFinite)) {
                            throw new Error('FluidSynth produced an invalid audio sample');
                        }
                        frames += count;
                        if (status === 0) close();
                        return { left: leftSamples, right: rightSamples, done: status === 0 };
                    } catch (error) {
                        close();
                        throw error;
                    }
                },
                close,
            };
            try {
                engine.HEAPU8.set(midi, midiPtr);
                engine.FS.writeFile('/score-soundfont.sf2', soundfont);
                fileCreated = true;
                left = engine._malloc(blockSize * 4);
                right = engine._malloc(blockSize * 4);
                if (!left || !right) throw new Error('Failed to allocate audio buffers');
                if (engine._audio_start(midiPtr, midi.length, sampleRate) !== 0) {
                    throw new Error(engine.UTF8ToString(engine._audio_error()));
                }
                active = session;
                return session;
            } catch (error) {
                close();
                throw error;
            }
        },
        renderMidi(midi, soundfont, options = {}) {
            const { sampleRate = 44100 } = options;
            const session = renderer.startMidi(midi, soundfont, options);
            try {
                const chunks = [];
                let frames = 0;
                let result;
                do {
                    result = session.read(blockSize);
                    const pcm = new Int16Array(result.left.length * 2);
                    for (let i = 0; i < result.left.length; i++) {
                        const l = Math.max(-1, Math.min(1, result.left[i]));
                        const r = Math.max(-1, Math.min(1, result.right[i]));
                        pcm[2 * i] = l < 0 ? l * 32768 : l * 32767;
                        pcm[2 * i + 1] = r < 0 ? r * 32768 : r * 32767;
                    }
                    chunks.push(pcm);
                    frames += result.left.length;
                } while (!result.done);
                const wav = new Uint8Array(44 + frames * 4);
                const view = new DataView(wav.buffer);
                const text = (offset, value) => {
                    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
                };
                text(0, 'RIFF');
                view.setUint32(4, wav.length - 8, true);
                text(8, 'WAVE');
                text(12, 'fmt ');
                view.setUint32(16, 16, true);
                view.setUint16(20, 1, true);
                view.setUint16(22, 2, true);
                view.setUint32(24, sampleRate, true);
                view.setUint32(28, sampleRate * 4, true);
                view.setUint16(32, 4, true);
                view.setUint16(34, 16, true);
                text(36, 'data');
                view.setUint32(40, frames * 4, true);
                let offset = 44;
                for (const chunk of chunks) {
                    for (const sample of chunk) {
                        view.setInt16(offset, sample, true);
                        offset += 2;
                    }
                }
                return wav;
            } finally {
                session.close();
            }
        },
        renderFlac(midi, soundfont, options = {}) {
            return encodePcm(renderer.renderMidi(midi, soundfont, options), 'flac');
        },
        renderMp3(midi, soundfont, options = {}) {
            return encodePcm(renderer.renderMidi(midi, soundfont, options), 'mp3');
        },
        renderOgg(midi, soundfont, options = {}) {
            return encodePcm(renderer.renderMidi(midi, soundfont, options), 'ogg');
        },
        renderScore(inspector, score, soundfont, options) {
            return renderer.renderMidi(inspector.exportMidi(score), soundfont, options);
        },
        startSynth(midi, soundfont, starttime = 0) {
            if (!Number.isFinite(starttime) || starttime < 0 || starttime > 600) {
                throw new RangeError('Audio start time must be between 0 and 600 seconds');
            }
            const stream = renderer.startMidi(midi, soundfont);
            let frame = 0;
            let done = false;
            try {
                let skip = Math.floor(starttime * 44100);
                while (skip > 0) {
                    const result = stream.read(Math.min(skip, 1024));
                    frame += result.left.length;
                    skip -= result.left.length;
                    if (result.done) {
                        done = true;
                        break;
                    }
                }
            } catch (error) {
                stream.close();
                throw error;
            }
            return {
                next(cancel = false) {
                    if (done) return { done: true, startTime: -1, endTime: -1, chunk: new Uint8Array() };
                    const result = stream.read(512);
                    if (result.left.length !== 512) {
                        stream.close();
                        throw new Error('Audio exceeds maximum duration');
                    }
                    const chunk = new Uint8Array(512 * 2 * 4);
                    const view = new DataView(chunk.buffer);
                    for (let i = 0; i < 512; i++) {
                        view.setFloat32(i * 4, result.left[i], true);
                        view.setFloat32((i + 512) * 4, result.right[i], true);
                    }
                    const startTime = frame / 44100;
                    frame += 512;
                    done = result.done || Boolean(cancel);
                    if (done) stream.close();
                    return { done, startTime, endTime: frame / 44100, chunk };
                },
                close() { stream.close(); },
            };
        },
    };
    return renderer;
}
