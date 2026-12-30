import { createScoreInspector } from './score-inspector.mjs';
import { importMidi } from './midi-import.mjs';

let inspectorPromise;
let audioPromise;
let soundfont;
let logLevelSet = false;
let logLevel = 0;
const fontInspectors = new Set();
let synthStream;

function inspector() {
    if (!inspectorPromise) inspectorPromise = createScoreInspector();
    return inspectorPromise;
}

function audioRenderer() {
    if (!audioPromise) {
        audioPromise = import('./score-audio-renderer.mjs')
            .then(({ createScoreAudioRenderer }) => createScoreAudioRenderer());
    }
    return audioPromise;
}

export async function rasterizePng(svg, transparent) {
    if (typeof process !== 'undefined' && process.versions?.node
        && (typeof document === 'undefined' || typeof Image === 'undefined')) {
        const { renderNodePng } = await import('./node-png.mjs');
        return renderNodePng(svg, transparent);
    }
    if (typeof document === 'undefined' || typeof Image === 'undefined') {
        throw new Error('PNG export requires browser canvas support');
    }
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    try {
        const image = new Image();
        image.src = url;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        if (!canvas.width || !canvas.height) throw new Error('Invalid PNG dimensions');
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Browser canvas is unavailable');
        if (!transparent) {
            context.fillStyle = 'white';
            context.fillRect(0, 0, canvas.width, canvas.height);
        }
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise((resolve, reject) => {
            canvas.toBlob(result => result ? resolve(result) : reject(new Error('PNG encoding failed')), 'image/png');
        });
        return new Uint8Array(await blob.arrayBuffer());
    } finally {
        URL.revokeObjectURL(url);
    }
}

export async function renderPdf(pages, renderPage) {
    const { PDFDocument } = await import('./pdf-lib.mjs');
    const document = await PDFDocument.create();
    for (let index = 0; index < pages; index++) {
        const svg = await renderPage(index);
        const dimensions = /^<svg\b[^>]*\bwidth="([\d.]+)in"[^>]*\bheight="([\d.]+)in"/.exec(svg);
        if (!dimensions) throw new Error('Invalid SVG page dimensions');
        const width = Number(dimensions[1]) * 72;
        const height = Number(dimensions[2]) * 72;
        if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) {
            throw new Error('Invalid SVG page dimensions');
        }
        const png = await rasterizePng(svg, false);
        const image = await document.embedPng(png);
        const page = document.addPage([width, height]);
        page.drawImage(image, { x: 0, y: 0, width, height });
    }
    return document.save();
}

export default class WebMscore {
    #data;
    #inspector;
    #info;
    #format;
    #stream;
    #sourceMscx;
    #doLayout;
    #ownsInspector;
    #excerptId = -1;
    #excerptData;
    #excerptInfo;

    static get ready() {
        return inspector().then(() => undefined);
    }

    static async version() {
        await WebMscore.ready;
        return 470;
    }

    static async setLogLevel(level) {
        if (!Number.isInteger(level) || level < 0 || level > 2) {
            throw new RangeError('Log level must be 0, 1, or 2');
        }
        logLevelSet = true;
        logLevel = level;
        (await inspector()).setLogLevel(level);
        for (const engine of fontInspectors) engine.setLogLevel(level);
    }

    static async load(format, data, fonts = [], doLayout = true) {
        const guitarPro = ['gp', 'gtp', 'gp3', 'gp4', 'gp5', 'gpx', 'ptb'].includes(format);
        const midi = format === 'mid' || format === 'midi' || format === 'kar';
        if (format !== 'mscz' && format !== 'mscx' && format !== 'musicxml' && format !== 'xml'
            && format !== 'mxl' && !guitarPro && !midi) {
            throw new Error('Unsupported score input format');
        }
        if (!(data instanceof Uint8Array)) throw new TypeError('Expected score data as a Uint8Array');
        const extraFonts = await fonts;
        if (!Array.isArray(extraFonts)) throw new TypeError('Expected an array of font data');
        for (const font of extraFonts) {
            if (!(font instanceof Uint8Array)) throw new TypeError('Expected font data as a Uint8Array');
            if (!font.length) throw new Error('font is empty');
        }
        if (typeof doLayout !== 'boolean') throw new TypeError('Layout flag must be a boolean');
        const midiXml = midi ? importMidi(data, format === 'kar') : undefined;
        const ownsInspector = extraFonts.length > 0;
        const engine = ownsInspector ? await createScoreInspector() : await inspector();
        if (ownsInspector && logLevelSet) engine.setLogLevel(logLevel);
        for (const font of extraFonts) engine.addFont(font);
        const copy = guitarPro ? engine.importGuitarPro(data, doLayout) : format === 'mxl' ? engine.extractMxl(data)
            : format === 'mscx' ? engine.packMscx(data) : midi ? midiXml : new Uint8Array(data);
        const native = guitarPro || format === 'mscz' || format === 'mscx';
        const info = native ? engine.inspect(copy, doLayout) : engine.inspectMusicXml(copy, doLayout);
        if (!logLevelSet) engine.setLogLevel(0);
        if (ownsInspector) fontInspectors.add(engine);
        return new WebMscore(engine, copy, info, native ? 'mscz' : format === 'mxl' || midi ? 'musicxml' : format,
            format === 'mscx' ? new Uint8Array(data) : undefined, doLayout, ownsInspector);
    }

