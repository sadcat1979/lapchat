import { randomBytes } from 'node:crypto';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Config } from '../config.js';
import { Db } from '../db/connection.js';
import { CURRENT_SCHEMA_VERSION, runMigrations } from '../db/migrations.js';
import { badRequest, payloadTooLarge, AppError } from '../lib/errors.js';
import { extractZip, listZip, readZipEntry, removeQuietly, safeEntryName, ZipFormatError, ZipLimitError, ZipWriter } from '../lib/zip.js';
import type { AuditService } from './audit.service.js';

export const BACKUP_FORMAT = 'lapchat-backup';
export const BACKUP_FORMAT_VERSION = 1;
/** Format identifiers accepted on import (archives created before the project was renamed to LapChat). */
const LEGACY_BACKUP_FORMATS = new Set(['corp-messenger-backup']);

const MANIFEST_ENTRY = 'manifest.json';
const DATABASE_ENTRY = 'database/messenger.db';
const BLOBS_PREFIX = 'files/blobs/';

export interface BackupStats {
  users: number;
  departments: number;
  chats: number;
  messages: number;
  files: number;
  fileBytes: number;
  broadcasts: number;
  forumTopics: number;
  forumPosts: number;
  kanbanCards: number;
  rooms: number;
}

export interface BackupManifest {
  format: string;
  formatVersion: number;
  schemaVersion: number;
  createdAt: string;
  app: string;
  stats: BackupStats;
}

export interface BackupExportResult {
  filePath: string;
  fileName: string;
  size: number;
  manifest: BackupManifest;
}

export interface BackupImportResult {
  stats: BackupStats;
  schemaVersion: number;
  createdAt: string;
  filesRestored: number;
  missingFiles: string[];
  requiresRelogin: boolean;
}

