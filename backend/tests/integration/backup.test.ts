import request from 'supertest';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestEnv, type TestEnv } from '../helpers.js';
import { ZipWriter } from '../../src/lib/zip.js';
import { BACKUP_FORMAT, BACKUP_FORMAT_VERSION } from '../../src/services/backup.service.js';

interface TestUser {
  id: number;
  login: string;
  token: string;
}

function binaryParser(res: any, callback: (err: Error | null, body: Buffer) => void): void {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
}

async function fileEnv(prefix: string): Promise<{ env: TestEnv; dbDir: string }> {
  const dbDir = await mkdtemp(path.join(tmpdir(), prefix));
  const env = await createTestEnv({ dbPath: path.join(dbDir, 'messenger.db') });
  return { env, dbDir };
}

async function registerViaApi(env: TestEnv, login: string, displayName: string): Promise<TestUser> {
  const res = await request(env.app).post('/api/auth/register').send({ login, password: 'password123', displayName });
  expect(res.status).toBe(201);
  return { id: res.body.user.id, login, token: res.body.accessToken };
}

async function loginAdmin(env: TestEnv): Promise<string> {
  const res = await request(env.app).post('/api/auth/login').send({ login: 'admin', password: 'admin12345' });
  expect(res.status).toBe(200);
  return res.body.accessToken;
}

async function snapshotOf(env: TestEnv, target: string): Promise<void> {
  env.ctx.db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
}

