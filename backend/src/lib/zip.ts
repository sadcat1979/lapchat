import { createReadStream, createWriteStream, type WriteStream } from 'node:fs';
import { open, mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { createDeflateRaw, createInflateRaw } from 'node:zlib';
import { Readable, Transform, Writable, type WritableOptions } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/**
 * Minimal streaming ZIP (PKWARE) implementation on top of node:zlib.
 *
 * Supported on write: DEFLATE (method 8) for every entry, UTF-8 file names,
 * data descriptors (so entries can be streamed without buffering the whole file).
 * Supported on read: STORE (0) and DEFLATE (8), single-disk archives without ZIP64.
 *
 * Limits: an archive must fit into 4 GiB (classic ZIP, no ZIP64). Archives
 * produced by the messenger are checked against this limit explicitly.
 */

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_DATA_DESCRIPTOR = 0x08074b50;

const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;
const FLAG_DATA_DESCRIPTOR = 0x0008;
const FLAG_UTF8 = 0x0800;
const UINT32_MAX = 0xffffffff;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array, seed = 0): number {
  let c = (seed ^ 0xffffffff) >>> 0;
  for (let i = 0; i < data.length; i += 1) {
    c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

class Crc32Stream extends Transform {
  crc = 0;
  bytes = 0;

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null, data?: Buffer) => void): void {
    this.crc = crc32(chunk, this.crc);
    this.bytes += chunk.length;
    callback(null, chunk);
  }
}

/** Writes chunks into an outer stream without ending it (used to assemble the archive). */
class ChunkSink extends Writable {
  constructor(private readonly out: WriteStream, options?: WritableOptions) {
    super(options);
  }

  override _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    if (this.out.write(chunk)) {
      callback();
      return;
    }
    const onDrain = (): void => {
      this.out.off('error', onError);
      callback();
    };
    const onError = (error: Error): void => {
      this.out.off('drain', onDrain);
      callback(error);
    };
    this.out.once('drain', onDrain);
    this.out.once('error', onError);
  }
}

export class ZipLimitError extends Error {
  constructor(message = 'Архив превышает 4 ГБ — формат ZIP без ZIP64 не поддерживает такие размеры') {
    super(message);
    this.name = 'ZipLimitError';
  }
}

function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.max(1980, date.getFullYear());
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time: time & 0xffff, date: day & 0xffff };
}

interface CentralEntry {
  name: Buffer;
  method: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
  time: number;
  date: number;
}

async function writeChunk(stream: WriteStream, chunk: Buffer): Promise<void> {
  if (stream.write(chunk)) return;
  await new Promise<void>((resolve, reject) => {
    const onDrain = (): void => {
      stream.off('error', onError);
      resolve();
    };
    const onError = (error: Error): void => {
      stream.off('drain', onDrain);
      reject(error);
    };
    stream.once('drain', onDrain);
    stream.once('error', onError);
  });
}

/** Streaming ZIP writer. Entries are added one by one and streamed through DEFLATE. */
export class ZipWriter {
  private offset = 0;
  private readonly entries: CentralEntry[] = [];
  private closed = false;

  private constructor(private readonly out: WriteStream) {}

  static async create(filePath: string): Promise<ZipWriter> {
    const stream = createWriteStream(filePath, { flags: 'w' });
    await new Promise<void>((resolve, reject) => {
      stream.once('open', () => resolve());
      stream.once('error', reject);
    });
    return new ZipWriter(stream);
  }

  addBuffer(name: string, data: Buffer): Promise<void> {
    return this.addReadable(name, Readable.from([data]));
  }

  addFile(name: string, filePath: string): Promise<void> {
    return this.addReadable(name, createReadStream(filePath));
  }

