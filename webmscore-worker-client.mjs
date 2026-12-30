import { rasterizePng, renderPdf } from './webmscore.mjs';

let logLevel = 0;

export default class WebMscoreWorker {
    #worker;
    #pending = new Map();
    #nextId = 0;
    #closed = false;
    #destroyed = false;

    static get ready() {
        return Promise.resolve();
    }

    static async version() {
        return 470;
    }

    static async setLogLevel(level) {
        if (!Number.isInteger(level) || level < 0 || level > 2) {
            throw new RangeError('Log level must be 0, 1, or 2');
        }
        logLevel = level;
    }

    static async load(format, data, fonts = [], doLayout = true) {
        const resolvedFonts = await fonts;
        const instance = new WebMscoreWorker();
        try {
            await instance.#call('setLogLevel', [logLevel]);
            await instance.#call('load', [format, data, resolvedFonts, doLayout]);
            return instance;
        } catch (error) {
            instance.#stop(error);
            throw error;
        }
    }

    constructor() {
        this.#worker = new Worker(new URL('./webmscore-worker.mjs', import.meta.url), { type: 'module' });
        this.#worker.addEventListener('message', ({ data }) => {
            const request = this.#pending.get(data.id);
            if (!request) {
                this.#stop(new Error('Unexpected WebMscore worker response'));
                return;
            }
            this.#pending.delete(data.id);
            if (data.error) {
                const ErrorType = { Error, TypeError, RangeError }[data.error.name] || Error;
                request.reject(new ErrorType(data.error.message));
            } else {
                request.resolve(data.result);
            }
        });
        this.#worker.addEventListener('error', event => {
            this.#stop(new Error(`WebMscore worker failed: ${event.message || 'unknown error'}`));
        });
        this.#worker.addEventListener('messageerror', () => this.#stop(new Error('Invalid WebMscore worker message')));
    }

    #stop(error) {
        if (this.#closed) return;
        this.#closed = true;
        this.#worker.terminate();
        for (const request of this.#pending.values()) request.reject(error);
        this.#pending.clear();
    }

    #call(method, params = []) {
        if (this.#closed) return Promise.reject(new Error('WebMscore worker is closed'));
        if (this.#destroyed) return Promise.reject(new Error('Score has been destroyed'));
        const id = this.#nextId++;
        return new Promise((resolve, reject) => {
            this.#pending.set(id, { resolve, reject });
            try {
                this.#worker.postMessage({ id, method, params });
            } catch (error) {
                this.#pending.delete(id);
                reject(error);
            }
        });
    }

    setExcerptId(id) { return this.#call('setExcerptId', [id]); }
    getExcerptId() { return this.#call('getExcerptId'); }
    generateExcerpts() { return this.#call('generateExcerpts'); }
    title() { return this.#call('title'); }
    titleFilenameSafe() { return this.#call('titleFilenameSafe'); }
    npages() { return this.#call('npages'); }
    metadata() { return this.#call('metadata'); }
    measurePositions() { return this.#call('measurePositions'); }
    segmentPositions() { return this.#call('segmentPositions'); }
    saveXml() { return this.#call('saveXml'); }
    saveMxl() { return this.#call('saveMxl'); }
    saveMsc(format = 'mscz') { return this.#call('saveMsc', [format]); }
    saveSvg(pageNumber = 0, drawPageBackground = false) {
        return this.#call('saveSvg', [pageNumber, drawPageBackground]);
    }
    async savePng(pageNumber = 0, drawPageBackground = false, transparent = true) {
        if (typeof transparent !== 'boolean') throw new TypeError('Transparent flag must be a boolean');
        return rasterizePng(await this.saveSvg(pageNumber, drawPageBackground), transparent);
    }
    async savePdf() {
        const pages = await this.#call('pdfPages');
        return renderPdf(pages.length, index => pages[index]);
    }
    saveMidi(midiExpandRepeats = true, exportRPNs = true) {
        return this.#call('saveMidi', [midiExpandRepeats, exportRPNs]);
    }
    setSoundFont(data) { return this.#call('setSoundFont', [data]); }
    saveAudio(format) { return this.#call('saveAudio', [format]); }
    savePositions(ofSegments = false) { return this.#call('savePositions', [ofSegments]); }
    saveMetadata() { return this.#call('saveMetadata'); }

    async synthAudio(starttime = 0) {
        const id = await this.#call('synthAudio', [starttime]);
        return (cancel = false) => this.#call('readSynth', [id, cancel]);
    }

    async synthAudioBatch(starttime = 0, batchSize = 1) {
        const id = await this.#call('synthAudioBatch', [starttime, batchSize]);
        return (cancel = false) => this.#call('readSynth', [id, cancel]);
    }

    destroy(soft = true) {
        if (typeof soft !== 'boolean') throw new TypeError('Destroy flag must be a boolean');
        if (!soft) {
            this.#stop(new Error('WebMscore worker is closed'));
            return Promise.resolve();
        }
        if (this.#destroyed) return Promise.reject(new Error('Score has been destroyed'));
        const result = this.#call('destroy', [true]);
        this.#destroyed = true;
        return result;
    }
}
