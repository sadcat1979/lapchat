import { createReadStream, type ReadStream } from 'node:fs';
import { mkdir, rename, rm, stat, copyFile, unlink } from 'node:fs/promises';
import path from 'node:path';

/**
 * Abstraction over a file blob store. The MVP ships with a local-disk
 * implementation; an S3/MinIO implementation can be plugged in later
 * without touching the business logic.
 */
export interface FileStorage {
  saveFromTemp(tempPath: string, storedName: string): Promise<{ size: number }>;
  saveBuffer(buffer: Buffer, storedName: string): Promise<{ size: number }>;
  createReadStream(storedName: string): ReadStream;
  delete(storedName: string): Promise<void>;
  exists(storedName: string): Promise<boolean>;
}

export class LocalFileStorage implements FileStorage {
  private readonly blobsDir: string;

  constructor(rootDir: string) {
    this.blobsDir = path.join(rootDir, 'blobs');
  }

  async init(): Promise<void> {
    await mkdir(this.blobsDir, { recursive: true });
    await mkdir(path.join(this.blobsDir, 'tmp'), { recursive: true });
  }

  get tmpDir(): string {
    return path.join(this.blobsDir, 'tmp');
  }

  async saveFromTemp(tempPath: string, storedName: string): Promise<{ size: number }> {
    const target = this.resolve(storedName);
    const info = await stat(tempPath);
    try {
      await rename(tempPath, target);
    } catch {
      // Cross-device rename can fail (e.g. tmp on another drive) — copy then remove.
      await copyFile(tempPath, target);
      await unlink(tempPath).catch(() => undefined);
    }
    return { size: info.size };
  }

  async saveBuffer(buffer: Buffer, storedName: string): Promise<{ size: number }> {
    const target = this.resolve(storedName);
    const { writeFile } = await import('node:fs/promises');
    await writeFile(target, buffer);
    return { size: buffer.length };
  }

  createReadStream(storedName: string): ReadStream {
    return createReadStream(this.resolve(storedName));
  }

  async delete(storedName: string): Promise<void> {
    await rm(this.resolve(storedName), { force: true });
  }

  async exists(storedName: string): Promise<boolean> {
    try {
      await stat(this.resolve(storedName));
      return true;
    } catch {
      return false;
    }
  }

  private resolve(storedName: string): string {
    const safeName = path.basename(storedName);
    if (!safeName || safeName !== storedName) {
      throw new Error('Invalid stored file name');
    }
    return path.join(this.blobsDir, safeName);
  }
}
