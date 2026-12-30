const DIVISION = 480;
const GRID = 30;
const MAX_TICK = 0x7fffffff;
const MAX_MEASURES = 4096;
const MAX_PARTS = 64;
const MAX_NOTES = 100000;
const DRUMS = new Map([
    [35, ['Acoustic Bass Drum', 'E', 4, 'normal']],
    [36, ['Bass Drum 1', 'F', 4, 'normal']],
    [37, ['Side Stick', 'C', 5, 'slashed']],
    [38, ['Acoustic Snare', 'C', 5, 'normal']],
    [39, ['Hand Clap', 'A', 5, 'cross']],
    [40, ['Electric Snare', 'C', 5, 'slash']],
    [41, ['Low Floor Tom', 'G', 4, 'normal']],
    [42, ['Closed Hi-Hat', 'G', 5, 'x']],
    [43, ['High Floor Tom', 'A', 4, 'normal']],
    [44, ['Pedal Hi-Hat', 'D', 4, 'x']],
    [45, ['Low Tom', 'B', 4, 'normal']],
    [46, ['Open Hi-Hat', 'G', 5, 'circle-x']],
    [47, ['Low-Mid Tom', 'D', 5, 'normal']],
    [48, ['Hi-Mid Tom', 'E', 5, 'normal']],
    [49, ['Crash Cymbal 1', 'A', 5, 'x']],
    [50, ['High Tom', 'F', 5, 'normal']],
    [51, ['Ride Cymbal 1', 'F', 5, 'x']],
    [53, ['Ride Bell', 'F', 5, 'diamond']],
    [54, ['Tambourine', 'G', 4, 'diamond']],
    [55, ['Splash Cymbal', 'C', 6, 'x']],
    [56, ['Cowbell', 'F', 5, 'inverted triangle']],
    [57, ['Crash Cymbal 2', 'B', 5, 'x']],
    [58, ['Vibraslap', 'F', 5, 'ti']],
    [59, ['Ride Cymbal 2', 'D', 5, 'x']],
    [60, ['Hi Bongo', 'G', 5, 'normal']],
    [61, ['Low Bongo', 'F', 5, 'normal']],
    [63, ['Open Hi Conga', 'E', 5, 'normal']],
    [64, ['Low Conga', 'D', 5, 'normal']],
    [65, ['High Timbale', 'A', 4, 'normal']],
    [66, ['Low Timbale', 'F', 4, 'normal']],
    [67, ['High Agogo', 'A', 5, 'inverted triangle']],
    [68, ['Low Agogo', 'G', 5, 'inverted triangle']],
    [69, ['Cabasa', 'D', 5, 'diamond']],
    [70, ['Maracas', 'B', 4, 'diamond']],
    [71, ['Short Whistle', 'B', 5, 'x']],
    [72, ['Long Whistle', 'B', 5, 'ti']],
    [73, ['Short Guiro', 'G', 5, 'x']],
    [74, ['Long Guiro', 'G', 5, 'slashed']],
    [75, ['Claves', 'F', 5, 'la']],
    [76, ['Hi Wood Block', 'A', 4, 'la']],
    [77, ['Low Wood Block', 'F', 4, 'la']],
    [78, ['Mute Cuica', 'E', 4, 'x']],
    [79, ['Open Cuica', 'E', 4, 'back slashed']],
    [80, ['Mute Triangle', 'F', 5, 'x']],
    [81, ['Open Triangle', 'F', 5, 'triangle']],
]);

function fail(message) {
    throw new Error(`MIDI import: ${message}`);
}

function escapeXml(text) {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function trackName(bytes) {
    let end = bytes.length;
    while (end && bytes[end - 1] === 0) end--;
    bytes = bytes.subarray(0, end);
    let text;
    try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        text = new TextDecoder('windows-1252').decode(bytes);
    }
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u.test(text)) {
        fail('track name contains invalid XML characters');
    }
    return text;
}

function addGlobal(map, tick, value, label) {
    const previous = map.get(tick);
    if (previous !== undefined && JSON.stringify(previous) !== JSON.stringify(value)) {
        fail(`conflicting ${label} events`);
    }
    map.set(tick, value);
}

