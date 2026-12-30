import WebMscore from './webmscore.mjs';

let score;
let nextStreamId = 0;
const streams = new Map();
const scoreMethods = new Set([
    'setExcerptId', 'getExcerptId', 'generateExcerpts', 'title', 'titleFilenameSafe', 'npages',
    'metadata', 'measurePositions', 'segmentPositions', 'saveXml', 'saveMxl', 'saveMsc',
    'saveSvg', 'saveMidi', 'setSoundFont', 'saveAudio', 'savePositions',
    'saveMetadata', 'destroy',
]);

async function dispatch(method, params) {
    if (method === 'setLogLevel') return WebMscore.setLogLevel(...params);
    if (method === 'load') {
        if (score) throw new Error('A score is already loaded');
        score = await WebMscore.load(...params);
        return;
    }
    if (!score) throw new Error('Score not loaded');
    if (method === 'pdfPages') {
        const pages = await score.npages();
        const result = [];
        for (let index = 0; index < pages; index++) result.push(await score.saveSvg(index));
        return result;
    }
    if (method === 'synthAudio' || method === 'synthAudioBatch') {
        const stream = await score[method](...params);
        const id = ++nextStreamId;
        streams.set(id, stream);
        return id;
    }
    if (method === 'readSynth') {
        const stream = streams.get(params[0]);
        if (!stream) throw new Error('Audio stream not found');
        return stream(params[1]);
    }
    if (!scoreMethods.has(method)) throw new Error('Unsupported score operation');
    const result = await score[method](...params);
    if (method === 'destroy') {
        score = undefined;
        streams.clear();
    }
    return result;
}

let queue = Promise.resolve();
self.addEventListener('message', ({ data }) => {
    queue = queue.then(async () => {
        try {
            const result = await dispatch(data.method, data.params);
            self.postMessage({ id: data.id, result });
        } catch (error) {
            self.postMessage({
                id: data.id,
                error: { name: error?.name || 'Error', message: error?.message || String(error) },
            });
        }
    });
});
