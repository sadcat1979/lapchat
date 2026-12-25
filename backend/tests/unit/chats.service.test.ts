import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppError } from '../../src/lib/errors.js';
import { createTestEnv, registerUser, type TestEnv } from '../helpers.js';

async function expectAppError(promise: Promise<unknown> | (() => unknown), status: number): Promise<AppError> {
  try {
    if (typeof promise === 'function') await promise();
    else await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).status).toBe(status);
    return error as AppError;
  }
  throw new Error(`Expected AppError with status ${status}`);
}

describe('ChatsService (unit)', () => {
  let env: TestEnv;
  let alice: Awaited<ReturnType<typeof registerUser>>;
  let bob: Awaited<ReturnType<typeof registerUser>>;
  let carol: Awaited<ReturnType<typeof registerUser>>;

  beforeEach(async () => {
    env = await createTestEnv();
    alice = await registerUser(env, 'alice', 'Алиса');
    bob = await registerUser(env, 'bob', 'Боб');
    carol = await registerUser(env, 'carol', 'Каролина');
  });

  afterEach(async () => {
    await env.close();
  });

  it('creates a direct chat once and returns the same chat on repeat', () => {
    const chats = env.ctx.services.chats;
    const first = chats.createDirect(alice.user.id, bob.user.id);
    expect(first.type).toBe('direct');
    expect(first.title).toBe('Боб');
    expect(first.peer?.id).toBe(bob.user.id);
    expect(first.members.map((m) => m.id).sort()).toEqual([alice.user.id, bob.user.id].sort());

    const second = chats.createDirect(bob.user.id, alice.user.id);
    expect(second.id).toBe(first.id);

    const count = env.ctx.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM chats')?.count;
    expect(count).toBe(1);
  });

  it('rejects a direct chat with yourself', async () => {
    const error = await expectAppError(
      () => env.ctx.services.chats.createDirect(alice.user.id, alice.user.id),
      400,
    );
    expect(error.message).toContain('самим собой');
  });

  it('rejects a direct chat with an inactive user', async () => {
    env.ctx.services.users.adminUpdate(bob.user.id, { isActive: false }, alice.user.id);
    await expectAppError(() => env.ctx.services.chats.createDirect(alice.user.id, bob.user.id), 400);
  });

  it('creates a group chat with the creator as owner', () => {
    const chat = env.ctx.services.chats.createGroup(alice.user.id, 'Проект X', [bob.user.id, carol.user.id, bob.user.id]);
    expect(chat.type).toBe('group');
    expect(chat.title).toBe('Проект X');
    expect(chat.myRole).toBe('owner');
    expect(chat.members).toHaveLength(3);
    expect(chat.members.find((m) => m.id === alice.user.id)?.role).toBe('owner');
    expect(chat.members.find((m) => m.id === bob.user.id)?.role).toBe('member');
  });

  it('requires at least one invited member for a group chat', async () => {
    await expectAppError(() => env.ctx.services.chats.createGroup(alice.user.id, 'Пустой', []), 400);
    await expectAppError(() => env.ctx.services.chats.createGroup(alice.user.id, 'Только я', [alice.user.id]), 400);
  });

  it('validates group title and member existence', async () => {
    await expectAppError(() => env.ctx.services.chats.createGroup(alice.user.id, '   ', [bob.user.id]), 400);
    await expectAppError(() => env.ctx.services.chats.createGroup(alice.user.id, 'Команда', [9999]), 400);
  });

  it('lets a member add new participants to a group chat', () => {
    const chat = env.ctx.services.chats.createGroup(alice.user.id, 'Команда', [bob.user.id]);
    const updated = env.ctx.services.chats.addMembers(chat.id, bob.user.id, [carol.user.id, bob.user.id]);
    expect(updated.members.map((m) => m.id).sort()).toEqual([alice.user.id, bob.user.id, carol.user.id].sort());
  });

  it('forbids a non-member from adding participants', async () => {
    const chat = env.ctx.services.chats.createGroup(alice.user.id, 'Команда', [bob.user.id]);
    await expectAppError(() => env.ctx.services.chats.addMembers(chat.id, carol.user.id, [carol.user.id]), 403);
  });

  it('does not allow adding participants to a direct chat', async () => {
    const chat = env.ctx.services.chats.createDirect(alice.user.id, bob.user.id);
    await expectAppError(() => env.ctx.services.chats.addMembers(chat.id, alice.user.id, [carol.user.id]), 400);
  });

  it('only lets the owner remove other members, but anyone can leave', async () => {
    const chat = env.ctx.services.chats.createGroup(alice.user.id, 'Команда', [bob.user.id, carol.user.id]);

    // Bob is a regular member and cannot remove Carol.
    await expectAppError(() => env.ctx.services.chats.removeMember(chat.id, bob.user.id, carol.user.id), 403);

    // Owner removes Carol.
    env.ctx.services.chats.removeMember(chat.id, alice.user.id, carol.user.id);
    expect(env.ctx.services.chats.getMemberIds(chat.id).sort()).toEqual([alice.user.id, bob.user.id].sort());

    // Carol lost access.
    await expectAppError(() => env.ctx.services.chats.getDetails(chat.id, carol.user.id), 403);

    // Owner leaves — ownership is handed over to Bob.
    env.ctx.services.chats.removeMember(chat.id, alice.user.id, alice.user.id);
    const details = env.ctx.services.chats.getDetails(chat.id, bob.user.id);
    expect(details.myRole).toBe('owner');
    expect(details.members.map((m) => m.id)).toEqual([bob.user.id]);
  });

  it('deletes a group chat when the last member leaves', async () => {
    const chat = env.ctx.services.chats.createGroup(alice.user.id, 'Команда', [bob.user.id]);
    env.ctx.services.chats.removeMember(chat.id, bob.user.id, bob.user.id);
    env.ctx.services.chats.removeMember(chat.id, alice.user.id, alice.user.id);

    const row = env.ctx.db.get<{ id: number }>('SELECT id FROM chats WHERE id = ?', chat.id);
    expect(row).toBeUndefined();
  });

  it('lists chats per user with peer info and unread counters', () => {
    const chat = env.ctx.services.chats.createDirect(alice.user.id, bob.user.id);
    env.ctx.services.messages.sendText(chat.id, alice.user.id, 'Привет, Боб!');

    const aliceChats = env.ctx.services.chats.listForUser(alice.user.id);
    const bobChats = env.ctx.services.chats.listForUser(bob.user.id);

    expect(aliceChats).toHaveLength(1);
    expect(aliceChats[0].unreadCount).toBe(0);
    expect(aliceChats[0].lastMessage?.body).toBe('Привет, Боб!');

    expect(bobChats).toHaveLength(1);
    expect(bobChats[0].unreadCount).toBe(1);
    expect(bobChats[0].peer?.id).toBe(alice.user.id);
    expect(bobChats[0].title).toBe('Алиса');
  });

  it('hides chats from users who are not members', async () => {
    env.ctx.services.chats.createGroup(alice.user.id, 'Секрет', [bob.user.id]);
    expect(env.ctx.services.chats.listForUser(carol.user.id)).toHaveLength(0);
  });
});