function parseMidi(bytes, karaoke) {
    let position = 0;
    let limit = bytes.length;
    const byte = () => {
        if (position >= limit) fail('truncated file');
        return bytes[position++];
    };
    const word = () => byte() * 256 + byte();
    const dword = () => word() * 65536 + word();
    const label = () => String.fromCharCode(byte(), byte(), byte(), byte());
    const variable = () => {
        let value = 0;
        for (let i = 0; i < 4; i++) {
            const current = byte();
            value = value * 128 + (current & 127);
            if (!(current & 128)) return value;
        }
        fail('invalid variable-length value');
    };
    if (label() !== 'MThd' || dword() !== 6) fail('invalid header');
    const format = word();
    const trackCount = word();
    const division = word();
    if ((format !== 0 && format !== 1) || !trackCount || trackCount > 128
        || (format === 0 && trackCount !== 1) || !division || division >= 0x8000) {
        fail('only format 0 and 1 files with metrical time are supported');
    }
    const toTick = (tick, quantize = false) => {
        const scaled = tick * DIVISION / division;
        if (!Number.isFinite(scaled) || scaled > MAX_TICK) fail('track is too long');
        if (quantize) return Math.round(scaled / GRID) * GRID;
        if (!Number.isSafeInteger(scaled) || scaled % GRID) {
            fail('signature events must be aligned to 64th notes');
        }
        return scaled;
    };
    const tempos = new Map(), meters = new Map(), keys = new Map();
    const parts = [], lyricTracks = [], titles = [];
    let noteCount = 0;
    for (let trackIndex = 0; trackIndex < trackCount; trackIndex++) {
        if (label() !== 'MTrk') fail('invalid track header');
        const length = dword();
        const end = position + length;
        if (end > bytes.length) fail('truncated track');
        limit = end;
        let tick = 0, running = 0, name = '', ended = false;
        const channels = new Map(), lyrics = [];
        const channelFor = channel => {
            let part = channels.get(channel);
            if (!part) {
                part = { channel, program: 0, volume: undefined, pan: undefined,
                    rpnMsb: 127, rpnLsb: 127, notes: [], active: new Map(), hasNotes: false };
                channels.set(channel, part);
            }
            return part;
        };
        while (position < end) {
            tick += variable();
            if (!Number.isSafeInteger(tick) || tick > MAX_TICK) fail('track is too long');
            let status = byte();
            let first;
            if (status < 0x80) {
                if (!running) fail('invalid running status');
                first = status;
                status = running;
            } else if (status < 0xf0) {
                running = status;
            }
            if (status === 0xff) {
                const type = byte(), size = variable(), stop = position + size;
                if (stop > end) fail('truncated metadata');
                const data = bytes.subarray(position, stop);
                position = stop;
                if (type === 0x2f) {
                    if (size || position !== end) fail('invalid end-of-track');
                    ended = true;
                } else if (type === 0x03) {
                    if (tick !== 0 || name) fail('unsupported track name event');
                    name = trackName(data);
                } else if (type === 0x51) {
                    if (size !== 3) fail('invalid tempo');
                    const tempo = data[0] * 65536 + data[1] * 256 + data[2];
                    if (!tempo) fail('invalid tempo');
                    addGlobal(tempos, toTick(tick, true), tempo, 'tempo');
                } else if (type === 0x58) {
                    if ((size !== 2 && size !== 4) || !data[0] || data[1] > 6) fail('unsupported time signature');
                    addGlobal(meters, toTick(tick), [data[0], 2 ** data[1]], 'time signature');
                } else if (type === 0x59) {
                    const fifths = data[0] > 127 ? data[0] - 256 : data[0];
                    if (size !== 2 || fifths < -7 || fifths > 7 || data[1] > 1) fail('invalid key signature');
                    addGlobal(keys, toTick(tick), [fifths, data[1]], 'key signature');
                } else if (type === 0x21) {
                    if (size !== 1 || data[0] !== 0) fail('multiple MIDI ports are not supported');
                } else if (type === 0x05 || karaoke && type === 0x01) {
                    const text = trackName(data);
                    if (karaoke && text.startsWith('@')) {
                        if (tick !== 0) fail('karaoke header must precede the notes');
                        if (text.startsWith('@T')) titles.push(text.slice(2));
                        else if (!/^@(?:KMIDI KARAOKE FILE|V\d+|L[A-Za-z]+)$/.test(text)) {
                            fail('unsupported karaoke header');
                        }
                    } else {
                        if (!text || text.includes('/') || text.includes('\\') || /[\r\n]/.test(text)) {
                            fail('unsupported lyric line break or empty lyric');
                        }
                        lyrics.push({ tick: toTick(tick, true), text });
                    }
                } else {
                    fail(`unsupported metadata event 0x${type.toString(16)}`);
                }
                continue;
            }
            if (status >= 0xf0) fail('system-exclusive and system events are not supported');
            const kind = status & 0xf0, channel = status & 15;
            const a = first === undefined ? byte() : first;
            const b = kind === 0xc0 || kind === 0xd0 ? 0 : byte();
            if (a > 127 || b > 127) fail('invalid channel event');
            const part = channelFor(channel);
            if (kind === 0x90 && b !== 0) {
                if (channel === 9 && !DRUMS.has(a)) fail(`unsupported percussion note ${a}`);
                if (part.active.has(a)) fail('overlapping notes of the same pitch are not supported');
                part.active.set(a, { start: toTick(tick, true), pitch: a, velocity: b });
                part.hasNotes = true;
            } else if (kind === 0x80 || kind === 0x90) {
                const note = part.active.get(a);
                if (!note) fail('note-off without matching note-on');
                note.end = toTick(tick, true);
                if (note.end <= note.start) fail('note is too short after quantization');
                if (++noteCount > MAX_NOTES) fail('too many notes');
                part.notes.push(note);
                part.active.delete(a);
            } else if (kind === 0xc0) {
                if (part.hasNotes || tick !== 0) fail('instrument changes are not supported');
                part.program = a;
            } else if (kind === 0xb0 && a === 121 && b === 0 && tick === 0) {
                // Resetting controllers before the first note has no audible effect.
            } else if (kind === 0xb0 && tick === 0 && !part.hasNotes && (a === 7 || a === 10)) {
                if (a === 7) part.volume = b;
                else part.pan = b;
            } else if (kind === 0xb0 && tick === 0 && !part.hasNotes && (a === 100 || a === 101)
                && (b === 0 || b === 127)) {
                if (a === 100) part.rpnLsb = b;
                else part.rpnMsb = b;
            } else if (kind === 0xb0 && tick === 0 && !part.hasNotes && a === 6 && b === 12
                && part.rpnMsb === 0 && part.rpnLsb === 0) {
                // Pitch-bend sensitivity is immaterial when non-centered bends are rejected.
            } else if (kind === 0xb0 && tick === 0 && !part.hasNotes
                && ((a === 91 || a === 93 || a === 1 || a === 64) && b === 0 || a === 11 && b === 127)) {
                // These initial controller values are neutral.
            } else if (kind === 0xe0 && a === 0 && b === 64) {
                // A centered pitch bend has no effect.
            } else {
                fail('expressive MIDI channel events are not supported');
            }
        }
        if (!ended) fail('track is missing end-of-track');
        for (const part of channels.values()) {
            if (part.active.size) fail('track contains unterminated notes');
            if (part.notes.length) {
                part.name = name || `Track ${trackIndex + 1}`;
                part.trackIndex = trackIndex;
                if (parts.length >= MAX_PARTS) fail('too many parts');
                parts.push(part);
            }
        }
        if (lyrics.length) lyricTracks.push({ trackIndex, lyrics });
        limit = bytes.length;
    }
    if (position !== bytes.length) fail('unexpected trailing data');
    if (!parts.length) fail('file contains no notes');
    if (titles.length > 2) fail('more than two karaoke title fields are not supported');
    for (const part of parts) {
        part.noteStarts = new Map();
        for (const note of part.notes) {
            const previous = part.noteStarts.get(note.start);
            if (!previous || note.pitch < previous.pitch) part.noteStarts.set(note.start, note);
        }
    }
    for (const track of lyricTracks) {
        const candidates = parts.filter(part => part.channel !== 9
            && track.lyrics.every(lyric => part.noteStarts.has(lyric.tick)));
        const local = candidates.filter(part => part.trackIndex === track.trackIndex);
        const matches = local.length ? local : candidates;
        if (matches.length !== 1) fail('lyrics cannot be matched unambiguously to notes');
        const part = matches[0];
        let continuing = false;
        for (const lyric of track.lyrics) {
            const note = part.noteStarts.get(lyric.tick);
            if (note.lyric) fail('multiple lyrics at one note are not supported');
            const text = lyric.text.trimEnd();
            const next = text.endsWith('-');
            const syllable = next ? text.slice(0, -1) : text;
            if (!syllable) fail('empty lyric syllable');
            note.lyric = { text: syllable, syllabic: continuing ? next ? 'middle' : 'end' : next ? 'begin' : 'single' };
            continuing = next;
        }
        if (continuing) fail('unfinished lyric syllable');
    }
    return { parts, tempos, meters, keys, titles };
}