  async addReadable(name: string, source: Readable): Promise<void> {
    if (this.closed) throw new Error('ZIP archive is already finalized');
    const nameBytes = Buffer.from(name.replace(/\\/g, '/'), 'utf8');
    const { time, date } = dosDateTime(new Date());
    const localOffset = this.offset;
    if (localOffset > UINT32_MAX) throw new ZipLimitError();

    const header = Buffer.alloc(30);
    header.writeUInt32LE(SIG_LOCAL, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(FLAG_DATA_DESCRIPTOR | FLAG_UTF8, 6);
    header.writeUInt16LE(METHOD_DEFLATE, 8);
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(date, 12);
    header.writeUInt32LE(0, 14); // crc32 — in data descriptor
    header.writeUInt32LE(0, 18); // compressed size — in data descriptor
    header.writeUInt32LE(0, 22); // uncompressed size — in data descriptor
    header.writeUInt16LE(nameBytes.length, 26);
    header.writeUInt16LE(0, 28);
    await writeChunk(this.out, header);
    await writeChunk(this.out, nameBytes);
    this.offset += header.length + nameBytes.length;

    const crcStream = new Crc32Stream();
    const deflate = createDeflateRaw({ level: 6 });
    let compressedSize = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        compressedSize += chunk.length;
        cb(null, chunk);
      },
    });

    source.on('error', (error) => crcStream.destroy(error));
    await pipeline(source, crcStream, deflate, counter, new ChunkSink(this.out));
    this.offset += compressedSize;

    const uncompressedSize = crcStream.bytes;
    if (this.offset + compressedSize > UINT32_MAX) throw new ZipLimitError();

    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(SIG_DATA_DESCRIPTOR, 0);
    descriptor.writeUInt32LE(crcStream.crc >>> 0, 4);
    descriptor.writeUInt32LE(compressedSize, 8);
    descriptor.writeUInt32LE(uncompressedSize, 12);
    await writeChunk(this.out, descriptor);
    this.offset += descriptor.length;

    this.entries.push({
      name: nameBytes,
      method: METHOD_DEFLATE,
      crc: crcStream.crc >>> 0,
      compressedSize,
      uncompressedSize,
      localOffset,
      time,
      date,
    });
  }

  async finalize(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.entries.length > 0xffff) throw new ZipLimitError('Слишком много файлов в архиве (максимум 65535)');

    const centralOffset = this.offset;
    for (const entry of this.entries) {
      const header = Buffer.alloc(46);
      header.writeUInt32LE(SIG_CENTRAL, 0);
      header.writeUInt16LE(20, 4); // version made by
      header.writeUInt16LE(20, 6); // version needed
      header.writeUInt16LE(FLAG_DATA_DESCRIPTOR | FLAG_UTF8, 8);
      header.writeUInt16LE(entry.method, 10);
      header.writeUInt16LE(entry.time, 12);
      header.writeUInt16LE(entry.date, 14);
      header.writeUInt32LE(entry.crc, 16);
      header.writeUInt32LE(entry.compressedSize, 20);
      header.writeUInt32LE(entry.uncompressedSize, 24);
      header.writeUInt16LE(entry.name.length, 28);
      header.writeUInt16LE(0, 30); // extra length
      header.writeUInt16LE(0, 32); // comment length
      header.writeUInt16LE(0, 34); // disk number start
      header.writeUInt16LE(0, 36); // internal attributes
      header.writeUInt32LE(0, 38); // external attributes
      header.writeUInt32LE(entry.localOffset, 42);
      await writeChunk(this.out, header);
      await writeChunk(this.out, entry.name);
      this.offset += header.length + entry.name.length;
    }
    const centralSize = this.offset - centralOffset;

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(SIG_EOCD, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(this.entries.length, 8);
    eocd.writeUInt16LE(this.entries.length, 10);
    eocd.writeUInt32LE(centralSize, 12);
    eocd.writeUInt32LE(centralOffset, 16);
    eocd.writeUInt16LE(0, 20);
    await writeChunk(this.out, eocd);

    await new Promise<void>((resolve, reject) => {
      this.out.end(() => resolve());
      this.out.once('error', reject);
    });
  }

  abort(): void {
    this.out.destroy();
  }
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export interface ZipEntryInfo {
  name: string;
  method: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  flags: number;
}

export class ZipFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipFormatError';
  }
}

async function readRange(filePath: string, start: number, length: number): Promise<Buffer> {
  const handle = await open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, start);
    return bytesRead === length ? buffer : buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** Reads the central directory and returns metadata for every entry. */
export async function listZip(filePath: string): Promise<ZipEntryInfo[]> {
  const info = await stat(filePath);
  const size = info.size;
  if (size < 22) throw new ZipFormatError('Файл слишком мал для ZIP-архива');
  const tailLength = Math.min(size, 22 + 0xffff);
  const tail = await readRange(filePath, size - tailLength, tailLength);
  let eocdPos = -1;
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) === SIG_EOCD) {
      const commentLength = tail.readUInt16LE(i + 20);
      if (i + 22 + commentLength === tail.length) {
        eocdPos = i;
        break;
      }
    }
  }
  if (eocdPos < 0) throw new ZipFormatError('Не найден конец центрального каталога ZIP');

  const totalEntries = tail.readUInt16LE(eocdPos + 10);
  const centralSize = tail.readUInt32LE(eocdPos + 12);
  const centralOffset = tail.readUInt32LE(eocdPos + 16);
  if (centralOffset === UINT32_MAX || centralSize === UINT32_MAX) throw new ZipFormatError('ZIP64 не поддерживается');
  if (centralOffset + centralSize > size) throw new ZipFormatError('Повреждён центральный каталог ZIP');

  const central = await readRange(filePath, centralOffset, centralSize);
  const entries: ZipEntryInfo[] = [];
  let pos = 0;
  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + 46 > central.length || central.readUInt32LE(pos) !== SIG_CENTRAL) {
      throw new ZipFormatError('Повреждён центральный каталог ZIP');
    }
    const flags = central.readUInt16LE(pos + 8);
    const method = central.readUInt16LE(pos + 10);
    const crc = central.readUInt32LE(pos + 16);
    const compressedSize = central.readUInt32LE(pos + 20);
    const uncompressedSize = central.readUInt32LE(pos + 24);
    const nameLength = central.readUInt16LE(pos + 28);
    const extraLength = central.readUInt16LE(pos + 30);
    const commentLength = central.readUInt16LE(pos + 32);
    const localHeaderOffset = central.readUInt32LE(pos + 42);
    const nameStart = pos + 46;
    if (nameStart + nameLength > central.length) throw new ZipFormatError('Повреждено имя файла в ZIP');
    const name = central.subarray(nameStart, nameStart + nameLength).toString(flags & FLAG_UTF8 ? 'utf8' : 'latin1');
    entries.push({ name, method, crc32: crc, compressedSize, uncompressedSize, localHeaderOffset, flags });
    pos = nameStart + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function dataOffsetOf(filePath: string, entry: ZipEntryInfo): Promise<number> {
  const header = await readRange(filePath, entry.localHeaderOffset, 30);
  if (header.length < 30 || header.readUInt32LE(0) !== SIG_LOCAL) {
    throw new ZipFormatError(`Повреждён локальный заголовок файла ${entry.name}`);
  }
  const nameLength = header.readUInt16LE(26);
  const extraLength = header.readUInt16LE(28);
  return entry.localHeaderOffset + 30 + nameLength + extraLength;
}

