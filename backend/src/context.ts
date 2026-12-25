import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { Config } from './config.js';
import { Db } from './db/connection.js';
import { runMigrations } from './db/migrations.js';
import type { RoomParticipantDTO } from './domain.js';
import { hashPassword } from './lib/password.js';
import { LocalFileStorage, type FileStorage } from './lib/storage.js';
import { AuditService } from './services/audit.service.js';
import { AuthService } from './services/auth.service.js';
import { BackupService } from './services/backup.service.js';
import { BroadcastsService } from './services/broadcasts.service.js';
import { ChatsService } from './services/chats.service.js';
import { EventBus } from './services/events.js';
import { FilesService } from './services/files.service.js';
import { ForumService } from './services/forum.service.js';
import { KanbanService } from './services/kanban.service.js';
import { createLdapProvider, type LdapProvider } from './services/ldap.js';
import { MessagesService } from './services/messages.service.js';
import { RoomsService } from './services/rooms.service.js';
import { UsersService } from './services/users.service.js';

export interface Services {
  audit: AuditService;
  users: UsersService;
  auth: AuthService;
  chats: ChatsService;
  messages: MessagesService;
  files: FilesService;
  broadcasts: BroadcastsService;
  kanban: KanbanService;
  forum: ForumService;
  rooms: RoomsService;
  backup: BackupService;
}

/** Presence information exposed by the realtime layer to REST routes. */
export interface RealtimePresence {
  getRoomParticipants(roomId: number): RoomParticipantDTO[];
  getOnlineUserIds(): number[];
  disconnectAll?(reason?: string): void;
}

export interface AppContext {
  config: Config;
  db: Db;
  storage: FileStorage;
  events: EventBus;
  services: Services;
  ldap: LdapProvider;
  hub?: RealtimePresence;
  seed: SeedResult;
}

export interface SeedResult {
  adminCreated: boolean;
  companyCreated: boolean;
}

export function seedDatabase(db: Db, config: Config): SeedResult {
  const result: SeedResult = { adminCreated: false, companyCreated: false };

  let company = db.get<{ id: number; name: string }>('SELECT id, name FROM companies ORDER BY id LIMIT 1');
  if (!company) {
    const inserted = db.run('INSERT INTO companies (name, created_at) VALUES (?, ?)', config.companyName, new Date().toISOString());
    company = { id: inserted.lastInsertRowid, name: config.companyName };
    result.companyCreated = true;
  }

  const usersCount = db.get<{ count: number }>('SELECT COUNT(*) AS count FROM users')?.count ?? 0;
  if (usersCount === 0) {
    const now = new Date().toISOString();
    db.run(
      `INSERT INTO users (login, display_name, password_hash, role, department_id, auth_source, is_active, created_at)
       VALUES (?, ?, ?, 'admin', NULL, 'local', 1, ?)`,
      config.adminLogin,
      'Администратор',
      hashPassword(config.adminPassword),
      now,
    );
    result.adminCreated = true;
  }

  const columnsCount = db.get<{ count: number }>('SELECT COUNT(*) AS count FROM kanban_columns')?.count ?? 0;
  if (columnsCount === 0) {
    const defaults = ['Нужно сделать', 'В работе', 'Готово'];
    defaults.forEach((title, index) => {
      db.run('INSERT INTO kanban_columns (title, position) VALUES (?, ?)', title, index);
    });
  }

  return result;
}

export async function createContext(config: Config): Promise<AppContext> {
  if (config.dbPath !== ':memory:') {
    await mkdir(path.dirname(config.dbPath), { recursive: true });
  }
  const storage = new LocalFileStorage(config.filesDir);
  await storage.init();
  await mkdir(path.join(config.filesDir, 'tmp'), { recursive: true });

  const db = new Db(config.dbPath);
  runMigrations(db);
  const seed = seedDatabase(db, config);

  const events = new EventBus();
  const audit = new AuditService(db);
  const users = new UsersService(db);
  const ldap = createLdapProvider(config.ldap);
  const auth = new AuthService(db, users, audit, config, ldap);
  const chats = new ChatsService(db, users, audit, events);
  const messages = new MessagesService(db, chats, audit, events);
  const files = new FilesService(db, chats, messages, storage, audit, config);
  const broadcasts = new BroadcastsService(db, users, audit, events);
  const kanban = new KanbanService(db, users, audit, events);
  const forum = new ForumService(db, audit, events);
  const rooms = new RoomsService(db, audit, events);
  const backup = new BackupService(db, config, audit);

  return {
    config,
    db,
    storage,
    events,
    ldap,
    seed,
    services: { audit, users, auth, chats, messages, files, broadcasts, kanban, forum, rooms, backup },
  };
}
