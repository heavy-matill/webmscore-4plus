import { createScoreInspector } from './score-inspector.mjs';

let inspector;
let audio;
let synth;
let synthId = 0;
const methods = new Set([
    'inspect', 'packMscx', 'exportMscx', 'inspectMusicXml', 'importGuitarPro', 'exportMetadata', 'exportMusicXmlMetadata',
    'exportPositions', 'exportMusicXmlPositions',
    'exportMusicXml', 'reexportMusicXml', 'extractMxl', 'exportMxl', 'exportMusicXmlMxl', 'exportMusicXmlMscz',
    'generateExcerpts', 'generateMusicXmlExcerpts', 'exportExcerpt',
    'renderSvg', 'renderMusicXmlSvg', 'exportMidi', 'exportMusicXmlMidi', 'exportWav', 'exportMusicXmlWav',
    'startSynth', 'startMusicXmlSynth', 'readSynth',
]);

self.addEventListener('message', async ({ data: request }) => {
    try {
        if (!inspector) inspector = createScoreInspector();
        const engine = await inspector;
        if (request.method === 'init') {
            self.postMessage({ id: request.id });
            return;
        }
        if (!methods.has(request.method)) throw new Error('Unsupported score operation');
        let result;
        if (request.method === 'readSynth') {
            if (!synth || request.page !== synthId) throw new Error('Audio stream has been replaced');
            result = synth.next(request.audioOptions);
        } else if (['exportWav', 'exportMusicXmlWav', 'startSynth', 'startMusicXmlSynth'].includes(request.method)) {
            if (!audio) {
                audio = import('./score-audio-renderer.mjs')
                    .then(({ createScoreAudioRenderer }) => createScoreAudioRenderer());
            }
            const renderer = await audio;
            const fromXml = request.method === 'exportMusicXmlWav' || request.method === 'startMusicXmlSynth';
            const midi = fromXml ? engine.exportMusicXmlMidi(request.data) : engine.exportMidi(request.data);
            if (request.method === 'startSynth' || request.method === 'startMusicXmlSynth') {
                synth = renderer.startSynth(midi, request.soundfont, request.page);
                result = ++synthId;
            } else {
                result = renderer.renderMidi(midi, request.soundfont, request.audioOptions);
            }
        } else if (request.method === 'exportMidi' || request.method === 'exportMusicXmlMidi') {
            result = engine[request.method](request.data, request.page, request.audioOptions);
        } else {
            result = engine[request.method](request.data, request.page);
        }
        const transfer = result instanceof Uint8Array ? [result.buffer]
            : result?.chunk instanceof Uint8Array ? [result.chunk.buffer] : [];
        self.postMessage({ id: request.id, result }, transfer);
    } catch (error) {
        self.postMessage({
            id: request.id,
            error: { name: error?.name || 'Error', message: error?.message || String(error) },
        });
    }
});