describe('Backup export / import (integration)', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  async function makeServer(prefix: string): Promise<{ env: TestEnv; dbDir: string }> {
    const created = await fileEnv(prefix);
    cleanups.push(async () => {
      await created.env.close();
      await rm(created.dbDir, { recursive: true, force: true });
    });
    return created;
  }

  it('moves users, chats, messages and files from one server to another', async () => {
    const source = await makeServer('corp-backup-src-');
    const target = await makeServer('corp-backup-dst-');
    const adminSource = await loginAdmin(source.env);
    const adminTarget = await loginAdmin(target.env);

    // --- Populate the source server through the public API ---------------------
    const alice = await registerViaApi(source.env, 'alice', 'Алиса');
    const bob = await registerViaApi(source.env, 'bob', 'Боб');

    const chatRes = await request(source.env.app)
      .post('/api/chats/direct')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ userId: bob.id });
    expect(chatRes.status).toBe(200);
    const chatId = chatRes.body.chat.id;

    const sent = await request(source.env.app)
      .post(`/api/chats/${chatId}/messages`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ body: 'Сообщение, которое должно переехать на другой сервер' });
    expect(sent.status).toBe(201);

    const fileContent = Buffer.from('Отчёт о переносе данных\nстрока 2\n', 'utf8');
    const upload = await request(source.env.app)
      .post(`/api/chats/${chatId}/files`)
      .set('Authorization', `Bearer ${alice.token}`)
      .attach('file', fileContent, { filename: 'отчёт.txt', contentType: 'text/plain' });
    expect(upload.status).toBe(201);
    const fileId = upload.body.message.file.id;

    const group = await request(source.env.app)
      .post('/api/chats/group')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ title: 'Проект X', memberIds: [bob.id] });
    expect(group.status).toBe(201);

    const broadcast = await request(source.env.app)
      .post('/api/broadcasts')
      .set('Authorization', `Bearer ${adminSource}`)
      .send({ title: 'Важное объявление', body: 'Перенос данных', userIds: [alice.id, bob.id] });
    expect(broadcast.status).toBe(201);

    const topic = await request(source.env.app)
      .post('/api/forum/topics')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ title: 'Тема форума', body: 'Первый пост' });
    expect(topic.status).toBe(201);

    // A user that exists only on the target server must disappear after the import.
    const localOnly = await registerViaApi(target.env, 'local_only', 'Локальный пользователь');
    expect(localOnly.login).toBe('local_only');

    // --- Export from the source server ----------------------------------------
    const exported = await request(source.env.app)
      .get('/api/admin/backup/export')
      .set('Authorization', `Bearer ${adminSource}`)
      .buffer(true)
      .parse(binaryParser);
    expect(exported.status).toBe(200);
    expect(exported.headers['content-type']).toContain('application/zip');
    expect(exported.headers['content-disposition']).toContain('lapchat-backup-');
    const archive = exported.body as Buffer;
    expect(archive.length).toBeGreaterThan(1000);
    expect(archive.subarray(0, 2).toString('latin1')).toBe('PK');

    // --- Import into the target server ----------------------------------------
    const imported = await request(target.env.app)
      .post('/api/admin/backup/import')
      .set('Authorization', `Bearer ${adminTarget}`)
      .attach('file', archive, { filename: 'backup.zip', contentType: 'application/zip' });
    expect(imported.status).toBe(200);
    expect(imported.body.requiresRelogin).toBe(true);
    expect(imported.body.stats.users).toBe(3); // admin + alice + bob, no local_only
    expect(imported.body.stats.chats).toBe(2);
    expect(imported.body.stats.messages).toBe(2); // text + file message
    expect(imported.body.stats.files).toBe(1);
    expect(imported.body.stats.broadcasts).toBe(1);
    expect(imported.body.stats.forumTopics).toBe(1);
    expect(imported.body.missingFiles).toEqual([]);

    // --- Verify the data on the target server ---------------------------------
    const aliceLogin = await request(target.env.app).post('/api/auth/login').send({ login: 'alice', password: 'password123' });
    expect(aliceLogin.status).toBe(200);
    const aliceToken = aliceLogin.body.accessToken;

    const chats = await request(target.env.app).get('/api/chats').set('Authorization', `Bearer ${aliceToken}`);
    expect(chats.status).toBe(200);
    expect(chats.body.chats).toHaveLength(2);

    const directChat = chats.body.chats.find((c: any) => c.type === 'direct');
    expect(directChat.lastMessage.kind).toBe('file');
    expect(directChat.lastMessage.file.name).toBe('отчёт.txt');

    const history = await request(target.env.app)
      .get(`/api/chats/${directChat.id}/messages`)
      .set('Authorization', `Bearer ${aliceToken}`);
    expect(history.status).toBe(200);
    expect(history.body.messages).toHaveLength(2);
    expect(history.body.messages[0].body).toBe('Сообщение, которое должно переехать на другой сервер');
    expect(history.body.messages[1].file.name).toBe('отчёт.txt');

    const downloaded = await request(target.env.app)
      .get(`/api/files/${fileId}/download`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .buffer(true)
      .parse(binaryParser);
    expect(downloaded.status).toBe(200);
    expect(Buffer.compare(downloaded.body as Buffer, fileContent)).toBe(0);

    const adminAfter = await loginAdmin(target.env);
    const users = await request(target.env.app).get('/api/admin/users').set('Authorization', `Bearer ${adminAfter}`);
    expect(users.body.users.map((u: any) => u.login).sort()).toEqual(['admin', 'alice', 'bob']);

    // The import itself is recorded in the audit log of the new database.
    const audit = await request(target.env.app).get('/api/admin/audit?action=backup.').set('Authorization', `Bearer ${adminAfter}`);
    expect(audit.status).toBe(200);
    expect(audit.body.entries.some((e: any) => e.action === 'backup.import')).toBe(true);

    // The exported archive is removed from the server temp directory after download.
    const tmpEntries = await import('node:fs/promises').then((fs) => fs.readdir(path.join(source.env.ctx.config.filesDir, 'tmp')));
    expect(tmpEntries.filter((name) => name.startsWith('backup-'))).toEqual([]);
  });

  it('only administrators can export or import; anonymous requests are rejected', async () => {
    const { env } = await makeServer('corp-backup-rbac-');
    const user = await registerViaApi(env, 'regular', 'Обычный пользователь');

    const anonymousExport = await request(env.app).get('/api/admin/backup/export');
    expect(anonymousExport.status).toBe(401);

    const userExport = await request(env.app).get('/api/admin/backup/export').set('Authorization', `Bearer ${user.token}`);
    expect(userExport.status).toBe(403);

    const userImport = await request(env.app)
      .post('/api/admin/backup/import')
      .set('Authorization', `Bearer ${user.token}`)
      .attach('file', Buffer.from('not a zip'), { filename: 'backup.zip', contentType: 'application/zip' });
    expect(userImport.status).toBe(403);
  });

  it('rejects a corrupted archive and keeps the current data intact', async () => {
    const { env } = await makeServer('corp-backup-bad-');
    const admin = await loginAdmin(env);
    await registerViaApi(env, 'keepme', 'Остаться');

    const res = await request(env.app)
      .post('/api/admin/backup/import')
      .set('Authorization', `Bearer ${admin}`)
      .attach('file', Buffer.from('this is definitely not a zip archive'), { filename: 'broken.zip', contentType: 'application/zip' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBeTruthy();

    const users = await request(env.app).get('/api/admin/users').set('Authorization', `Bearer ${admin}`);
    expect(users.body.users.map((u: any) => u.login).sort()).toEqual(['admin', 'keepme']);
  });

  it('rejects an archive created by a newer schema version', async () => {
    const source = await makeServer('corp-backup-new-');
    const target = await makeServer('corp-backup-newdst-');
    const adminTarget = await loginAdmin(target.env);
    const workDir = await mkdtemp(path.join(tmpdir(), 'corp-backup-zip-'));
    cleanups.push(() => rm(workDir, { recursive: true, force: true }));

    const snapshot = path.join(workDir, 'snapshot.db');
    await snapshotOf(source.env, snapshot);
    const zipPath = path.join(workDir, 'future.zip');
    const writer = await ZipWriter.create(zipPath);
    await writer.addBuffer(
      'manifest.json',
      Buffer.from(
        JSON.stringify({
          format: BACKUP_FORMAT,
          formatVersion: BACKUP_FORMAT_VERSION,
          schemaVersion: 999,
          createdAt: new Date().toISOString(),
          app: 'lapchat',
          stats: {},
        }),
      ),
    );
    await writer.addFile('database/messenger.db', snapshot);
    await writer.finalize();

    const res = await request(target.env.app)
      .post('/api/admin/backup/import')
      .set('Authorization', `Bearer ${adminTarget}`)
      .attach('file', await readFile(zipPath), { filename: 'future.zip', contentType: 'application/zip' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('более новой версией');
  });

  it('rejects an archive with path traversal entries', async () => {
    const source = await makeServer('corp-backup-trav-');
    const target = await makeServer('corp-backup-travdst-');
    const adminTarget = await loginAdmin(target.env);
    const workDir = await mkdtemp(path.join(tmpdir(), 'corp-backup-zip-'));
    cleanups.push(() => rm(workDir, { recursive: true, force: true }));

    const snapshot = path.join(workDir, 'snapshot.db');
    await snapshotOf(source.env, snapshot);
    const zipPath = path.join(workDir, 'evil.zip');
    const writer = await ZipWriter.create(zipPath);
    await writer.addBuffer(
      'manifest.json',
      Buffer.from(
        JSON.stringify({
          format: BACKUP_FORMAT,
          formatVersion: BACKUP_FORMAT_VERSION,
          schemaVersion: 1,
          createdAt: new Date().toISOString(),
          app: 'lapchat',
          stats: {},
        }),
      ),
    );
    await writer.addFile('database/messenger.db', snapshot);
    await writer.addBuffer('../evil.txt', Buffer.from('escaped'));
    await writer.finalize();

    const res = await request(target.env.app)
      .post('/api/admin/backup/import')
      .set('Authorization', `Bearer ${adminTarget}`)
      .attach('file', await readFile(zipPath), { filename: 'evil.zip', contentType: 'application/zip' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('недопустимый путь');

    const escapedPath = path.join(path.dirname(target.env.ctx.config.filesDir), 'evil.txt');
    await expect(stat(escapedPath)).rejects.toThrow();
  });
});