const DURATIONS = [
    [1920, 'whole'], [960, 'half'], [480, 'quarter'], [240, 'eighth'],
    [120, '16th'], [60, '32nd'], [30, '64th'],
].flatMap(([ticks, type]) => {
    const values = [{ ticks, type, dots: 0 }];
    let dotted = ticks;
    for (let dots = 1; dots <= 3; dots++) {
        dotted += ticks / 2 ** dots;
        if (Number.isInteger(dotted) && dotted % GRID === 0) values.push({ ticks: dotted, type, dots });
    }
    return values;
}).sort((a, b) => b.ticks - a.ticks);

function pitchXml(pitch) {
    const names = [['C', 0], ['C', 1], ['D', 0], ['D', 1], ['E', 0], ['F', 0],
        ['F', 1], ['G', 0], ['G', 1], ['A', 0], ['A', 1], ['B', 0]];
    const [step, alter] = names[pitch % 12];
    return `<pitch><step>${step}</step>${alter ? '<alter>1</alter>' : ''}<octave>${Math.floor(pitch / 12) - 1}</octave></pitch>`;
}

function measuresFor(midi) {
    let lastNote = 0, lastEvent = 0;
    for (const part of midi.parts) for (const note of part.notes) lastNote = Math.max(lastNote, note.end);
    for (const events of [midi.tempos, midi.meters, midi.keys]) {
        for (const tick of events.keys()) lastEvent = Math.max(lastEvent, tick);
    }
    const finish = Math.max(lastNote, lastEvent + GRID);
    const measures = [];
    let start = 0, meter = [4, 4], key = [0, 0];
    const meterTicks = [...midi.meters.keys()].sort((a, b) => a - b);
    const keyTicks = [...midi.keys.keys()].sort((a, b) => a - b);
    let meterIndex = 0, keyIndex = 0;
    while (start < finish) {
        if (measures.length >= MAX_MEASURES) fail('too many measures');
        meter = midi.meters.get(start) || meter;
        key = midi.keys.get(start) || key;
        const length = DIVISION * 4 * meter[0] / meter[1];
        if (!Number.isInteger(length) || length % GRID) fail('time signature cannot be represented');
        const end = start + length;
        if (meterTicks[meterIndex] === start) meterIndex++;
        if (keyTicks[keyIndex] === start) keyIndex++;
        if (meterTicks[meterIndex] < end) fail('time signature changes must fall on a measure boundary');
        if (keyTicks[keyIndex] < end) fail('key signature changes must fall on a measure boundary');
        measures.push({ start, end, meter, key });
        start = end;
    }
    return measures;
}

