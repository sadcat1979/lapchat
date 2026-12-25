import type { Db } from '../db/connection.js';
import type {
  ChatDetailsDTO,
  ChatMemberDTO,
  ChatMemberRow,
  ChatRow,
  ChatSummaryDTO,
  ChatType,
  MemberRole,
} from '../domain.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import type { AuditService } from './audit.service.js';
import type { EventBus } from './events.js';
import { MESSAGE_SELECT, mapMessages, type MessageJoinedRow } from './message.mapper.js';
import type { UsersService } from './users.service.js';

interface ChatListRow extends ChatRow {
  my_role: MemberRole;
  last_read_message_id: number;
  unread_count: number;
  last_message_id: number | null;
}

interface MemberJoinedRow extends ChatMemberRow {
  login: string;
  display_name: string;
}

export class ChatsService {
  constructor(
    private readonly db: Db,
    private readonly users: UsersService,
    private readonly audit: AuditService,
    private readonly events: EventBus,
  ) {}

  getChatRow(chatId: number): ChatRow {
    const row = this.db.get<ChatRow>('SELECT * FROM chats WHERE id = ?', chatId);
    if (!row) throw notFound('Чат не найден');
    return row;
  }

  getMembership(chatId: number, userId: number): ChatMemberRow | undefined {
    return this.db.get<ChatMemberRow>('SELECT * FROM chat_members WHERE chat_id = ? AND user_id = ?', chatId, userId);
  }

  /**
   * Throws 404 if the chat does not exist and 403 if the user is not a member.
   * Every chat-scoped operation (messages, files, reads) must go through this.
   */
  assertMember(chatId: number, userId: number): ChatMemberRow {
    this.getChatRow(chatId);
    const membership = this.getMembership(chatId, userId);
    if (!membership) throw forbidden('Вы не являетесь участником этого чата');
    return membership;
  }

  getMemberIds(chatId: number): number[] {
    return this.db.all<{ user_id: number }>('SELECT user_id FROM chat_members WHERE chat_id = ?', chatId).map((r) => r.user_id);
  }

  getMembers(chatId: number): MemberJoinedRow[] {
    return this.db.all<MemberJoinedRow>(
      `SELECT cm.*, u.login, u.display_name
       FROM chat_members cm
       JOIN users u ON u.id = cm.user_id
       WHERE cm.chat_id = ?
       ORDER BY cm.role = 'owner' DESC, u.display_name COLLATE NOCASE, u.id`,
      chatId,
    );
  }

  createDirect(actorId: number, peerId: number): ChatDetailsDTO {
    if (actorId === peerId) throw badRequest('Нельзя создать диалог с самим собой');
    const peer = this.users.getRowById(peerId);
    if (!peer || peer.is_active !== 1) throw badRequest('Пользователь не найден или деактивирован');

    const directKey = `${Math.min(actorId, peerId)}:${Math.max(actorId, peerId)}`;
    const existing = this.db.get<ChatRow>('SELECT * FROM chats WHERE direct_key = ?', directKey);
    if (existing) return this.getDetails(existing.id, actorId);

    const now = new Date().toISOString();
    const chatId = this.db.transaction(() => {
      const result = this.db.run(
        "INSERT INTO chats (type, title, created_by, created_at, direct_key) VALUES ('direct', NULL, ?, ?, ?)",
        actorId,
        now,
        directKey,
      );
      const id = result.lastInsertRowid;
      this.db.run(
        "INSERT INTO chat_members (chat_id, user_id, role, joined_at, last_read_message_id) VALUES (?, ?, 'owner', ?, 0)",
        id,
        actorId,
        now,
      );
      this.db.run(
        "INSERT INTO chat_members (chat_id, user_id, role, joined_at, last_read_message_id) VALUES (?, ?, 'member', ?, 0)",
        id,
        peerId,
        now,
      );
      return id;
    });

    this.audit.log(actorId, 'chat.create', { chatId, type: 'direct', peerId });
    this.events.emit({ type: 'chat:new', audience: [actorId, peerId], payload: { chatId } });
    return this.getDetails(chatId, actorId);
  }

