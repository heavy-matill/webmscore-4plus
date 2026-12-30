import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

let rasterizerPromise;

function rasterizer() {
    if (!rasterizerPromise) {
        rasterizerPromise = (async () => {
            const module = await import('@resvg/resvg-wasm');
            const require = createRequire(import.meta.url);
            await module.initWasm(await readFile(require.resolve('@resvg/resvg-wasm/index_bg.wasm')));
            return module.Resvg;
        })();
    }
    return rasterizerPromise;
}

export async function renderNodePng(svg, transparent) {
    const fonts = new Map();
    for (const [, alias, encoded] of svg.matchAll(/@font-face\{font-family:([^;]+);src:url\(data:font\/otf;base64,([^)]*)\);\}/g)) {
        const match = /^webmscore_478_font_([0-9a-f]+)_([bn])([in])$/.exec(alias);
        if (!match) throw new Error('Unsupported embedded SVG font');
        const family = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(match[1], 'hex'));
        const escaped = family.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
            .replace(/</g, '&lt;').replace(/>/g, '&gt;');
        fonts.set(alias, { bytes: Buffer.from(encoded, 'base64'), family: escaped,
            quotedFamily: `&quot;${family.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
                .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}&quot;`,
            weight: match[2] === 'b' ? 'bold' : 'normal', style: match[3] === 'i' ? 'italic' : 'normal' });
    }
    let textCount = 0;
    const input = svg.replace(/font-family="([^"]+)" font-size="([^"]+)" font-weight="normal" font-style="normal"/g,
        (_, alias, size) => {
            const faces = alias.split(',').map(name => fonts.get(name));
            if (faces.some(font => !font)) throw new Error('SVG references an unknown font');
            const font = faces[0];
            textCount++;
            const family = faces.length === 1 ? font.family : faces.map(face => face.quotedFamily).join(',');
            return `font-family="${family}" font-size="${size}" font-weight="${font.weight}" font-style="${font.style}"`;
        });
    if (textCount !== (svg.match(/<text(?:\s|>)/g) || []).length) {
        throw new Error('SVG contains unsupported text elements');
    }
    const Resvg = await rasterizer();
    const renderer = new Resvg(input, {
        dpi: 96,
        font: { fontBuffers: [...fonts.values()].map(font => font.bytes) },
        ...(transparent ? {} : { background: 'white' }),
    });
    try {
        const image = renderer.render();
        try {
            return image.asPng();
        } finally {
            image.free();
        }
    } finally {
        renderer.free();
    }
}