export interface BackupActor {
  id: number;
  login: string;
}

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function timestampForFile(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function isBlobEntry(name: string): boolean {
  if (!name.startsWith(BLOBS_PREFIX)) return false;
  const rest = name.slice(BLOBS_PREFIX.length);
  return rest.length > 0 && !rest.startsWith('tmp/') && !rest.includes('/');
}

/**
 * Backup / export / import of the whole installation: SQLite database plus
 * file blobs in a single ZIP archive. Used to move data between servers and
 * to keep regular backups.
 */
export class BackupService {
  constructor(
    private readonly db: Db,
    private readonly config: Config,
    private readonly audit: AuditService,
  ) {}

  private get tmpDir(): string {
    return path.join(this.config.filesDir, 'tmp');
  }

  collectStats(): BackupStats {
    const count = (table: string): number => this.db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`)?.count ?? 0;
    const fileBytes = this.db.get<{ total: number | null }>('SELECT SUM(size) AS total FROM files')?.total ?? 0;
    return {
      users: count('users'),
      departments: count('departments'),
      chats: count('chats'),
      messages: count('messages'),
      files: count('files'),
      fileBytes,
      broadcasts: count('broadcasts'),
      forumTopics: count('forum_topics'),
      forumPosts: count('forum_posts'),
      kanbanCards: count('kanban_cards'),
      rooms: count('rooms'),
    };
  }

  /** Creates a consistent ZIP archive (database snapshot + blobs) in the temp directory. */
  async exportToFile(actor: BackupActor, ip?: string | null): Promise<BackupExportResult> {
    const now = new Date();
    const tmpDir = this.tmpDir;
    await mkdir(tmpDir, { recursive: true });
    const token = randomBytes(6).toString('hex');
    const snapshotPath = path.join(tmpDir, `snapshot-${token}.db`);
    const archivePath = path.join(tmpDir, `backup-${token}.zip`);
    const fileName = `lapchat-backup-${timestampForFile(now)}.zip`;

    let writer: ZipWriter | null = null;
    try {
      // VACUUM INTO produces a transactionally consistent copy of the database,
      // including changes that are still in the WAL file.
      this.db.exec(`VACUUM INTO ${sqlString(snapshotPath)}`);

      const stats = this.collectStats();
      const manifest: BackupManifest = {
        format: BACKUP_FORMAT,
        formatVersion: BACKUP_FORMAT_VERSION,
        schemaVersion: CURRENT_SCHEMA_VERSION,
        createdAt: now.toISOString(),
        app: 'lapchat',
        stats,
      };

      writer = await ZipWriter.create(archivePath);
      await writer.addBuffer(MANIFEST_ENTRY, Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'));
      await writer.addFile(DATABASE_ENTRY, snapshotPath);

      const files = this.db.all<{ stored_name: string; original_name: string }>('SELECT stored_name, original_name FROM files ORDER BY id');
      let archivedFiles = 0;
      for (const file of files) {
        const safeName = path.basename(file.stored_name);
        if (!safeName || safeName !== file.stored_name) {
          throw new AppError(500, 'BACKUP_FAILED', `Некорректное имя файла в хранилище: ${file.stored_name}`);
        }
        const blobPath = path.join(this.config.filesDir, 'blobs', safeName);
        try {
          await stat(blobPath);
        } catch {
          // The blob is missing on disk: the database record is kept, but there is nothing to archive.
          continue;
        }
        await writer.addFile(`${BLOBS_PREFIX}${safeName}`, blobPath);
        archivedFiles += 1;
      }

      await writer.finalize();
      writer = null;

      const info = await stat(archivePath);
      this.audit.log(
        actor.id,
        'backup.export',
        { fileName, size: info.size, schemaVersion: manifest.schemaVersion, stats, archivedFiles },
        ip,
      );
      return { filePath: archivePath, fileName, size: info.size, manifest };
    } catch (error) {
      if (writer) writer.abort();
      await removeQuietly(archivePath);
      if (error instanceof ZipLimitError) {
        throw payloadTooLarge(error.message);
      }
      throw error;
    } finally {
      await removeQuietly(snapshotPath);
    }
  }

  /**
   * Validates and applies a backup archive: replaces the current database and blobs.
   * The previous database is kept aside until the new one is opened successfully,
   * so a failed import rolls back to the original data.
   */
  async importFromFile(zipPath: string, actor: BackupActor, ip?: string | null): Promise<BackupImportResult> {
    if (this.config.dbPath === ':memory:') {
      throw badRequest('Импорт резервной копии недоступен при использовании базы данных в памяти');
    }
    const archiveInfo = await stat(zipPath);
    if (archiveInfo.size > this.config.maxBackupSize) {
      throw payloadTooLarge(`Архив превышает допустимый размер ${Math.round(this.config.maxBackupSize / (1024 * 1024))} МБ`);
    }

    let entries: Awaited<ReturnType<typeof listZip>>;
    try {
      entries = await listZip(zipPath);
    } catch (error) {
      throw this.zipError(error);
    }
    if (!entries.some((e) => e.name === MANIFEST_ENTRY) || !entries.some((e) => e.name === DATABASE_ENTRY)) {
      throw badRequest('Файл не является резервной копией ЛапЧата: в архиве нет manifest.json или базы данных');
    }
    for (const entry of entries) {
      if (!safeEntryName(entry.name)) {
        throw badRequest(`Архив содержит недопустимый путь: ${entry.name}`);
      }
    }

    let manifest: BackupManifest;
    try {
      manifest = JSON.parse((await readZipEntry(zipPath, MANIFEST_ENTRY)).toString('utf8')) as BackupManifest;
    } catch (error) {
      throw this.zipError(error, 'Не удалось прочитать manifest.json архива');
    }
    if (!manifest || (manifest.format !== BACKUP_FORMAT && !LEGACY_BACKUP_FORMATS.has(manifest.format))) {
      throw badRequest('Файл не является резервной копией ЛапЧата (неизвестный формат)');
    }
    if (manifest.formatVersion !== BACKUP_FORMAT_VERSION) {
      throw badRequest(`Неподдерживаемая версия формата архива: ${manifest.formatVersion}`);
    }
    if (typeof manifest.schemaVersion !== 'number' || manifest.schemaVersion < 1) {
      throw badRequest('В manifest.json отсутствует корректная версия схемы базы данных');
    }
    if (manifest.schemaVersion > CURRENT_SCHEMA_VERSION) {
      throw badRequest(
        `Архив создан более новой версией приложения (схема БД ${manifest.schemaVersion}, поддерживается ${CURRENT_SCHEMA_VERSION}). Обновите сервер перед импортом.`,
      );
    }

    const workDir = path.join(this.tmpDir, `import-${randomBytes(6).toString('hex')}`);
    const blobsWorkDir = path.join(workDir, 'files', 'blobs');
    const dbWorkPath = path.join(workDir, 'messenger.db');
    try {
      await mkdir(workDir, { recursive: true });
      try {
        await extractZip(zipPath, workDir, {
          filter: (name) => name === DATABASE_ENTRY || isBlobEntry(name),
        });
      } catch (error) {
        throw this.zipError(error, 'Не удалось распаковать архив');
      }
      await rename(path.join(workDir, DATABASE_ENTRY), dbWorkPath).catch(() => {
        throw badRequest('В архиве отсутствует база данных database/messenger.db');
      });
      await mkdir(blobsWorkDir, { recursive: true });

      // Validate the extracted database before touching the live installation.
      const validation = await this.validateDatabase(dbWorkPath, manifest.schemaVersion);
      const invalidNames: string[] = [];
      const missingBlobs: string[] = [];
      for (const name of validation.fileNames) {
        if (!isSafeStoredName(name)) {
          invalidNames.push(name);
          continue;
        }
        if (!(await this.exists(path.join(blobsWorkDir, name)))) missingBlobs.push(name);
      }

      const restored = await this.applyImport(dbWorkPath, blobsWorkDir);

      // Record the import in the new database. The acting administrator may not exist there.
      const actorRow =
        this.db.get<{ id: number }>('SELECT id FROM users WHERE id = ?', actor.id) ??
        this.db.get<{ id: number }>('SELECT id FROM users WHERE login = ?', actor.login);
      this.audit.log(
        actorRow?.id ?? null,
        'backup.import',
        {
          actorLogin: actor.login,
          archiveSize: archiveInfo.size,
          schemaVersion: manifest.schemaVersion,
          createdAt: manifest.createdAt,
          filesRestored: restored.filesRestored,
          missingBlobs: missingBlobs.length,
        },
        ip,
      );

      return {
        stats: this.collectStats(),
        schemaVersion: manifest.schemaVersion,
        createdAt: manifest.createdAt,
        filesRestored: restored.filesRestored,
        missingFiles: [...invalidNames, ...missingBlobs],
        requiresRelogin: true,
      };
    } finally {
      await removeQuietly(workDir);
    }
  }

  private async validateDatabase(dbPath: string, archivedSchemaVersion: number): Promise<{ fileNames: string[] }> {
    let tmpDb: Db | null = null;
    try {
      const raw = new DatabaseSync(dbPath);
      try {
        const integrity = raw.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined;
        if (!integrity || integrity.integrity_check !== 'ok') {
          throw badRequest('База данных в архиве повреждена (integrity_check не пройден)');
        }
        const hasMigrations = raw
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
          .get();
        if (!hasMigrations) throw badRequest('В архиве отсутствует служебная таблица schema_migrations');
        const row = raw.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as { version: number | null } | undefined;
        const version = row?.version ?? 0;
        if (version > CURRENT_SCHEMA_VERSION) {
          throw badRequest(
            `Схема базы данных в архиве (${version}) новее поддерживаемой (${CURRENT_SCHEMA_VERSION}). Обновите сервер перед импортом.`,
          );
        }
        const usersTable = raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'").get();
        if (!usersTable) throw badRequest('В архиве отсутствует таблица пользователей');
        const admins = raw.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND is_active = 1").get() as { count: number };
        if (admins.count === 0) throw badRequest('В архиве нет ни одного активного администратора');
      } finally {
        raw.close();
      }

      tmpDb = new Db(dbPath);
      if (archivedSchemaVersion < CURRENT_SCHEMA_VERSION) {
        // Older backup: bring its schema up to the current version before applying.
        runMigrations(tmpDb);
      }
      const fileNames = tmpDb.all<{ stored_name: string }>('SELECT stored_name FROM files ORDER BY id').map((r) => r.stored_name);
      // Switch back to a single-file journal so the database file is self-contained.
      tmpDb.exec('PRAGMA journal_mode = DELETE;');
      tmpDb.close();
      tmpDb = null;
      return { fileNames };
    } catch (error) {
      if (tmpDb) {
        try {
          tmpDb.close();
        } catch {
          // ignore
        }
      }
      if (error instanceof AppError) throw error;
      throw badRequest(`База данных в архиве не прошла проверку: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async applyImport(dbWorkPath: string, blobsWorkDir: string): Promise<{ filesRestored: number }> {
    const targetDbPath = this.config.dbPath;
    const targetBlobsDir = path.join(this.config.filesDir, 'blobs');
    const stamp = `${Date.now()}-${randomBytes(3).toString('hex')}`;
    const previousDbPath = `${targetDbPath}.pre-import-${stamp}`;
    const previousBlobsDir = `${targetBlobsDir}.pre-import-${stamp}`;
    const hadDb = await this.exists(targetDbPath);
    const hadBlobs = await this.exists(targetBlobsDir);

    const filesRestored = (await readdir(blobsWorkDir)).length;

    this.db.close();
    try {
      await rm(`${targetDbPath}-wal`, { force: true });
      await rm(`${targetDbPath}-shm`, { force: true });
      if (hadDb) await rename(targetDbPath, previousDbPath);
      if (hadBlobs) await rename(targetBlobsDir, previousBlobsDir);

      await rename(dbWorkPath, targetDbPath);
      await rename(blobsWorkDir, targetBlobsDir);
      await mkdir(path.join(targetBlobsDir, 'tmp'), { recursive: true });

      this.db.reopen(targetDbPath);
      // Sanity check: the connection must be able to read the imported database.
      const users = this.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM users');
      if (!users) throw new Error('Не удалось прочитать импортированную базу данных');
    } catch (error) {
      // Roll back to the previous data.
      try {
        this.db.close();
      } catch {
        // ignore
      }
      await rm(targetDbPath, { force: true });
      await rm(`${targetDbPath}-wal`, { force: true });
      await rm(`${targetDbPath}-shm`, { force: true });
      await removeQuietly(targetBlobsDir);
      if (hadDb) await rename(previousDbPath, targetDbPath);
      if (hadBlobs) await rename(previousBlobsDir, targetBlobsDir);
      this.db.reopen(targetDbPath);
      throw new AppError(500, 'IMPORT_FAILED', `Не удалось применить резервную копию: ${error instanceof Error ? error.message : String(error)}`);
    }

    await removeQuietly(previousDbPath);
    await removeQuietly(`${previousDbPath}-wal`);
    await removeQuietly(`${previousDbPath}-shm`);
    await removeQuietly(previousBlobsDir);
    return { filesRestored };
  }

  private async exists(target: string): Promise<boolean> {
    try {
      await stat(target);
      return true;
    } catch {
      return false;
    }
  }

  private zipError(error: unknown, prefix?: string): AppError {
    if (error instanceof AppError) return error;
    if (error instanceof ZipFormatError || error instanceof ZipLimitError) {
      return badRequest(prefix ? `${prefix}: ${error.message}` : error.message);
    }
    return badRequest(prefix ? `${prefix}: ${error instanceof Error ? error.message : String(error)}` : 'Повреждённый ZIP-архив');
  }
}

function isSafeStoredName(name: string): boolean {
  return Boolean(name) && path.basename(name) === name && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\\');
}