  createGroup(actorId: number, title: string, memberIds: number[]): ChatDetailsDTO {
    const normalizedTitle = title.trim();
    if (normalizedTitle.length < 1 || normalizedTitle.length > 100) {
      throw badRequest('Название чата должно содержать от 1 до 100 символов');
    }

    const uniqueIds = [...new Set(memberIds)].filter((id) => id !== actorId);
    if (uniqueIds.length === 0) throw badRequest('Пригласите хотя бы одного участника');
    this.assertActiveUsers(uniqueIds);

    const now = new Date().toISOString();
    const chatId = this.db.transaction(() => {
      const result = this.db.run(
        "INSERT INTO chats (type, title, created_by, created_at) VALUES ('group', ?, ?, ?)",
        normalizedTitle,
        actorId,
        now,
      );
      const id = result.lastInsertRowid;
      this.db.run(
        "INSERT INTO chat_members (chat_id, user_id, role, joined_at, last_read_message_id) VALUES (?, ?, 'owner', ?, 0)",
        id,
        actorId,
        now,
      );
      for (const userId of uniqueIds) {
        this.db.run(
          "INSERT INTO chat_members (chat_id, user_id, role, joined_at, last_read_message_id) VALUES (?, ?, 'member', ?, 0)",
          id,
          userId,
          now,
        );
      }
      return id;
    });

    this.audit.log(actorId, 'chat.create', { chatId, type: 'group', title: normalizedTitle, members: uniqueIds });
    this.events.emit({ type: 'chat:new', audience: [actorId, ...uniqueIds], payload: { chatId } });
    return this.getDetails(chatId, actorId);
  }

  addMembers(chatId: number, actorId: number, userIds: number[]): ChatDetailsDTO {
    const chat = this.getChatRow(chatId);
    this.assertMember(chatId, actorId);
    if (chat.type !== 'group') throw badRequest('Добавлять участников можно только в групповой чат');

    const currentIds = new Set(this.getMemberIds(chatId));
    const newIds = [...new Set(userIds)].filter((id) => !currentIds.has(id));
    if (newIds.length === 0) throw badRequest('Все указанные пользователи уже состоят в чате');
    this.assertActiveUsers(newIds);

    const now = new Date().toISOString();
    this.db.transaction(() => {
      for (const userId of newIds) {
        this.db.run(
          "INSERT INTO chat_members (chat_id, user_id, role, joined_at, last_read_message_id) VALUES (?, ?, 'member', ?, 0)",
          chatId,
          userId,
          now,
        );
      }
    });

    this.audit.log(actorId, 'chat.member_add', { chatId, userIds: newIds });
    this.events.emit({ type: 'chat:new', audience: newIds, payload: { chatId } });
    this.events.emit({ type: 'chat:updated', audience: [...currentIds, ...newIds], payload: { chatId } });
    return this.getDetails(chatId, actorId);
  }

