import zlib from 'node:zlib';
import { isForbiddenZipEntry } from './audit-open-next-secrets.mjs';

export function readDeliveryZip(buffer) {
    // The delivery writer emits a single-disk ZIP32 archive without comments.
    const end = buffer.length - 22;
    if (end < 0 || buffer.readUInt32LE(end) !== 0x06054b50 || buffer.readUInt16LE(end + 20) !== 0) {
        throw new Error('Diretório central do ZIP inválido.');
    }
    const total = buffer.readUInt16LE(end + 10);
    let cursor = buffer.readUInt32LE(end + 16);
    const entries = new Map();
    for (let index = 0; index < total; index++) {
        if (buffer.readUInt32LE(cursor) !== 0x02014b50) throw new Error('Entrada inválida no diretório central.');
        const method = buffer.readUInt16LE(cursor + 10);
        const crc = buffer.readUInt32LE(cursor + 16);
        const size = buffer.readUInt32LE(cursor + 20);
        const uncompressedSize = buffer.readUInt32LE(cursor + 24);
        const nameSize = buffer.readUInt16LE(cursor + 28);
        const offset = buffer.readUInt32LE(cursor + 42);
        const name = buffer.subarray(cursor + 46, cursor + 46 + nameSize).toString('utf8');
        if (!name || isForbiddenZipEntry(name) || entries.has(name)) throw new Error('Entrada inválida ou duplicada: ' + name);
        if (buffer.readUInt32LE(offset) !== 0x04034b50) throw new Error('Cabeçalho local inválido: ' + name);
        const start = offset + 30 + buffer.readUInt16LE(offset + 26) + buffer.readUInt16LE(offset + 28);
        const body = buffer.subarray(start, start + size);
        if (method !== 0 && method !== 8) throw new Error('Compressão desconhecida: ' + name);
        const content = method === 8 ? zlib.inflateRawSync(body) : body;
        if (content.length !== uncompressedSize || zlib.crc32(content) !== crc) throw new Error('CRC ou tamanho incorreto: ' + name);
        entries.set(name, content);
        cursor += 46 + nameSize + buffer.readUInt16LE(cursor + 30) + buffer.readUInt16LE(cursor + 32);
    }
    if (cursor !== end) throw new Error('Tamanho do diretório central inválido.');
    return entries;
}

export function buildZipBuffer(entries) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of sorted) {
        const posixRel = entry.name.replace(/\\/g, '/');
        if (isForbiddenZipEntry(posixRel)) {
            throw new Error(`Recusado incluir entrada proibida no ZIP: ${posixRel}`);
        }
        const rawBuf = entry.content;
        const nameBuf = Buffer.from(posixRel, 'utf8');
        const compressed = zlib.deflateRawSync(rawBuf);
        const useDeflate = compressed.length < rawBuf.length;
        const payload = useDeflate ? compressed : rawBuf;
        const method = useDeflate ? 8 : 0;
        const crc = zlib.crc32(rawBuf) >>> 0;

        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0);
        lh.writeUInt16LE(20, 4);
        lh.writeUInt16LE(0x0800, 6);
        lh.writeUInt16LE(method, 8);
        lh.writeUInt16LE(0, 10);
        lh.writeUInt16LE(0, 12);
        lh.writeUInt32LE(crc, 14);
        lh.writeUInt32LE(payload.length, 18);
        lh.writeUInt32LE(rawBuf.length, 22);
        lh.writeUInt16LE(nameBuf.length, 26);
        lh.writeUInt16LE(0, 28);
        localParts.push(lh, nameBuf, payload);

        const ch = Buffer.alloc(46);
        ch.writeUInt32LE(0x02014b50, 0);
        ch.writeUInt16LE(20, 4);
        ch.writeUInt16LE(20, 6);
        ch.writeUInt16LE(0x0800, 8);
        ch.writeUInt16LE(method, 10);
        ch.writeUInt16LE(0, 12);
        ch.writeUInt16LE(0, 14);
        ch.writeUInt32LE(crc, 16);
        ch.writeUInt32LE(payload.length, 20);
        ch.writeUInt32LE(rawBuf.length, 24);
        ch.writeUInt16LE(nameBuf.length, 28);
        ch.writeUInt16LE(0, 30);
        ch.writeUInt16LE(0, 32);
        ch.writeUInt16LE(0, 34);
        ch.writeUInt16LE(0, 36);
        ch.writeUInt32LE(0, 38);
        ch.writeUInt32LE(offset, 42);
        centralParts.push(ch, nameBuf);

        offset += lh.length + nameBuf.length + payload.length;
    }

    const centralBuf = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(sorted.length, 8);
    eocd.writeUInt16LE(sorted.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localParts, centralBuf, eocd]);
}
