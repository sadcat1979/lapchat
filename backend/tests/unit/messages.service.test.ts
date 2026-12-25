import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppError } from '../../src/lib/errors.js';
import type { RealtimeEvent } from '../../src/services/events.js';
import { createTestEnv, registerUser, type TestEnv } from '../helpers.js';

function expectStatus(fn: () => unknown, status: number): AppError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).status).toBe(status);
    return error as AppError;
  }
  throw new Error(`Expected AppError with status ${status}`);
}

describe('MessagesService (unit)', () => {
  let env: TestEnv;
  let alice: Awaited<ReturnType<typeof registerUser>>;
  let bob: Awaited<ReturnType<typeof registerUser>>;
  let carol: Awaited<ReturnType<typeof registerUser>>;
  let directChatId: number;
  let groupChatId: number;

  beforeEach(async () => {
    env = await createTestEnv();
    alice = await registerUser(env, 'alice', 'Алиса');
    bob = await registerUser(env, 'bob', 'Боб');
    carol = await registerUser(env, 'carol', 'Каролина');
    directChatId = env.ctx.services.chats.createDirect(alice.user.id, bob.user.id).id;
    groupChatId = env.ctx.services.chats.createGroup(alice.user.id, 'Общий', [bob.user.id, carol.user.id]).id;
  });

  afterEach(async () => {
    await env.close();
  });

  it('stores a text message and returns it with sender info', () => {
    const message = env.ctx.services.messages.sendText(directChatId, alice.user.id, '  Привет!  ');
    expect(message.id).toBeGreaterThan(0);
    expect(message.body).toBe('Привет!');
    expect(message.kind).toBe('text');
    expect(message.senderId).toBe(alice.user.id);
    expect(message.senderName).toBe('Алиса');
    expect(message.file).toBeNull();
    expect(message.readBy).toEqual([]);

    const row = env.ctx.db.get<{ body: string }>('SELECT body FROM messages WHERE id = ?', message.id);
    expect(row?.body).toBe('Привет!');
  });

  it('rejects empty and oversized messages', () => {
    expectStatus(() => env.ctx.services.messages.sendText(directChatId, alice.user.id, '   '), 400);
    expectStatus(() => env.ctx.services.messages.sendText(directChatId, alice.user.id, 'x'.repeat(4001)), 400);
  });

  it('forbids sending to a chat the user does not belong to', () => {
    const error = expectStatus(() => env.ctx.services.messages.sendText(directChatId, carol.user.id, 'Чужое'), 403);
    expect(error.code).toBe('FORBIDDEN');
    const count = env.ctx.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM messages')?.count;
    expect(count).toBe(0);
  });

  it('forbids reading history of a foreign chat', () => {
    env.ctx.services.messages.sendText(directChatId, alice.user.id, 'Секрет');
    expectStatus(() => env.ctx.services.messages.list(directChatId, carol.user.id), 403);
  });

  it('returns 404 for a missing chat', () => {
    expectStatus(() => env.ctx.services.messages.list(99999, alice.user.id), 404);
  });

  it('delivers messages to all group participants and orders history', () => {
    const m1 = env.ctx.services.messages.sendText(groupChatId, alice.user.id, 'Первое');
    const m2 = env.ctx.services.messages.sendText(groupChatId, bob.user.id, 'Второе');
    const m3 = env.ctx.services.messages.sendText(groupChatId, carol.user.id, 'Третье');

    const forBob = env.ctx.services.messages.list(groupChatId, bob.user.id);
    expect(forBob.messages.map((m) => m.id)).toEqual([m1.id, m2.id, m3.id]);
    expect(forBob.hasMore).toBe(false);

    const page = env.ctx.services.messages.list(groupChatId, alice.user.id, { before: m3.id, limit: 1 });
    expect(page.messages.map((m) => m.body)).toEqual(['Второе']);
    expect(page.hasMore).toBe(true);

    const firstPage = env.ctx.services.messages.list(groupChatId, alice.user.id, { before: m2.id, limit: 5 });
    expect(firstPage.messages.map((m) => m.body)).toEqual(['Первое']);
    expect(firstPage.hasMore).toBe(false);
  });

  it('tracks unread counts and read receipts', () => {
    const messages = env.ctx.services.messages;
    const m1 = messages.sendText(directChatId, alice.user.id, 'Раз');
    messages.sendText(directChatId, alice.user.id, 'Два');

    expect(messages.getUnreadCount(directChatId, bob.user.id)).toBe(2);
    expect(messages.getUnreadCount(directChatId, alice.user.id)).toBe(0);

    const result = messages.markRead(directChatId, bob.user.id, m1.id);
    expect(result.lastReadMessageId).toBe(m1.id);
    expect(messages.getUnreadCount(directChatId, bob.user.id)).toBe(1);

    const forAlice = messages.list(directChatId, alice.user.id).messages;
    expect(forAlice[0].readBy).toEqual([
      { userId: bob.user.id, displayName: 'Боб', readAt: expect.any(String) },
    ]);
    expect(forAlice[1].readBy).toEqual([]);

    // Bob's own messages are never marked as read by himself.
    const fromBob = messages.sendText(directChatId, bob.user.id, 'Ответ');
    messages.markRead(directChatId, bob.user.id, fromBob.id);
    expect(messages.getUnreadCount(directChatId, bob.user.id)).toBe(0);
    const afterBob = messages.list(directChatId, bob.user.id).messages;
    expect(afterBob.find((m) => m.id === fromBob.id)?.readBy).toEqual([]);
  });

  it('markRead is idempotent and clamps to the latest message', () => {
    const messages = env.ctx.services.messages;
    const m1 = messages.sendText(directChatId, alice.user.id, 'Один');

    const first = messages.markRead(directChatId, bob.user.id, 99999);
    expect(first.lastReadMessageId).toBe(m1.id);
    const second = messages.markRead(directChatId, bob.user.id, 1);
    expect(second.lastReadMessageId).toBe(m1.id);

    const reads = env.ctx.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM message_reads')?.count;
    expect(reads).toBe(1);
  });

  it('does not allow marking a foreign chat as read', () => {
    const m = env.ctx.services.messages.sendText(directChatId, alice.user.id, 'Только для Боба');
    expectStatus(() => env.ctx.services.messages.markRead(directChatId, carol.user.id, m.id), 403);
  });

  it('emits realtime events for new messages and reads to chat members only', () => {
    const events: RealtimeEvent[] = [];
    const unsubscribe = env.ctx.events.on((event) => events.push(event));
    try {
      const message = env.ctx.services.messages.sendText(groupChatId, alice.user.id, 'Всем привет');
      const newEvent = events.find((e) => e.type === 'message:new');
      expect(newEvent).toBeDefined();
      expect(newEvent?.audience).toEqual(
        expect.arrayContaining([alice.user.id, bob.user.id, carol.user.id]),
      );
      expect(newEvent?.audience).not.toContain(1); // seeded admin is not a member
      expect((newEvent?.payload as { body: string }).body).toBe('Всем привет');

      env.ctx.services.messages.markRead(groupChatId, bob.user.id, message.id);
      const readEvent = events.find((e) => e.type === 'message:read');
      expect(readEvent).toBeDefined();
      expect(readEvent?.payload).toMatchObject({
        chatId: groupChatId,
        userId: bob.user.id,
        messageIds: [message.id],
      });
    } finally {
      unsubscribe();
    }
  });
});
