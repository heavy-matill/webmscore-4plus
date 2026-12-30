export const imagePng = Uint8Array.from(atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAEklEQVR4nGP4z8DwHxkzkC4AADxAH+HggXe0AAAAAElFTkSuQmCC',
), char => char.charCodeAt(0));

export function appendZipEntry(bytes, name, data) {
    const source = new Uint8Array(bytes);
    const view = new DataView(source.buffer, source.byteOffset, source.byteLength);
    let eocd = source.length - 22;
    while (eocd >= 0 && view.getUint32(eocd, true) !== 0x06054b50) eocd--;
    if (eocd < 0) throw new Error('ZIP directory missing');
    const directoryOffset = view.getUint32(eocd + 16, true);
    const filename = new TextEncoder().encode(name);
    let crc = 0xffffffff;
    for (const byte of data) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (-(crc & 1) & 0xedb88320);
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    const local = new Uint8Array(30);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint32(14, crc, true);
    localView.setUint32(18, data.length, true);
    localView.setUint32(22, data.length, true);
    localView.setUint16(26, filename.length, true);
    const central = new Uint8Array(46);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint32(16, crc, true);
    centralView.setUint32(20, data.length, true);
    centralView.setUint32(24, data.length, true);
    centralView.setUint16(28, filename.length, true);
    centralView.setUint32(42, directoryOffset, true);
    const end = source.slice(eocd);
    const endView = new DataView(end.buffer);
    endView.setUint16(8, endView.getUint16(8, true) + 1, true);
    endView.setUint16(10, endView.getUint16(10, true) + 1, true);
    endView.setUint32(12, endView.getUint32(12, true) + central.length + filename.length, true);
    endView.setUint32(16, directoryOffset + local.length + filename.length + data.length, true);
    const parts = [source.subarray(0, directoryOffset), local, filename, data,
        source.subarray(directoryOffset, eocd), central, filename, end];
    const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
    let offset = 0;
    for (const part of parts) {
        result.set(part, offset);
        offset += part.length;
    }
    return result;
}

export function imageScore(inspector, mscx, path, data) {
    const source = new TextDecoder().decode(mscx);
    const xml = source.replace('<Measure>',
        `<VBox><height>10</height><Image><path>${path}</path><size w="10" h="10"/></Image></VBox><Measure>`);
    if (xml === source) throw new Error('Image fixture measure is missing');
    const score = inspector.packMscx(new TextEncoder().encode(xml));
    return data ? appendZipEntry(score, `Pictures/${path}`, data) : score;
}
