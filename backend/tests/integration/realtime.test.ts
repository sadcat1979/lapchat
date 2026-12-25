import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  TestSocket,
  createTestEnv,
  httpJson,
  registerUser,
  startTestServer,
  type TestEnv,
  type TestServer,
} from '../helpers.js';
import type { AuthResult } from '../../src/domain.js';

describe('Realtime WebSocket (integration)', () => {
  let env: TestEnv;
  let server: TestServer;
  let alice: AuthResult;
  let bob: AuthResult;
  let carol: AuthResult;
  let socketA: TestSocket;
  let socketB: TestSocket;
  let socketC: TestSocket;

  beforeEach(async () => {
    env = await createTestEnv();
    server = await startTestServer(env);
    alice = await registerUser(env, 'alice', 'Алиса');
    bob = await registerUser(env, 'bob', 'Боб');
    carol = await registerUser(env, 'carol', 'Каролина');

    socketA = await TestSocket.connect(server.wsUrl, alice.accessToken);
    socketB = await TestSocket.connect(server.wsUrl, bob.accessToken);
    socketC = await TestSocket.connect(server.wsUrl, carol.accessToken);
    await Promise.all([
      socketA.waitFor('hello'),
      socketB.waitFor('hello'),
      socketC.waitFor('hello'),
    ]);
  });

  afterEach(async () => {
    await Promise.all([socketA.close(), socketB.close(), socketC.close()]);
    await server.close();
    await env.close();
  });

  it('rejects WebSocket connections without a valid token', async () => {
    await expect(TestSocket.connect(server.wsUrl, 'garbage-token')).rejects.toThrow(/Unexpected response: 401/);
  });

  it('delivers new messages, read receipts and chat invitations in real time', async () => {
    const direct = await httpJson(server.baseUrl, 'POST', '/api/chats/direct', {
      token: alice.accessToken,
      body: { userId: bob.user.id },
    });
    expect(direct.status).toBe(200);
    const chatId = direct.body.chat.id;

    // Bob is invited to the new chat; Carol is not.
    const chatNew = await socketB.waitFor('chat:new', (m) => m.payload.chatId === chatId);
    expect(chatNew.payload.chatId).toBe(chatId);
    await socketC.expectNoMessage('chat:new');

    const sent = await httpJson(server.baseUrl, 'POST', `/api/chats/${chatId}/messages`, {
      token: alice.accessToken,
      body: { body: 'Привет по WebSocket!' },
    });
    expect(sent.status).toBe(201);
    const messageId = sent.body.message.id;

    const deliveredToBob = await socketB.waitFor('message:new', (m) => m.payload.id === messageId);
    expect(deliveredToBob.payload).toMatchObject({
      chatId,
      senderId: alice.user.id,
      body: 'Привет по WebSocket!',
      kind: 'text',
    });

    // Alice also gets her own message (multi-tab sync), Carol gets nothing.
    await socketA.waitFor('message:new', (m) => m.payload.id === messageId);
    await socketC.expectNoMessage('message:new');

    const read = await httpJson(server.baseUrl, 'POST', `/api/chats/${chatId}/read`, {
      token: bob.accessToken,
      body: { messageId },
    });
    expect(read.status).toBe(200);

    const readEvent = await socketA.waitFor('message:read', (m) => m.payload.chatId === chatId);
    expect(readEvent.payload).toMatchObject({
      chatId,
      userId: bob.user.id,
      messageIds: [messageId],
      lastReadMessageId: messageId,
    });
  });

  it('delivers broadcast events and read confirmations', async () => {
    const created = await httpJson(server.baseUrl, 'POST', '/api/broadcasts', {
      token: alice.accessToken,
      body: { title: 'Объявление', body: 'Сегодня в 17:00 техобслуживание', userIds: [bob.user.id, carol.user.id] },
    });
    expect(created.status).toBe(201);
    const broadcastId = created.body.broadcast.id;

    const forBob = await socketB.waitFor('broadcast:new', (m) => m.payload.id === broadcastId);
    expect(forBob.payload.title).toBe('Объявление');
    await socketC.waitFor('broadcast:new', (m) => m.payload.id === broadcastId);

    await httpJson(server.baseUrl, 'POST', `/api/broadcasts/${broadcastId}/read`, { token: carol.accessToken });
    const readEvent = await socketA.waitFor('broadcast:read', (m) => m.payload.broadcastId === broadcastId);
    expect(readEvent.payload).toMatchObject({ broadcastId, userId: carol.user.id });
  });

  it('tracks online presence', async () => {
    const dave = await registerUser(env, 'dave', 'Дэйв');
    const socketD = await TestSocket.connect(server.wsUrl, dave.accessToken);
    await socketD.waitFor('hello');

    const online = await socketA.waitFor('presence', (m) => m.payload.userId === dave.user.id && m.payload.online === true);
    expect(online.payload).toEqual({ userId: dave.user.id, online: true });

    await socketD.close();
    const offline = await socketA.waitFor('presence', (m) => m.payload.userId === dave.user.id && m.payload.online === false);
    expect(offline.payload).toEqual({ userId: dave.user.id, online: false });
  });

  it('relays WebRTC signalling between room participants only', async () => {
    const created = await httpJson(server.baseUrl, 'POST', '/api/rooms', {
      token: alice.accessToken,
      body: { name: 'Ежедневный созвон', kind: 'video' },
    });
    expect(created.status).toBe(201);
    const roomId = created.body.room.id;

    // Alice joins an empty room.
    socketA.send({ type: 'room:join', roomId, audio: true, video: true });
    const stateA = await socketA.waitFor('room:state', (m) => m.payload.roomId === roomId);
    expect(stateA.payload.participants).toEqual([]);

    // Bob joins — gets Alice in the state, Alice gets participant_joined.
    socketB.send({ type: 'room:join', roomId, audio: true, video: false });
    const stateB = await socketB.waitFor('room:state', (m) => m.payload.roomId === roomId);
    expect(stateB.payload.participants).toEqual([
      { userId: alice.user.id, login: 'alice', displayName: 'Алиса', audio: true, video: true },
    ]);

    const joined = await socketA.waitFor('room:participant_joined', (m) => m.payload.roomId === roomId);
    expect(joined.payload.participant).toMatchObject({ userId: bob.user.id, audio: true, video: false });

    // Bob sends an SDP offer to Alice.
    const offer = { type: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n' };
    socketB.send({ type: 'rtc:signal', roomId, toUserId: alice.user.id, data: offer });
    const signal = await socketA.waitFor('rtc:signal', (m) => m.payload.roomId === roomId);
    expect(signal.payload).toEqual({ fromUserId: bob.user.id, roomId, data: offer });

    // Carol is not in the room and cannot signal Alice.
    socketC.send({ type: 'rtc:signal', roomId, toUserId: alice.user.id, data: offer });
    const error = await socketC.waitFor('error');
    expect(error.payload.message).toContain('не находится в комнате');

    // REST shows both participants in the room.
    const rooms = await httpJson(server.baseUrl, 'GET', '/api/rooms', { token: carol.accessToken });
    expect(rooms.status).toBe(200);
    const room = rooms.body.rooms.find((r: any) => r.id === roomId);
    expect(room.participants.map((p: any) => p.userId).sort()).toEqual([alice.user.id, bob.user.id].sort());
    expect(rooms.body.iceServers).toEqual([]);

    // Bob leaves — Alice is notified.
    socketB.send({ type: 'room:leave', roomId });
    const left = await socketA.waitFor('room:participant_left', (m) => m.payload.roomId === roomId);
    expect(left.payload.userId).toBe(bob.user.id);

    // Carol cannot close someone else's room; Alice can.
    const carolClose = await httpJson(server.baseUrl, 'POST', `/api/rooms/${roomId}/close`, { token: carol.accessToken });
    expect(carolClose.status).toBe(403);

    const closed = await httpJson(server.baseUrl, 'POST', `/api/rooms/${roomId}/close`, { token: alice.accessToken });
    expect(closed.status).toBe(204);
    const closedEvent = await socketA.waitFor('room:closed', (m) => m.payload.roomId === roomId);
    expect(closedEvent.payload.roomId).toBe(roomId);

    // After closing, joining fails with an error message.
    socketC.send({ type: 'room:join', roomId, audio: true, video: false });
    const joinError = await socketC.waitFor('error', (m) => m.payload.message.includes('закрыта'));
    expect(joinError.payload.message).toContain('закрыта');
  });

  it('broadcasts kanban and forum change notifications to every connected user', async () => {
    const card = await httpJson(server.baseUrl, 'POST', '/api/kanban/cards', {
      token: alice.accessToken,
      body: { columnId: 1, title: 'Задача из теста' },
    });
    expect(card.status).toBe(201);
    await socketC.waitFor('kanban:changed');

    const topic = await httpJson(server.baseUrl, 'POST', '/api/forum/topics', {
      token: bob.accessToken,
      body: { title: 'Тема', body: 'Текст темы' },
    });
    expect(topic.status).toBe(201);
    await socketA.waitFor('forum:changed');
  });
});