  removeMember(chatId: number, actorId: number, targetId: number): void {
    const chat = this.getChatRow(chatId);
    const actorMembership = this.assertMember(chatId, actorId);
    if (chat.type !== 'group') throw badRequest('Из приватного диалога нельзя удалить участника');

    const targetMembership = this.getMembership(chatId, targetId);
    if (!targetMembership) throw notFound('Участник не найден в чате');
    if (targetId !== actorId && actorMembership.role !== 'owner') {
      throw forbidden('Только владелец чата может удалять участников');
    }

    const remainingIds = this.getMemberIds(chatId).filter((id) => id !== targetId);

    this.db.transaction(() => {
      this.db.run('DELETE FROM chat_members WHERE chat_id = ? AND user_id = ?', chatId, targetId);
      if (remainingIds.length === 0) {
        this.db.run('DELETE FROM chats WHERE id = ?', chatId);
      } else if (targetMembership.role === 'owner') {
        // Hand ownership over to the longest-standing remaining member.
        const next = this.db.get<{ user_id: number }>(
          'SELECT user_id FROM chat_members WHERE chat_id = ? ORDER BY joined_at, user_id LIMIT 1',
          chatId,
        );
        if (next) this.db.run("UPDATE chat_members SET role = 'owner' WHERE chat_id = ? AND user_id = ?", chatId, next.user_id);
      }
    });

    this.audit.log(actorId, 'chat.member_remove', { chatId, userId: targetId });
    this.events.emit({ type: 'chat:removed', audience: [targetId], payload: { chatId } });
    if (remainingIds.length > 0) {
      this.events.emit({ type: 'chat:updated', audience: remainingIds, payload: { chatId } });
    }
  }

  listForUser(userId: number): ChatSummaryDTO[] {
    const rows = this.db.all<ChatListRow>(
      `SELECT c.*, cm.role AS my_role, cm.last_read_message_id,
              (SELECT COUNT(*) FROM chat_members x WHERE x.chat_id = c.id) AS members_count,
              (SELECT COUNT(*) FROM messages m
                WHERE m.chat_id = c.id AND m.id > cm.last_read_message_id AND m.sender_id != ?) AS unread_count,
              (SELECT MAX(m.id) FROM messages m WHERE m.chat_id = c.id) AS last_message_id
       FROM chats c
       JOIN chat_members cm ON cm.chat_id = c.id AND cm.user_id = ?
       ORDER BY COALESCE(last_message_id, 0) DESC, c.id DESC`,
      userId,
      userId,
    );

    return rows.map((row) => {
      const members = this.getMembers(row.id).map((m) => this.toMemberDTO(m));
      const peer = row.type === 'direct' ? (members.find((m) => m.id !== userId) ?? null) : null;

      let lastMessage = null;
      if (row.last_message_id !== null) {
        const messageRow = this.db.get<MessageJoinedRow>(`${MESSAGE_SELECT} WHERE m.id = ?`, row.last_message_id);
        if (messageRow) lastMessage = mapMessages(this.db, [messageRow])[0] ?? null;
      }

      return {
        id: row.id,
        type: row.type as ChatType,
        title: row.type === 'direct' ? (peer?.displayName ?? 'Диалог') : (row.title ?? 'Групповой чат'),
        createdBy: row.created_by,
        createdAt: row.created_at,
        peer,
        members,
        lastMessage,
        unreadCount: row.unread_count,
        lastReadMessageId: row.last_read_message_id,
        myRole: row.my_role,
      };
    });
  }

  getDetails(chatId: number, userId: number): ChatDetailsDTO {
    const chat = this.getChatRow(chatId);
    const membership = this.assertMember(chatId, userId);
    const members = this.getMembers(chatId).map((m) => this.toMemberDTO(m));
    const peer = chat.type === 'direct' ? (members.find((m) => m.id !== userId) ?? null) : null;

    return {
      id: chat.id,
      type: chat.type,
      title: chat.type === 'direct' ? (peer?.displayName ?? 'Диалог') : (chat.title ?? 'Групповой чат'),
      createdBy: chat.created_by,
      createdAt: chat.created_at,
      peer,
      members,
      myRole: membership.role,
    };
  }

  private assertActiveUsers(userIds: number[]): void {
    for (const id of userIds) {
      const user = this.users.getRowById(id);
      if (!user || user.is_active !== 1) {
        throw badRequest('Один или несколько пользователей не найдены или деактивированы', { userId: id });
      }
    }
  }

  private toMemberDTO(row: MemberJoinedRow): ChatMemberDTO {
    return { id: row.user_id, login: row.login, displayName: row.display_name, role: row.role };
  }
}