    static get hasSoundfont() {
        return soundfont !== undefined;
    }

    static async setSoundFont(data) {
        if (!(data instanceof Uint8Array)) throw new TypeError('Expected SoundFont data as a Uint8Array');
        if (!data.length) throw new Error('SoundFont is empty');
        soundfont = new Uint8Array(data);
    }

    constructor(engine, data, info, format, sourceMscx, doLayout, ownsInspector) {
        this.#inspector = engine;
        this.#data = data;
        this.#info = info;
        this.#format = format;
        this.#sourceMscx = sourceMscx;
        this.#doLayout = doLayout;
        this.#ownsInspector = ownsInspector;
    }

    #ensureActive() {
        if (!this.#data) throw new Error('Score has been destroyed');
    }

    async npages() {
        this.#ensureActive();
        if (!this.#excerptInfo && !this.#info.pages) {
            this.#info = this.#format === 'mscz'
                ? this.#inspector.inspect(this.#data) : this.#inspector.inspectMusicXml(this.#data);
        }
        return (this.#excerptInfo || this.#info).pages;
    }

    async title() {
        this.#ensureActive();
        return this.#info.title;
    }

    async titleFilenameSafe() {
        return (await this.title()).replace(/[\s<>:{}"/\\|?*~.\x00-\x1f]+/g, '_');
    }

    async saveMetadata() {
        this.#ensureActive();
        return this.#format === 'mscz'
            ? this.#inspector.exportMetadata(this.#data, this.#doLayout)
            : this.#inspector.exportMusicXmlMetadata(this.#data, this.#doLayout);
    }

    async metadata() {
        return JSON.parse(await this.saveMetadata());
    }

    async savePositions(ofSegments = false) {
        this.#ensureActive();
        const data = this.#excerptData || this.#data;
        return this.#excerptData || this.#format === 'mscz'
            ? this.#inspector.exportPositions(data, ofSegments)
            : this.#inspector.exportMusicXmlPositions(this.#data, ofSegments);
    }

    async measurePositions() {
        return JSON.parse(await this.savePositions(false));
    }

    async segmentPositions() {
        return JSON.parse(await this.savePositions(true));
    }

    async setExcerptId(id) {
        this.#ensureActive();
        if (!Number.isInteger(id) || id < -1 || id > 0x7fffffff) {
            throw new RangeError('Excerpt index must be -1 or a non-negative integer');
        }
        if (id === -1) {
            this.#excerptId = -1;
            this.#excerptData = undefined;
            this.#excerptInfo = undefined;
            return;
        }
        const metadata = await this.metadata();
        this.#ensureActive();
        const needsGeneration = metadata.excerpts.length === 0;
        const count = needsGeneration
            ? metadata.parts.filter(part => part.isVisible === 'true').length : metadata.excerpts.length;
        if (id >= count) throw new RangeError('Excerpt index is out of range');
        const master = needsGeneration
            ? this.#format === 'mscz'
                ? this.#inspector.generateExcerpts(this.#data)
                : this.#inspector.generateMusicXmlExcerpts(this.#data)
            : this.#data;
        const masterInfo = needsGeneration ? this.#inspector.inspect(master) : this.#info;
        const data = this.#inspector.exportExcerpt(master, id);
        const info = this.#inspector.inspect(data);
        if (needsGeneration) {
            this.#data = master;
            this.#info = masterInfo;
            this.#format = 'mscz';
            this.#sourceMscx = undefined;
        }
        this.#excerptId = id;
        this.#excerptData = data;
        this.#excerptInfo = info;
    }

    async getExcerptId() {
        this.#ensureActive();
        return this.#excerptId;
    }

    async generateExcerpts() {
        this.#ensureActive();
        const metadata = await this.metadata();
        this.#ensureActive();
        if (metadata.excerpts.length || !metadata.parts.some(part => part.isVisible === 'true')) return;
        const data = this.#format === 'mscz'
            ? this.#inspector.generateExcerpts(this.#data)
            : this.#inspector.generateMusicXmlExcerpts(this.#data);
        const info = this.#inspector.inspect(data);
        this.#data = data;
        this.#info = info;
        this.#format = 'mscz';
        this.#sourceMscx = undefined;
    }

    async saveXml() {
        this.#ensureActive();
        return this.#excerptData || this.#format === 'mscz'
            ? this.#inspector.exportMusicXml(this.#excerptData || this.#data)
            : this.#inspector.reexportMusicXml(this.#data);
    }

    async saveMxl() {
        this.#ensureActive();
        return this.#excerptData || this.#format === 'mscz'
            ? this.#inspector.exportMxl(this.#excerptData || this.#data)
            : this.#inspector.exportMusicXmlMxl(this.#data);
    }

    async saveMsc(format = 'mscz') {
        this.#ensureActive();
        if (format === 'mscx' && this.#sourceMscx && !this.#excerptData) return this.#sourceMscx.slice();
        if (format === 'mscx') {
            const data = this.#excerptData || (this.#format === 'mscz'
                ? this.#data : this.#inspector.exportMusicXmlMscz(this.#data));
            return this.#inspector.exportMscx(data);
        }
        if (format !== 'mscz') throw new Error('Only MSCZ and MSCX output are supported');
        if (this.#excerptData) return this.#excerptData.slice();
        return this.#format === 'mscz'
            ? this.#data.slice() : this.#inspector.exportMusicXmlMscz(this.#data);
    }

    async saveSvg(pageNumber = 0, drawPageBackground = false) {
        this.#ensureActive();
        if (typeof drawPageBackground !== 'boolean') throw new TypeError('Background flag must be a boolean');
        const svg = this.#excerptData || this.#format === 'mscz'
            ? this.#inspector.renderSvg(this.#excerptData || this.#data, pageNumber)
            : this.#inspector.renderMusicXmlSvg(this.#data, pageNumber);
        if (!drawPageBackground) return svg;
        const end = svg.indexOf('>');
        if (end < 0) throw new Error('Invalid SVG output');
        return `${svg.slice(0, end + 1)}<rect width="100%" height="100%" fill="white"/>${svg.slice(end + 1)}`;
    }

    async savePng(pageNumber = 0, drawPageBackground = false, transparent = true) {
        this.#ensureActive();
        if (typeof transparent !== 'boolean') throw new TypeError('Transparent flag must be a boolean');
        const svg = await this.saveSvg(pageNumber, drawPageBackground);
        return rasterizePng(svg, transparent);
    }

    async savePdf() {
        this.#ensureActive();
        const data = this.#excerptData || this.#data;
        const native = !!this.#excerptData || this.#format === 'mscz';
        const engine = this.#inspector;
        const pages = await this.npages();
        return renderPdf(pages, index => native
            ? engine.renderSvg(data, index) : engine.renderMusicXmlSvg(data, index));
    }

    async saveMidi(midiExpandRepeats = true, exportRPNs = true) {
        this.#ensureActive();
        return this.#excerptData || this.#format === 'mscz'
            ? this.#inspector.exportMidi(this.#excerptData || this.#data, midiExpandRepeats, exportRPNs, this.#doLayout)
            : this.#inspector.exportMusicXmlMidi(this.#data, midiExpandRepeats, exportRPNs, this.#doLayout);
    }

    async setSoundFont(data) {
        this.#ensureActive();
        return WebMscore.setSoundFont(data);
    }

    async saveAudio(format) {
        this.#ensureActive();
        if (format !== 'wav' && format !== 'flac' && format !== 'mp3' && format !== 'ogg') {
            throw new Error('Only WAV, FLAC, MP3 and OGG audio are supported');
        }
        if (!soundfont) throw new Error('The soundfont is not set');
        const selectedSoundfont = soundfont;
        const renderer = await audioRenderer();
        this.#ensureActive();
        const midi = this.#excerptData || this.#format === 'mscz'
            ? this.#inspector.exportMidi(this.#excerptData || this.#data) : this.#inspector.exportMusicXmlMidi(this.#data);
        if (format === 'flac') return renderer.renderFlac(midi, selectedSoundfont);
        if (format === 'mp3') return renderer.renderMp3(midi, selectedSoundfont);
        if (format === 'ogg') return renderer.renderOgg(midi, selectedSoundfont);
        return renderer.renderMidi(midi, selectedSoundfont);
    }

    async synthAudio(starttime = 0) {
        this.#ensureActive();
        if (!soundfont) throw new Error('The soundfont is not set');
        const selectedSoundfont = soundfont;
        const renderer = await audioRenderer();
        this.#ensureActive();
        const midi = this.#excerptData || this.#format === 'mscz'
            ? this.#inspector.exportMidi(this.#excerptData || this.#data) : this.#inspector.exportMusicXmlMidi(this.#data);
        const stream = renderer.startSynth(midi, selectedSoundfont, starttime);
        this.#stream = stream;
        synthStream = stream;
        return async (cancel = false) => {
            this.#ensureActive();
            return synthStream.next(cancel);
        };
    }

    async synthAudioBatch(starttime = 0, batchSize = 1) {
        if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1024) {
            throw new RangeError('Batch size must be an integer between 1 and 1024');
        }
        const next = await this.synthAudio(starttime);
        return async (cancel = false) => {
            const result = [];
            for (let i = 0; i < batchSize; i++) result.push(await next(cancel));
            return result;
        };
    }

    destroy(soft = true) {
        this.#ensureActive();
        if (soft !== true) throw new Error('Destroying the shared engine is not supported');
        if (this.#stream) this.#stream.close();
        if (this.#ownsInspector) fontInspectors.delete(this.#inspector);
        this.#data = undefined;
        this.#info = undefined;
        this.#inspector = undefined;
        this.#format = undefined;
        this.#sourceMscx = undefined;
        this.#excerptData = undefined;
        this.#excerptInfo = undefined;
    }
}