/** Normalizes an archive entry name and rejects path traversal attempts. */
export function safeEntryName(name: string): string | null {
  const normalized = name.replace(/\\/g, '/');
  if (!normalized || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return null;
  const parts = normalized.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return null;
  return normalized;
}

async function readEntryBuffer(filePath: string, entry: ZipEntryInfo, limit: number): Promise<Buffer> {
  if (entry.uncompressedSize > limit) throw new ZipFormatError(`Файл ${entry.name} слишком велик для чтения в память`);
  const start = await dataOffsetOf(filePath, entry);
  const chunks: Buffer[] = [];
  const crc = new Crc32Stream();
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      chunks.push(chunk);
      cb();
    },
  });
  const source = createReadStream(filePath, { start, end: start + entry.compressedSize - 1 });
  if (entry.method === METHOD_STORE) {
    await pipeline(source, crc, counter);
  } else if (entry.method === METHOD_DEFLATE) {
    await pipeline(source, createInflateRaw(), crc, counter);
  } else {
    throw new ZipFormatError(`Неподдерживаемый метод сжатия ${entry.method} для ${entry.name}`);
  }
  const data = Buffer.concat(chunks);
  if (data.length !== entry.uncompressedSize) throw new ZipFormatError(`Размер файла ${entry.name} не совпадает с заголовком`);
  if ((crc.crc >>> 0) !== entry.crc32) throw new ZipFormatError(`Контрольная сумма файла ${entry.name} не совпадает`);
  return data;
}

/** Extracts selected entries into destDir, preserving relative paths safely. */
export async function extractZip(
  filePath: string,
  destDir: string,
  options: { filter?: (name: string) => boolean; onEntry?: (name: string, size: number) => void } = {},
): Promise<{ name: string; size: number }[]> {
  const entries = await listZip(filePath);
  const extracted: { name: string; size: number }[] = [];
  const root = path.resolve(destDir);
  for (const entry of entries) {
    const safeName = safeEntryName(entry.name);
    if (!safeName) throw new ZipFormatError(`Недопустимый путь в архиве: ${entry.name}`);
    if (options.filter && !options.filter(safeName)) continue;
    const target = path.resolve(root, safeName);
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new ZipFormatError(`Путь выходит за пределы каталога распаковки: ${entry.name}`);
    }
    await mkdir(path.dirname(target), { recursive: true });
    const start = await dataOffsetOf(filePath, entry);
    const source = createReadStream(filePath, { start, end: start + entry.compressedSize - 1 });
    const crc = new Crc32Stream();
    const sink = createWriteStream(target);
    if (entry.method === METHOD_STORE) {
      await pipeline(source, crc, sink);
    } else if (entry.method === METHOD_DEFLATE) {
      await pipeline(source, createInflateRaw(), crc, sink);
    } else {
      throw new ZipFormatError(`Неподдерживаемый метод сжатия ${entry.method} для ${entry.name}`);
    }
    if (crc.bytes !== entry.uncompressedSize) {
      throw new ZipFormatError(`Размер файла ${entry.name} не совпадает с заголовком`);
    }
    if ((crc.crc >>> 0) !== entry.crc32) {
      throw new ZipFormatError(`Контрольная сумма файла ${entry.name} не совпадает`);
    }
    options.onEntry?.(safeName, crc.bytes);
    extracted.push({ name: safeName, size: crc.bytes });
  }
  return extracted;
}

/** Reads a single entry as a Buffer (used for manifest.json). */
export async function readZipEntry(filePath: string, name: string, limit = 8 * 1024 * 1024): Promise<Buffer> {
  const entries = await listZip(filePath);
  const entry = entries.find((e) => e.name === name);
  if (!entry) throw new ZipFormatError(`В архиве отсутствует ${name}`);
  return readEntryBuffer(filePath, entry, limit);
}

export async function removeQuietly(target: string): Promise<void> {
  await rm(target, { recursive: true, force: true }).catch(() => undefined);
}
