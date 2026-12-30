export async function createWorkerScoreInspector() {
    const worker = new Worker(new URL('./score-inspector-worker.mjs', import.meta.url), { type: 'module' });
    const pending = new Map();
    let nextId = 0;
    let closed = false;

    function stop(error) {
        if (closed) return;
        closed = true;
        worker.terminate();
        for (const { reject } of pending.values()) reject(error);
        pending.clear();
    }

    worker.addEventListener('error', event => {
        stop(new Error(`Score worker failed: ${event.message || 'unknown error'}`));
    });
    worker.addEventListener('messageerror', () => stop(new Error('Invalid score worker message')));
    worker.addEventListener('message', ({ data }) => {
        const entry = pending.get(data.id);
        if (!entry) {
            stop(new Error('Unexpected score worker response'));
            return;
        }
        pending.delete(data.id);
        if (data.error) {
            const ErrorType = { Error, TypeError, RangeError }[data.error.name] || Error;
            entry.reject(new ErrorType(data.error.message));
        } else {
            entry.resolve(data.result);
        }
    });

    function call(method, data, page, soundfont, audioOptions) {
        if (closed) return Promise.reject(new Error('Score worker is closed'));
        if (method !== 'init' && method !== 'readSynth' && !(data instanceof Uint8Array)) {
            return Promise.reject(new TypeError('Expected score data as a Uint8Array'));
        }
        if (['exportWav', 'exportMusicXmlWav', 'startSynth', 'startMusicXmlSynth'].includes(method)
            && !(soundfont instanceof Uint8Array)) {
            return Promise.reject(new TypeError('Expected SoundFont data as a Uint8Array'));
        }
        const id = nextId++;
        const copy = data instanceof Uint8Array ? new Uint8Array(data) : data;
        const soundfontCopy = soundfont instanceof Uint8Array ? new Uint8Array(soundfont) : soundfont;
        return new Promise((resolve, reject) => {
            pending.set(id, { resolve, reject });
            try {
                const transfer = [];
                if (copy instanceof Uint8Array) transfer.push(copy.buffer);
                if (soundfontCopy instanceof Uint8Array) transfer.push(soundfontCopy.buffer);
                worker.postMessage({ id, method, data: copy, page, soundfont: soundfontCopy, audioOptions }, transfer);
            } catch (error) {
                pending.delete(id);
                reject(error);
            }
        });
    }

    try {
        await call('init');
    } catch (error) {
        stop(error);
        throw error;
    }
    return {
        inspect: data => call('inspect', data),
        packMscx: data => call('packMscx', data),
        exportMscx: data => call('exportMscx', data),
        inspectMusicXml: data => call('inspectMusicXml', data),
        importGuitarPro: data => call('importGuitarPro', data),
        exportMetadata: data => call('exportMetadata', data),
        exportMusicXmlMetadata: data => call('exportMusicXmlMetadata', data),
        exportPositions: (data, ofSegments = false) => call('exportPositions', data, ofSegments),
        exportMusicXmlPositions: (data, ofSegments = false) => call('exportMusicXmlPositions', data, ofSegments),
        exportMusicXml: data => call('exportMusicXml', data),
        reexportMusicXml: data => call('reexportMusicXml', data),
        extractMxl: data => call('extractMxl', data),
        exportMxl: data => call('exportMxl', data),
        exportMusicXmlMxl: data => call('exportMusicXmlMxl', data),
        exportMusicXmlMscz: data => call('exportMusicXmlMscz', data),
        generateExcerpts: data => call('generateExcerpts', data),
        generateMusicXmlExcerpts: data => call('generateMusicXmlExcerpts', data),
        exportExcerpt: (data, excerptId) => call('exportExcerpt', data, excerptId),
        renderSvg: (data, page = 0) => call('renderSvg', data, page),
        renderMusicXmlSvg: (data, page = 0) => call('renderMusicXmlSvg', data, page),
        exportMidi: (data, expandRepeats = true, exportRPNs = true) =>
            call('exportMidi', data, expandRepeats, undefined, exportRPNs),
        exportMusicXmlMidi: (data, expandRepeats = true, exportRPNs = true) =>
            call('exportMusicXmlMidi', data, expandRepeats, undefined, exportRPNs),
        exportWav: (data, soundfont, options) => call('exportWav', data, undefined, soundfont, options),
        exportMusicXmlWav: (data, soundfont, options) => call('exportMusicXmlWav', data, undefined, soundfont, options),
        async synthAudio(data, soundfont, starttime = 0) {
            const id = await call('startSynth', data, starttime, soundfont);
            return (cancel = false) => call('readSynth', undefined, id, undefined, Boolean(cancel));
        },
        async synthMusicXmlAudio(data, soundfont, starttime = 0) {
            const id = await call('startMusicXmlSynth', data, starttime, soundfont);
            return (cancel = false) => call('readSynth', undefined, id, undefined, Boolean(cancel));
        },
        close: () => stop(new Error('Score worker is closed')),
    };
}
