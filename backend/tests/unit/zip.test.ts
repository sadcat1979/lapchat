import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { crc32, extractZip, listZip, readZipEntry, safeEntryName, ZipFormatError, ZipWriter } from '../../src/lib/zip.js';

describe('ZIP writer/reader', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    while (dirs.length) await rm(dirs.pop() as string, { recursive: true, force: true });
  });

  async function workDir(): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), 'corp-zip-'));
    dirs.push(dir);
    return dir;
  }

  it('computes standard CRC32 values', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
    expect(crc32(Buffer.from(''))).toBe(0);
  });

  it('writes and reads entries with UTF-8 names and binary payloads', async () => {
    const dir = await workDir();
    const zipPath = path.join(dir, 'archive.zip');
    const binary = Buffer.alloc(256 * 1024);
    for (let i = 0; i < binary.length; i += 1) binary[i] = i % 251;

    const writer = await ZipWriter.create(zipPath);
    await writer.addBuffer('manifest.json', Buffer.from('{"ok":true}', 'utf8'));
    await writer.addBuffer('files/blobs/отчёт.bin', binary);
    await writer.finalize();

    const entries = await listZip(zipPath);
    expect(entries.map((e) => e.name).sort()).toEqual(['files/blobs/отчёт.bin', 'manifest.json']);

    const manifest = await readZipEntry(zipPath, 'manifest.json');
    expect(manifest.toString('utf8')).toBe('{"ok":true}');

    const outDir = path.join(dir, 'out');
    const extracted = await extractZip(zipPath, outDir);
    expect(extracted).toHaveLength(2);
    expect(Buffer.compare(await readFile(path.join(outDir, 'files', 'blobs', 'отчёт.bin')), binary)).toBe(0);
  });

  it('rejects path traversal and absolute entry names', () => {
    expect(safeEntryName('../evil.txt')).toBeNull();
    expect(safeEntryName('files/../../evil.txt')).toBeNull();
    expect(safeEntryName('/etc/passwd')).toBeNull();
    expect(safeEntryName('C:\\Windows\\win.ini')).toBeNull();
    expect(safeEntryName('files/blobs/abc123')).toBe('files/blobs/abc123');
  });

  it('detects a corrupted entry (CRC mismatch)', async () => {
    const dir = await workDir();
    const zipPath = path.join(dir, 'archive.zip');
    const writer = await ZipWriter.create(zipPath);
    await writer.addBuffer('manifest.json', Buffer.from('{"ok":true}'.repeat(100), 'utf8'));
    await writer.finalize();

    const data = await readFile(zipPath);
    // Flip a byte inside the compressed payload (right after the local header + name).
    const nameLength = Buffer.byteLength('manifest.json');
    data[30 + nameLength + 5] ^= 0xff;
    await import('node:fs/promises').then((fs) => fs.writeFile(zipPath, data));

    await expect(readZipEntry(zipPath, 'manifest.json')).rejects.toBeInstanceOf(ZipFormatError);
  });

  it('reports a missing entry', async () => {
    const dir = await workDir();
    const zipPath = path.join(dir, 'archive.zip');
    const writer = await ZipWriter.create(zipPath);
    await writer.addBuffer('a.txt', Buffer.from('a'));
    await writer.finalize();
    await expect(readZipEntry(zipPath, 'manifest.json')).rejects.toThrow(/отсутствует/);
  });
});