function renderPart(part, partIndex, measures, tempos) {
    let output = `<part id="P${partIndex + 1}">`;
    const sortedNotes = [...part.notes].sort((a, b) => a.start - b.start);
    let nextNote = 0, active = [];
    for (let index = 0; index < measures.length; index++) {
        const measure = measures[index];
        output += `<measure number="${index + 1}">`;
        if (index === 0 || measures[index - 1].meter !== measure.meter || measures[index - 1].key !== measure.key) {
            output += '<attributes>';
            if (index === 0) output += `<divisions>${DIVISION}</divisions>`;
            if (index === 0 || measures[index - 1].key !== measure.key) {
                output += `<key><fifths>${measure.key[0]}</fifths><mode>${measure.key[1] ? 'minor' : 'major'}</mode></key>`;
            }
            if (index === 0 || measures[index - 1].meter !== measure.meter) {
                output += `<time><beats>${measure.meter[0]}</beats><beat-type>${measure.meter[1]}</beat-type></time>`;
            }
            if (index === 0) output += part.channel === 9
                ? '<clef><sign>percussion</sign></clef>' : '<clef><sign>G</sign><line>2</line></clef>';
            output += '</attributes>';
        }
        active = active.filter(note => note.end > measure.start);
        while (nextNote < sortedNotes.length && sortedNotes[nextNote].start < measure.end) {
            active.push(sortedNotes[nextNote++]);
        }
        const notes = active;
        const boundaries = new Set([measure.start, measure.end]);
        for (const note of notes) {
            boundaries.add(Math.max(note.start, measure.start));
            boundaries.add(Math.min(note.end, measure.end));
        }
        if (partIndex === 0) {
            for (const tick of tempos.keys()) if (tick >= measure.start && tick < measure.end) boundaries.add(tick);
        }
        const points = [...boundaries].sort((a, b) => a - b);
        for (let i = 0; i < points.length - 1; i++) {
            let current = points[i];
            const stop = points[i + 1];
            if (partIndex === 0 && tempos.has(current)) {
                const bpm = 60000000 / tempos.get(current);
                output += `<direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${bpm}</per-minute></metronome></direction-type><sound tempo="${bpm}"/></direction>`;
            }
            const sounding = notes.filter(note => note.start <= current && note.end >= stop)
                .sort((a, b) => a.pitch - b.pitch);
            if (sounding.length > 32) fail('more than 32 simultaneous notes are not supported');
            while (current < stop) {
                const duration = DURATIONS.find(value => value.ticks <= stop - current);
                if (!duration) fail('note duration cannot be represented');
                const next = current + duration.ticks;
                const chord = sounding.length ? sounding : [null];
                for (let n = 0; n < chord.length; n++) {
                    const note = chord[n];
                    const tieStop = note && current > note.start;
                    const tieStart = note && next < note.end;
                    output += `<note${note ? ` dynamics="${note.velocity / 0.9}"` : ''}>`;
                    if (n) output += '<chord/>';
                    if (!note) {
                        output += '<rest/>';
                    } else if (part.channel === 9) {
                        const [, step, octave] = DRUMS.get(note.pitch);
                        output += `<unpitched><display-step>${step}</display-step><display-octave>${octave}</display-octave></unpitched>`;
                    } else {
                        output += pitchXml(note.pitch);
                    }
                    output += `<duration>${duration.ticks}</duration>`;
                    if (tieStop) output += '<tie type="stop"/>';
                    if (tieStart) output += '<tie type="start"/>';
                    if (note && part.channel === 9) output += `<instrument id="P${partIndex + 1}-I${note.pitch}"/>`;
                    output += `<type>${duration.type}</type>${'<dot/>'.repeat(duration.dots)}`;
                    if (note && part.channel === 9) {
                        const head = DRUMS.get(note.pitch)[3];
                        if (head !== 'normal') output += `<notehead>${head}</notehead>`;
                    }
                    if (tieStop || tieStart) {
                        output += '<notations>';
                        if (tieStop) output += '<tied type="stop"/>';
                        if (tieStart) output += '<tied type="start"/>';
                        output += '</notations>';
                    }
                    if (note?.lyric && current === note.start) {
                        output += `<lyric number="1"><syllabic>${note.lyric.syllabic}</syllabic>`
                            + `<text>${escapeXml(note.lyric.text)}</text></lyric>`;
                    }
                    output += '</note>';
                }
                current = next;
            }
        }
        output += '</measure>';
    }
    return `${output}</part>`;
}

