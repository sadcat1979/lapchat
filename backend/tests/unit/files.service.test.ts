import { writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppError } from '../../src/lib/errors.js';
import { sanitizeFileName } from '../../src/services/files.service.js';
import { createTestEnv, registerUser, type TestEnv } from '../helpers.js';

async function expectStatus(promise: Promise<unknown>, status: number): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).status).toBe(status);
    return error as AppError;
  }
  throw new Error(`Expected AppError with status ${status}`);
}

async function readStream(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

describe('FilesService (unit)', () => {
  let env: TestEnv;
  let alice: Awaited<ReturnType<typeof registerUser>>;
  let bob: Awaited<ReturnType<typeof registerUser>>;
  let carol: Awaited<ReturnType<typeof registerUser>>;
  let chatId: number;
  let tmpDir: string;

  beforeEach(async () => {
    env = await createTestEnv({ maxFileSize: 1024 * 1024 });
    alice = await registerUser(env, 'alice', 'Алиса');
    bob = await registerUser(env, 'bob', 'Боб');
    carol = await registerUser(env, 'carol', 'Каролина');
    chatId = env.ctx.services.chats.createDirect(alice.user.id, bob.user.id).id;
    tmpDir = path.join(env.ctx.config.filesDir, 'tmp');
  });

  afterEach(async () => {
    await env.close();
  });

  async function makeTempFile(name: string, content: Buffer): Promise<string> {
    const tempPath = path.join(tmpDir, name);
    await writeFile(tempPath, content);
    return tempPath;
  }

  it('saves an uploaded file and creates a file message', async () => {
    const content = Buffer.from('Отчёт за декабрь: всё хорошо');
    const tempPath = await makeTempFile('upload-1', content);

    const message = await env.ctx.services.files.saveUpload(
      chatId,
      alice.user.id,
      { originalName: 'отчёт.txt', mimeType: 'text/plain', size: content.length, tempPath },
      'Декабрьский отчёт',
    );

    expect(message.kind).toBe('file');
    expect(message.body).toBe('Декабрьский отчёт');
    expect(message.file).toMatchObject({ name: 'отчёт.txt', mimeType: 'text/plain', size: content.length });
    expect(message.file?.url).toBe(`/api/files/${message.file?.id}/download`);

    const row = env.ctx.db.get<{ stored_name: string }>('SELECT stored_name FROM files WHERE id = ?', message.file!.id);
    expect(row?.stored_name).toBeTruthy();
    expect(await env.ctx.storage.exists(row!.stored_name)).toBe(true);

    // Temp upload file was moved out of the temp directory.
    await expect(stat(tempPath)).rejects.toThrow();

    const audit = env.ctx.services.audit.list({ action: 'file.upload' });
    expect(audit.total).toBe(1);
  });

  it('lets a chat member download the file content', async () => {
    const content = Buffer.from([0, 1, 2, 3, 250, 251, 252]);
    const tempPath = await makeTempFile('upload-2', content);
    const message = await env.ctx.services.files.saveUpload(
      chatId,
      alice.user.id,
      { originalName: 'data.bin', mimeType: 'application/octet-stream', size: content.length, tempPath },
    );

    const { file, stream } = env.ctx.services.files.getFileForDownload(message.file!.id, bob.user.id);
    expect(file.original_name).toBe('data.bin');
    expect(await readStream(stream)).toEqual(content);

    const audit = env.ctx.services.audit.list({ action: 'file.download' });
    expect(audit.total).toBe(1);
  });

  it('forbids a user from another chat to download the file', async () => {
    const content = Buffer.from('Секретный документ');
    const tempPath = await makeTempFile('upload-3', content);
    const message = await env.ctx.services.files.saveUpload(
      chatId,
      alice.user.id,
      { originalName: 'secret.txt', mimeType: 'text/plain', size: content.length, tempPath },
    );

    await expectStatus(
      Promise.resolve().then(() => env.ctx.services.files.getFileForDownload(message.file!.id, carol.user.id)),
      403,
    );
    // No download was logged for the intruder.
    const audit = env.ctx.services.audit.list({ action: 'file.download' });
    expect(audit.total).toBe(0);
  });

  it('forbids uploading to a foreign chat and keeps no orphan blobs', async () => {
    const content = Buffer.from('Чужой файл');
    const tempPath = await makeTempFile('upload-4', content);

    await expectStatus(
      env.ctx.services.files.saveUpload(
        chatId,
        carol.user.id,
        { originalName: 'intruder.txt', mimeType: 'text/plain', size: content.length, tempPath },
      ),
      403,
    );

    const fileCount = env.ctx.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM files')?.count;
    expect(fileCount).toBe(0);
    const messageCount = env.ctx.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM messages')?.count;
    expect(messageCount).toBe(0);
  });

  it('rejects files above the configured size limit', async () => {
    const content = Buffer.alloc(1024 * 1024 + 10, 7);
    const tempPath = await makeTempFile('upload-5', content);

    const error = await expectStatus(
      env.ctx.services.files.saveUpload(
        chatId,
        alice.user.id,
        { originalName: 'big.bin', mimeType: 'application/octet-stream', size: content.length, tempPath },
      ),
      413,
    );
    expect(error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('returns 404 for a missing file', () => {
    let caught: unknown;
    try {
      env.ctx.services.files.getFileForDownload(12345, alice.user.id);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).status).toBe(404);
  });

  it('sanitizes dangerous file names', () => {
    expect(sanitizeFileName('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFileName('C:\\Windows\\system32\\cmd.exe')).toBe('cmd.exe');
    expect(sanitizeFileName('')).toBe('file');
    expect(sanitizeFileName('отчёт 2026.pdf')).toBe('отчёт 2026.pdf');
    expect(sanitizeFileName('a\u0000b.txt')).toBe('ab.txt');
  });
});
