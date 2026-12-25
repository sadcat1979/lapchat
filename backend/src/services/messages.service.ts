import type { Db } from '../db/connection.js';
import type { MessageDTO } from '../domain.js';
import { badRequest, notFound } from '../lib/errors.js';
import type { AuditService } from './audit.service.js';
import type { ChatsService } from './chats.service.js';
import type { EventBus } from './events.js';
import { MESSAGE_SELECT, mapMessages, type MessageJoinedRow } from './message.mapper.js';

export const MAX_MESSAGE_LENGTH = 4000;

export interface FileMessageInput {
  originalName: string;
  storedName: string;
  mimeType: string;
  size: number;
}

export class MessagesService {
  constructor(
    private readonly db: Db,
    private readonly chats: ChatsService,
    private readonly audit: AuditService,
    private readonly events: EventBus,
  ) {}

  sendText(chatId: number, senderId: number, body: string, ip?: string | null): MessageDTO {
    this.chats.assertMember(chatId, senderId);
    const text = body.trim();
    if (text.length === 0) throw badRequest('Сообщение не может быть пустым');
    if (text.length > MAX_MESSAGE_LENGTH) {
      throw badRequest(`Сообщение не должно превышать ${MAX_MESSAGE_LENGTH} символов`);
    }

    const now = new Date().toISOString();
    const result = this.db.run(
      "INSERT INTO messages (chat_id, sender_id, kind, body, created_at) VALUES (?, ?, 'text', ?, ?)",
      chatId,
      senderId,
      text,
      now,
    );

    const dto = this.getMessageDTO(result.lastInsertRowid);
    this.audit.log(senderId, 'message.send', { chatId, messageId: dto.id }, ip);
    this.events.emit({
      type: 'message:new',
      audience: this.chats.getMemberIds(chatId),
      payload: dto,
    });
    return dto;
  }

  createFileMessage(
    chatId: number,
    senderId: number,
    file: FileMessageInput,
    caption: string | undefined,
    ip?: string | null,
  ): MessageDTO {
    this.chats.assertMember(chatId, senderId);
    const text = (caption ?? '').trim();
    if (text.length > MAX_MESSAGE_LENGTH) {
      throw badRequest(`Подпись к файлу не должна превышать ${MAX_MESSAGE_LENGTH} символов`);
    }

    const now = new Date().toISOString();
    const messageId = this.db.transaction(() => {
      const result = this.db.run(
        "INSERT INTO messages (chat_id, sender_id, kind, body, created_at) VALUES (?, ?, 'file', ?, ?)",
        chatId,
        senderId,
        text,
        now,
      );
      this.db.run(
        `INSERT INTO files (chat_id, message_id, uploader_id, original_name, stored_name, mime_type, size, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        chatId,
        result.lastInsertRowid,
        senderId,
        file.originalName,
        file.storedName,
        file.mimeType,
        file.size,
        now,
      );
      return result.lastInsertRowid;
    });

    const dto = this.getMessageDTO(messageId);
    this.audit.log(senderId, 'file.upload', { chatId, fileId: dto.file?.id, name: file.originalName, size: file.size }, ip);
    this.events.emit({
      type: 'message:new',
      audience: this.chats.getMemberIds(chatId),
      payload: dto,
    });
    return dto;
  }

  getMessageDTO(messageId: number): MessageDTO {
    const row = this.db.get<MessageJoinedRow>(`${MESSAGE_SELECT} WHERE m.id = ?`, messageId);
    if (!row) throw notFound('Сообщение не найдено');
    return mapMessages(this.db, [row])[0];
  }

  list(chatId: number, userId: number, options: { before?: number; limit?: number } = {}): { messages: MessageDTO[]; hasMore: boolean } {
    this.chats.assertMember(chatId, userId);
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);

    const rows = options.before
      ? this.db.all<MessageJoinedRow>(
          `${MESSAGE_SELECT} WHERE m.chat_id = ? AND m.id < ? ORDER BY m.id DESC LIMIT ?`,
          chatId,
          options.before,
          limit + 1,
        )
      : this.db.all<MessageJoinedRow>(
          `${MESSAGE_SELECT} WHERE m.chat_id = ? ORDER BY m.id DESC LIMIT ?`,
          chatId,
          limit + 1,
        );

    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit).reverse();
    return { messages: mapMessages(this.db, page), hasMore };
  }

  markRead(chatId: number, userId: number, messageId: number): { lastReadMessageId: number; unreadCount: number } {
    const membership = this.chats.assertMember(chatId, userId);
    const maxRow = this.db.get<{ max_id: number | null }>('SELECT MAX(id) AS max_id FROM messages WHERE chat_id = ?', chatId);
    const maxId = maxRow?.max_id ?? 0;
    const target = Math.min(messageId, maxId);

    if (target <= membership.last_read_message_id) {
      return { lastReadMessageId: membership.last_read_message_id, unreadCount: 0 };
    }

    const now = new Date().toISOString();
    const affected = this.db.transaction(() => {
      const toMark = this.db.all<{ id: number }>(
        `SELECT id FROM messages
         WHERE chat_id = ? AND id > ? AND id <= ? AND sender_id != ?
         ORDER BY id`,
        chatId,
        membership.last_read_message_id,
        target,
        userId,
      );
      for (const message of toMark) {
        this.db.run(
          'INSERT OR IGNORE INTO message_reads (message_id, user_id, read_at) VALUES (?, ?, ?)',
          message.id,
          userId,
          now,
        );
      }
      this.db.run(
        'UPDATE chat_members SET last_read_message_id = ? WHERE chat_id = ? AND user_id = ?',
        target,
        chatId,
        userId,
      );
      return toMark.map((m) => m.id);
    });

    if (affected.length > 0) {
      this.events.emit({
        type: 'message:read',
        audience: this.chats.getMemberIds(chatId),
        payload: { chatId, userId, messageIds: affected, lastReadMessageId: target },
      });
    }

    return { lastReadMessageId: target, unreadCount: 0 };
  }

  getUnreadCount(chatId: number, userId: number): number {
    const membership = this.chats.assertMember(chatId, userId);
    const row = this.db.get<{ count: number }>(
      'SELECT COUNT(*) AS count FROM messages WHERE chat_id = ? AND id > ? AND sender_id != ?',
      chatId,
      membership.last_read_message_id,
      userId,
    );
    return row?.count ?? 0;
  }
}
