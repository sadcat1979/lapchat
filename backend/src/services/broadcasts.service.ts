import type { Db } from '../db/connection.js';
import type {
  BroadcastDetailsDTO,
  BroadcastInboxDTO,
  BroadcastRecipientDTO,
  BroadcastRow,
  BroadcastSentDTO,
} from '../domain.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import type { AuditService } from './audit.service.js';
import type { EventBus } from './events.js';
import type { UsersService } from './users.service.js';

export interface CreateBroadcastInput {
  title: string;
  body: string;
  userIds: number[];
}

export class BroadcastsService {
  constructor(
    private readonly db: Db,
    private readonly users: UsersService,
    private readonly audit: AuditService,
    private readonly events: EventBus,
  ) {}

  create(authorId: number, input: CreateBroadcastInput, ip?: string | null): BroadcastDetailsDTO {
    const title = input.title.trim();
    const body = input.body.trim();
    if (title.length < 1 || title.length > 120) throw badRequest('Заголовок должен содержать от 1 до 120 символов');
    if (body.length < 1 || body.length > 4000) throw badRequest('Текст рассылки должен содержать от 1 до 4000 символов');

    const recipientIds = [...new Set(input.userIds)];
    if (recipientIds.length === 0) throw badRequest('Выберите хотя бы одного получателя');
    for (const userId of recipientIds) {
      const user = this.users.getRowById(userId);
      if (!user || user.is_active !== 1) {
        throw badRequest('Один или несколько получателей не найдены или деактивированы', { userId });
      }
    }

    const author = this.users.getPublicById(authorId);
    const now = new Date().toISOString();
    const broadcastId = this.db.transaction(() => {
      const result = this.db.run(
        'INSERT INTO broadcasts (author_id, title, body, created_at) VALUES (?, ?, ?, ?)',
        authorId,
        title,
        body,
        now,
      );
      const id = result.lastInsertRowid;
      for (const userId of recipientIds) {
        this.db.run('INSERT INTO broadcast_recipients (broadcast_id, user_id, read_at) VALUES (?, ?, NULL)', id, userId);
      }
      return id;
    });

    this.audit.log(authorId, 'broadcast.create', { broadcastId, recipients: recipientIds.length }, ip);

    const inboxPayload: BroadcastInboxDTO = {
      id: broadcastId,
      title,
      body,
      authorId,
      authorName: author.displayName,
      createdAt: now,
      readAt: null,
    };
    this.events.emit({ type: 'broadcast:new', audience: recipientIds, payload: inboxPayload });

    return this.getDetails(broadcastId, authorId);
  }

  listInbox(userId: number): BroadcastInboxDTO[] {
    return this.db.all<{
      id: number;
      title: string;
      body: string;
      author_id: number;
      author_name: string;
      created_at: string;
      read_at: string | null;
    }>(
      `SELECT b.id, b.title, b.body, b.author_id, u.display_name AS author_name, b.created_at, br.read_at
       FROM broadcast_recipients br
       JOIN broadcasts b ON b.id = br.broadcast_id
       JOIN users u ON u.id = b.author_id
       WHERE br.user_id = ?
       ORDER BY b.id DESC`,
      userId,
    ).map((row) => ({
      id: row.id,
      title: row.title,
      body: row.body,
      authorId: row.author_id,
      authorName: row.author_name,
      createdAt: row.created_at,
      readAt: row.read_at,
    }));
  }

  listSent(userId: number): BroadcastSentDTO[] {
    return this.db.all<{
      id: number;
      title: string;
      body: string;
      created_at: string;
      total_recipients: number;
      read_count: number;
    }>(
      `SELECT b.id, b.title, b.body, b.created_at,
              (SELECT COUNT(*) FROM broadcast_recipients br WHERE br.broadcast_id = b.id) AS total_recipients,
              (SELECT COUNT(*) FROM broadcast_recipients br WHERE br.broadcast_id = b.id AND br.read_at IS NOT NULL) AS read_count
       FROM broadcasts b
       WHERE b.author_id = ?
       ORDER BY b.id DESC`,
      userId,
    ).map((row) => ({
      id: row.id,
      title: row.title,
      body: row.body,
      createdAt: row.created_at,
      totalRecipients: row.total_recipients,
      readCount: row.read_count,
    }));
  }

  getDetails(broadcastId: number, userId: number): BroadcastDetailsDTO {
    const row = this.db.get<BroadcastRow & { author_name: string }>(
      `SELECT b.*, u.display_name AS author_name
       FROM broadcasts b JOIN users u ON u.id = b.author_id
       WHERE b.id = ?`,
      broadcastId,
    );
    if (!row) throw notFound('Рассылка не найдена');

    const isAuthor = row.author_id === userId;
    const myRecipient = this.db.get<{ read_at: string | null }>(
      'SELECT read_at FROM broadcast_recipients WHERE broadcast_id = ? AND user_id = ?',
      broadcastId,
      userId,
    );
    if (!isAuthor && !myRecipient) throw forbidden('Рассылка не адресована вам');

    const recipients = this.db.all<{
      user_id: number;
      login: string;
      display_name: string;
      read_at: string | null;
    }>(
      `SELECT br.user_id, u.login, u.display_name, br.read_at
       FROM broadcast_recipients br
       JOIN users u ON u.id = br.user_id
       WHERE br.broadcast_id = ?
       ORDER BY br.read_at IS NULL DESC, u.display_name COLLATE NOCASE`,
      broadcastId,
    );

    const recipientDtos: BroadcastRecipientDTO[] = recipients.map((r) => ({
      userId: r.user_id,
      login: r.login,
      displayName: r.display_name,
      readAt: r.read_at,
    }));

    return {
      id: row.id,
      title: row.title,
      body: row.body,
      authorId: row.author_id,
      authorName: row.author_name,
      createdAt: row.created_at,
      recipients: recipientDtos,
      readCount: recipientDtos.filter((r) => r.readAt !== null).length,
      isAuthor,
      myReadAt: myRecipient?.read_at ?? null,
    };
  }

  markRead(broadcastId: number, userId: number, ip?: string | null): { readAt: string } {
    const row = this.db.get<BroadcastRow>('SELECT * FROM broadcasts WHERE id = ?', broadcastId);
    if (!row) throw notFound('Рассылка не найдена');

    const recipient = this.db.get<{ read_at: string | null }>(
      'SELECT read_at FROM broadcast_recipients WHERE broadcast_id = ? AND user_id = ?',
      broadcastId,
      userId,
    );
    if (!recipient) throw forbidden('Рассылка не адресована вам');
    if (recipient.read_at) return { readAt: recipient.read_at };

    const readAt = new Date().toISOString();
    this.db.run(
      'UPDATE broadcast_recipients SET read_at = ? WHERE broadcast_id = ? AND user_id = ? AND read_at IS NULL',
      readAt,
      broadcastId,
      userId,
    );
    this.audit.log(userId, 'broadcast.read', { broadcastId }, ip);
    this.events.emit({
      type: 'broadcast:read',
      audience: [row.author_id],
      payload: { broadcastId, userId, readAt },
    });
    return { readAt };
  }
}