export function importMidi(bytes, karaoke = false) {
    if (!(bytes instanceof Uint8Array)) throw new TypeError('Expected MIDI data as a Uint8Array');
    const midi = parseMidi(bytes, karaoke);
    const measures = measuresFor(midi);
    let xml = '<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0">';
    if (midi.titles.length) xml += `<work><work-title>${escapeXml(midi.titles[0])}</work-title></work>`;
    if (midi.titles.length > 1) {
        xml += `<identification><creator type="composer">${escapeXml(midi.titles[1])}</creator></identification>`;
    }
    xml += '<part-list>';
    for (let i = 0; i < midi.parts.length; i++) {
        const part = midi.parts[i], id = `P${i + 1}`;
        const pitches = part.channel === 9 ? [...new Set(part.notes.map(note => note.pitch))].sort((a, b) => a - b) : [1];
        xml += `<score-part id="${id}"><part-name>${escapeXml(part.name)}</part-name>`;
        for (const pitch of pitches) {
            const name = part.channel === 9 ? DRUMS.get(pitch)[0] : part.name;
            xml += `<score-instrument id="${id}-I${pitch}"><instrument-name>${escapeXml(name)}</instrument-name></score-instrument>`;
        }
        for (const pitch of pitches) {
            xml += `<midi-instrument id="${id}-I${pitch}"><midi-channel>${part.channel + 1}</midi-channel>`
                + `<midi-program>${part.program + 1}</midi-program>`
                + (part.channel === 9 ? `<midi-unpitched>${pitch + 1}</midi-unpitched>` : '')
                + (part.volume === undefined ? '' : `<volume>${part.volume * 100 / 127}</volume>`)
                + (part.pan === undefined ? '' : `<pan>${part.pan * 180 / 127 - 90}</pan>`)
                + '</midi-instrument>';
        }
        xml += '</score-part>';
    }
    xml += '</part-list>';
    for (let i = 0; i < midi.parts.length; i++) xml += renderPart(midi.parts[i], i, measures, midi.tempos);
    return new TextEncoder().encode(`${xml}</score-partwise>`);
}
