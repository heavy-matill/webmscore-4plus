import createScoreEngine from './score-engine.mjs';
import { createMD4 } from './resource-hash.mjs';

export async function createScoreInspector(options = {}) {
    let aborted = false;
    let scoreUsed = false;
    const imageHasher = await createMD4();
    const engine = await createScoreEngine({
        ...options,
        resourceHash(data) {
            return imageHasher.init().update(data).digest('binary');
        },
        onAbort(reason) {
            aborted = true;
            if (options.onAbort) options.onAbort(reason);
        },
    });
    if (engine._score_init() !== 0) {
        throw new Error(engine.UTF8ToString(engine._score_error()));
    }

    function withScore(data, operation, result, isFont = false) {
        if (aborted) {
            throw new Error('score engine aborted; create a new inspector');
        }
        if (!(data instanceof Uint8Array)) {
            throw new TypeError('Expected score data as a Uint8Array');
        }
        if (data.byteLength === 0) {
            throw new Error('score is empty');
        }
        if (data.byteLength > 0x7fffffff) {
            throw new RangeError('score is too large');
        }
        if (isFont && scoreUsed) throw new Error('Fonts must be added before using the score engine');
        const pointer = engine._malloc(data.byteLength);
        if (!pointer) {
            throw new Error('failed to allocate score buffer');
        }
        try {
            if (!isFont) scoreUsed = true;
            engine.HEAPU8.set(data, pointer);
            if (operation(pointer, data.byteLength) !== 0) {
                throw new Error(engine.UTF8ToString(engine._score_error()));
            }
            return result();
        } finally {
            if (!aborted) engine._free(pointer);
        }
    }

    function result() {
        const version = engine._score_version();
        return {
            version: version < 0 ? null : version,
            staves: engine._score_staves() >>> 0,
            measures: engine._score_measures() >>> 0,
            pages: engine._score_pages() >>> 0,
            title: engine.UTF8ToString(engine._score_title()),
            tags: JSON.parse(engine.UTF8ToString(engine._score_tags())),
        };
    }

    function xmlResult() {
        const start = engine._score_musicxml() >>> 0;
        const size = engine._score_musicxml_size() >>> 0;
        return new TextDecoder('utf-8', { fatal: true }).decode(engine.HEAPU8.subarray(start, start + size));
    }

    function xmlBytesResult() {
        const start = engine._score_musicxml() >>> 0;
        const size = engine._score_musicxml_size() >>> 0;
        return engine.HEAPU8.slice(start, start + size);
    }

    function svgResult() {
        const start = engine._score_svg() >>> 0;
        const size = engine._score_svg_size() >>> 0;
        return new TextDecoder('utf-8', { fatal: true }).decode(engine.HEAPU8.subarray(start, start + size));
    }

    function midiResult() {
        const start = engine._score_midi() >>> 0;
        const size = engine._score_midi_size() >>> 0;
        return engine.HEAPU8.slice(start, start + size);
    }

    function render(data, page, operation) {
        if (!Number.isInteger(page) || page < 0 || page > 0x7fffffff) {
            throw new RangeError('SVG page index must be a non-negative integer');
        }
        return withScore(data, (pointer, size) => operation(pointer, size, page), svgResult);
    }

    function midi(data, expandRepeats, exportRPNs, doLayout, operation) {
        if (typeof expandRepeats !== 'boolean' || typeof exportRPNs !== 'boolean' || typeof doLayout !== 'boolean') {
            throw new TypeError('MIDI options must be booleans');
        }
        return withScore(data, (pointer, size) => operation(pointer, size, expandRepeats, exportRPNs, doLayout), midiResult);
    }

    function positions(data, ofSegments, operation) {
        if (typeof ofSegments !== 'boolean') throw new TypeError('Position type must be a boolean');
        return withScore(data, (pointer, size) => operation(pointer, size, ofSegments), xmlResult);
    }

    return {
        setLogLevel(level) {
            if (!Number.isInteger(level) || level < 0 || level > 2) {
                throw new RangeError('Log level must be 0, 1, or 2');
            }
            if (aborted) throw new Error('score engine aborted; create a new inspector');
            engine._score_set_log_level(level);
        },
        addFont(data) {
            if (!(data instanceof Uint8Array)) throw new TypeError('Expected font data as a Uint8Array');
            if (!data.length) throw new Error('font is empty');
            return withScore(data, engine._score_add_font, () => undefined, true);
        },
        inspect(data, doLayout = true) {
            if (typeof doLayout !== 'boolean') throw new TypeError('Layout flag must be a boolean');
            return withScore(data, (pointer, size) => engine._score_inspect(pointer, size, doLayout), result);
        },
        packMscx(data) {
            return withScore(data, engine._score_pack_mscx, midiResult);
        },
        exportMscx(data) {
            return withScore(data, engine._score_export_mscx, midiResult);
        },
        inspectMusicXml(data, doLayout = true) {
            if (typeof doLayout !== 'boolean') throw new TypeError('Layout flag must be a boolean');
            return withScore(data, (pointer, size) => engine._score_inspect_musicxml(pointer, size, doLayout), result);
        },
        importGuitarPro(data, doLayout = true) {
            if (typeof doLayout !== 'boolean') throw new TypeError('Layout flag must be a boolean');
            return withScore(data, (pointer, size) => engine._score_import_guitarpro(pointer, size, doLayout), midiResult);
        },
        exportMetadata(data, doLayout = true) {
            if (typeof doLayout !== 'boolean') throw new TypeError('Layout flag must be a boolean');
            return withScore(data, (pointer, size) => engine._score_export_metadata(pointer, size, doLayout), xmlResult);
        },
        exportMusicXmlMetadata(data, doLayout = true) {
            if (typeof doLayout !== 'boolean') throw new TypeError('Layout flag must be a boolean');
            return withScore(data, (pointer, size) => engine._score_export_musicxml_metadata(pointer, size, doLayout), xmlResult);
        },
        exportPositions(data, ofSegments = false) {
            return positions(data, ofSegments, engine._score_export_positions);
        },
        exportMusicXmlPositions(data, ofSegments = false) {
            return positions(data, ofSegments, engine._score_export_musicxml_positions);
        },
        exportMusicXml(data) {
            return withScore(data, engine._score_export_musicxml, xmlResult);
        },
        reexportMusicXml(data) {
            return withScore(data, engine._score_reexport_musicxml, xmlResult);
        },
        extractMxl(data) {
            return withScore(data, engine._score_extract_mxl, xmlBytesResult);
        },
        exportMxl(data) {
            return withScore(data, engine._score_export_mxl, xmlBytesResult);
        },
        exportMusicXmlMxl(data) {
            return withScore(data, engine._score_export_musicxml_mxl, xmlBytesResult);
        },
        exportMusicXmlMscz(data) {
            return withScore(data, engine._score_export_musicxml_mscz, midiResult);
        },
        generateExcerpts(data) {
            return withScore(data, engine._score_generate_excerpts, midiResult);
        },
        generateMusicXmlExcerpts(data) {
            return withScore(data, engine._score_generate_musicxml_excerpts, midiResult);
        },
        exportExcerpt(data, excerptId) {
            if (!Number.isInteger(excerptId) || excerptId < 0 || excerptId > 0x7fffffff) {
                throw new RangeError('Excerpt index must be a non-negative integer');
            }
            return withScore(data, (pointer, size) => engine._score_export_excerpt(pointer, size, excerptId), midiResult);
        },
        renderSvg(data, page = 0) {
            return render(data, page, engine._score_render_svg);
        },
        renderMusicXmlSvg(data, page = 0) {
            return render(data, page, engine._score_render_musicxml_svg);
        },
        exportMidi(data, expandRepeats = true, exportRPNs = true, doLayout = true) {
            return midi(data, expandRepeats, exportRPNs, doLayout, engine._score_export_midi);
        },
        exportMusicXmlMidi(data, expandRepeats = true, exportRPNs = true, doLayout = true) {
            return midi(data, expandRepeats, exportRPNs, doLayout, engine._score_export_musicxml_midi);
        },
    };
}
