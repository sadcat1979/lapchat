import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestEnv, type TestEnv } from '../helpers.js';

interface TestUser {
  id: number;
  login: string;
  token: string;
  refreshToken: string;
}

function binaryParser(res: any, callback: (err: Error | null, body: Buffer) => void): void {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
}

async function registerViaApi(env: TestEnv, login: string, displayName: string): Promise<TestUser> {
  const res = await request(env.app)
    .post('/api/auth/register')
    .send({ login, password: 'password123', displayName });
  expect(res.status).toBe(201);
  return { id: res.body.user.id, login, token: res.body.accessToken, refreshToken: res.body.refreshToken };
}

describe('Corporate messenger API (integration)', () => {
  let env: TestEnv;
  let alice: TestUser;
  let bob: TestUser;
  let carol: TestUser;
  let adminToken: string;

  beforeEach(async () => {
    env = await createTestEnv();
    alice = await registerViaApi(env, 'alice', 'Алиса');
    bob = await registerViaApi(env, 'bob', 'Боб');
    carol = await registerViaApi(env, 'carol', 'Каролина');
    const adminLogin = await request(env.app).post('/api/auth/login').send({ login: 'admin', password: 'admin12345' });
    adminToken = adminLogin.body.accessToken;
  });

  afterEach(async () => {
    await env.close();
  });

  it('two users exchange a private message with read status', async () => {
    const direct = await request(env.app)
      .post('/api/chats/direct')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ userId: bob.id });
    expect(direct.status).toBe(200);
    const chatId = direct.body.chat.id;
    expect(direct.body.chat.type).toBe('direct');

    const sent = await request(env.app)
      .post(`/api/chats/${chatId}/messages`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ body: 'Привет, Боб! Как дела?' });
    expect(sent.status).toBe(201);
    expect(sent.body.message.body).toBe('Привет, Боб! Как дела?');

    const bobChats = await request(env.app).get('/api/chats').set('Authorization', `Bearer ${bob.token}`);
    expect(bobChats.status).toBe(200);
    expect(bobChats.body.chats).toHaveLength(1);
    expect(bobChats.body.chats[0].unreadCount).toBe(1);
    expect(bobChats.body.chats[0].lastMessage.body).toBe('Привет, Боб! Как дела?');

    const history = await request(env.app)
      .get(`/api/chats/${chatId}/messages`)
      .set('Authorization', `Bearer ${bob.token}`);
    expect(history.status).toBe(200);
    expect(history.body.messages).toHaveLength(1);
    expect(history.body.messages[0].readBy).toEqual([]);

    const read = await request(env.app)
      .post(`/api/chats/${chatId}/read`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ messageId: history.body.messages[0].id });
    expect(read.status).toBe(200);
    expect(read.body.lastReadMessageId).toBe(history.body.messages[0].id);

    const aliceHistory = await request(env.app)
      .get(`/api/chats/${chatId}/messages`)
      .set('Authorization', `Bearer ${alice.token}`);
    expect(aliceHistory.body.messages[0].readBy).toHaveLength(1);
    expect(aliceHistory.body.messages[0].readBy[0].userId).toBe(bob.id);

    const bobChatsAfter = await request(env.app).get('/api/chats').set('Authorization', `Bearer ${bob.token}`);
    expect(bobChatsAfter.body.chats[0].unreadCount).toBe(0);
  });

  it('a stranger cannot read messages or post into a foreign chat', async () => {
    const direct = await request(env.app)
      .post('/api/chats/direct')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ userId: bob.id });
    const chatId = direct.body.chat.id;
    const sent = await request(env.app)
      .post(`/api/chats/${chatId}/messages`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ body: 'Личное сообщение' });

    const asCarol = { Authorization: `Bearer ${carol.token}` };

    const readChat = await request(env.app).get(`/api/chats/${chatId}`).set(asCarol);
    expect(readChat.status).toBe(403);

    const readHistory = await request(env.app).get(`/api/chats/${chatId}/messages`).set(asCarol);
    expect(readHistory.status).toBe(403);

    const write = await request(env.app)
      .post(`/api/chats/${chatId}/messages`)
      .set(asCarol)
      .send({ body: 'Взлом' });
    expect(write.status).toBe(403);

    const markRead = await request(env.app)
      .post(`/api/chats/${chatId}/read`)
      .set(asCarol)
      .send({ messageId: sent.body.message.id });
    expect(markRead.status).toBe(403);

    const addMember = await request(env.app)
      .post(`/api/chats/${chatId}/members`)
      .set(asCarol)
      .send({ userIds: [carol.id] });
    expect(addMember.status).toBe(403);

    const carolChats = await request(env.app).get('/api/chats').set(asCarol);
    expect(carolChats.body.chats).toHaveLength(0);
  });

  it('creates a group conference, invites participants and shares messages', async () => {
    const group = await request(env.app)
      .post('/api/chats/group')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ title: 'Планёрка', memberIds: [bob.id] });
    expect(group.status).toBe(201);
    const chatId = group.body.chat.id;
    expect(group.body.chat.members).toHaveLength(2);

    const invite = await request(env.app)
      .post(`/api/chats/${chatId}/members`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ userIds: [carol.id] });
    expect(invite.status).toBe(200);
    expect(invite.body.chat.members).toHaveLength(3);

    for (const user of [alice, bob, carol]) {
      const res = await request(env.app)
        .post(`/api/chats/${chatId}/messages`)
        .set('Authorization', `Bearer ${user.token}`)
        .send({ body: `Сообщение от ${user.login}` });
      expect(res.status).toBe(201);
    }

    for (const user of [alice, bob, carol]) {
      const history = await request(env.app)
        .get(`/api/chats/${chatId}/messages`)
        .set('Authorization', `Bearer ${user.token}`);
      expect(history.status).toBe(200);
      expect(history.body.messages.map((m: any) => m.body)).toEqual([
        'Сообщение от alice',
        'Сообщение от bob',
        'Сообщение от carol',
      ]);
    }

    // Only the owner can remove other members.
    const bobRemoves = await request(env.app)
      .delete(`/api/chats/${chatId}/members/${carol.id}`)
      .set('Authorization', `Bearer ${bob.token}`);
    expect(bobRemoves.status).toBe(403);

    const aliceRemoves = await request(env.app)
      .delete(`/api/chats/${chatId}/members/${carol.id}`)
      .set('Authorization', `Bearer ${alice.token}`);
    expect(aliceRemoves.status).toBe(204);

    const carolAfter = await request(env.app)
      .get(`/api/chats/${chatId}/messages`)
      .set('Authorization', `Bearer ${carol.token}`);
    expect(carolAfter.status).toBe(403);
  });

  it('uploads a file into a chat and lets another member download it', async () => {
    const direct = await request(env.app)
      .post('/api/chats/direct')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ userId: bob.id });
    const chatId = direct.body.chat.id;
    const fileContent = Buffer.from('Содержимое отчёта: 42');

    const upload = await request(env.app)
      .post(`/api/chats/${chatId}/files`)
      .set('Authorization', `Bearer ${alice.token}`)
      .field('caption', 'Отчёт во вложении')
      .attach('file', fileContent, { filename: 'отчёт.txt', contentType: 'text/plain' });
    expect(upload.status).toBe(201);
    expect(upload.body.message.kind).toBe('file');
    expect(upload.body.message.body).toBe('Отчёт во вложении');
    expect(upload.body.message.file).toMatchObject({ name: 'отчёт.txt', mimeType: 'text/plain', size: fileContent.length });
    const fileId = upload.body.message.file.id;

    // The message appears in history with the attachment.
    const history = await request(env.app)
      .get(`/api/chats/${chatId}/messages`)
      .set('Authorization', `Bearer ${bob.token}`);
    expect(history.body.messages[0].file.name).toBe('отчёт.txt');

    // Bob downloads the file.
    const download = await request(env.app)
      .get(`/api/files/${fileId}/download`)
      .set('Authorization', `Bearer ${bob.token}`)
      .buffer(true)
      .parse(binaryParser);
    expect(download.status).toBe(200);
    expect(download.headers['content-disposition']).toContain('attachment');
    expect(download.headers['content-disposition']).toContain(encodeURIComponent('отчёт.txt'));
    expect(Buffer.compare(download.body as Buffer, fileContent)).toBe(0);

    // Carol is not a member — access denied.
    const carolDownload = await request(env.app)
      .get(`/api/files/${fileId}/download`)
      .set('Authorization', `Bearer ${carol.token}`);
    expect(carolDownload.status).toBe(403);

    const carolMeta = await request(env.app)
      .get(`/api/files/${fileId}`)
      .set('Authorization', `Bearer ${carol.token}`);
    expect(carolMeta.status).toBe(403);

    const carolUpload = await request(env.app)
      .post(`/api/chats/${chatId}/files`)
      .set('Authorization', `Bearer ${carol.token}`)
      .attach('file', Buffer.from('взлом'), { filename: 'evil.txt', contentType: 'text/plain' });
    expect(carolUpload.status).toBe(403);

    // Unauthenticated download is rejected.
    const anonDownload = await request(env.app).get(`/api/files/${fileId}/download`);
    expect(anonDownload.status).toBe(401);

    // Audit log recorded upload and downloads.
    const actions = env.ctx.services.audit.list({ action: 'file.' }).entries.map((e) => e.action);
    expect(actions).toContain('file.upload');
    expect(actions).toContain('file.download');
    const downloads = env.ctx.services.audit.list({ action: 'file.download' });
    expect(downloads.total).toBe(1);
    expect(downloads.entries[0].userId).toBe(bob.id);
  });

  it('rejects a file upload without a file field', async () => {
    const direct = await request(env.app)
      .post('/api/chats/direct')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ userId: bob.id });

    const upload = await request(env.app)
      .post(`/api/chats/${direct.body.chat.id}/files`)
      .set('Authorization', `Bearer ${alice.token}`)
      .field('caption', 'Без файла');
    expect(upload.status).toBe(400);
  });

  it('sends broadcasts and tracks read confirmations', async () => {
    const create = await request(env.app)
      .post('/api/broadcasts')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'Важно', body: 'Завтра общее собрание в 10:00', userIds: [alice.id, bob.id] });
    expect(create.status).toBe(201);
    const broadcastId = create.body.broadcast.id;
    expect(create.body.broadcast.recipients).toHaveLength(2);
    expect(create.body.broadcast.readCount).toBe(0);

    const aliceInbox = await request(env.app).get('/api/broadcasts/inbox').set('Authorization', `Bearer ${alice.token}`);
    expect(aliceInbox.status).toBe(200);
    expect(aliceInbox.body.broadcasts).toHaveLength(1);
    expect(aliceInbox.body.broadcasts[0]).toMatchObject({ title: 'Важно', readAt: null, authorName: 'Администратор' });

    // Carol is not a recipient.
    const carolInbox = await request(env.app).get('/api/broadcasts/inbox').set('Authorization', `Bearer ${carol.token}`);
    expect(carolInbox.body.broadcasts).toHaveLength(0);
    const carolDetails = await request(env.app).get(`/api/broadcasts/${broadcastId}`).set('Authorization', `Bearer ${carol.token}`);
    expect(carolDetails.status).toBe(403);
    const carolRead = await request(env.app).post(`/api/broadcasts/${broadcastId}/read`).set('Authorization', `Bearer ${carol.token}`);
    expect(carolRead.status).toBe(403);

    const aliceRead = await request(env.app).post(`/api/broadcasts/${broadcastId}/read`).set('Authorization', `Bearer ${alice.token}`);
    expect(aliceRead.status).toBe(200);
    expect(aliceRead.body.readAt).toBeTruthy();

    const sent = await request(env.app).get('/api/broadcasts/sent').set('Authorization', `Bearer ${adminToken}`);
    expect(sent.body.broadcasts[0]).toMatchObject({ id: broadcastId, totalRecipients: 2, readCount: 1 });

    const details = await request(env.app).get(`/api/broadcasts/${broadcastId}`).set('Authorization', `Bearer ${adminToken}`);
    expect(details.body.broadcast.readCount).toBe(1);
    expect(details.body.broadcast.recipients.find((r: any) => r.userId === alice.id).readAt).toBeTruthy();
    expect(details.body.broadcast.recipients.find((r: any) => r.userId === bob.id).readAt).toBeNull();

    const empty = await request(env.app)
      .post('/api/broadcasts')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'Пусто', body: 'Некому', userIds: [] });
    expect(empty.status).toBe(400);
  });

  it('manages kanban columns and cards with moves', async () => {
    const board = await request(env.app).get('/api/kanban/board').set('Authorization', `Bearer ${alice.token}`);
    expect(board.status).toBe(200);
    expect(board.body.columns.map((c: any) => c.title)).toEqual(['Нужно сделать', 'В работе', 'Готово']);
    const [todo, inProgress] = board.body.columns;

    const card = await request(env.app)
      .post('/api/kanban/cards')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ columnId: todo.id, title: 'Написать документацию', description: 'README для MVP', assigneeId: bob.id });
    expect(card.status).toBe(201);
    expect(card.body.card.assignee).toMatchObject({ id: bob.id, displayName: 'Боб' });

    const secondCard = await request(env.app)
      .post('/api/kanban/cards')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ columnId: todo.id, title: 'Вторая задача' });
    expect(secondCard.status).toBe(201);

    const moved = await request(env.app)
      .patch(`/api/kanban/cards/${card.body.card.id}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ columnId: inProgress.id });
    expect(moved.status).toBe(200);
    expect(moved.body.card.columnId).toBe(inProgress.id);
    expect(moved.body.card.position).toBe(0);

    const updated = await request(env.app)
      .patch(`/api/kanban/cards/${card.body.card.id}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ title: 'Написать README', assigneeId: null });
    expect(updated.body.card.title).toBe('Написать README');
    expect(updated.body.card.assignee).toBeNull();

    const afterMove = await request(env.app).get('/api/kanban/board').set('Authorization', `Bearer ${alice.token}`);
    expect(afterMove.body.columns.find((c: any) => c.id === todo.id).cards).toHaveLength(1);
    expect(afterMove.body.columns.find((c: any) => c.id === inProgress.id).cards).toHaveLength(1);

    const column = await request(env.app)
      .post('/api/kanban/columns')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ title: 'Проверка' });
    expect(column.status).toBe(201);

    const removed = await request(env.app)
      .delete(`/api/kanban/cards/${secondCard.body.card.id}`)
      .set('Authorization', `Bearer ${alice.token}`);
    expect(removed.status).toBe(204);

    const missing = await request(env.app)
      .patch('/api/kanban/cards/99999')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ title: 'Нет такой' });
    expect(missing.status).toBe(404);
  });

  it('supports forum topics, replies and ownership checks', async () => {
    const topic = await request(env.app)
      .post('/api/forum/topics')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ title: 'Как настроить VPN?', body: 'Подскажите инструкцию для удалённой работы.' });
    expect(topic.status).toBe(201);
    const topicId = topic.body.topic.id;

    const reply = await request(env.app)
      .post(`/api/forum/topics/${topicId}/posts`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ body: 'Инструкция лежит в базе знаний, раздел 3.' });
    expect(reply.status).toBe(201);
    expect(reply.body.post.authorName).toBe('Боб');

    const details = await request(env.app).get(`/api/forum/topics/${topicId}`).set('Authorization', `Bearer ${carol.token}`);
    expect(details.status).toBe(200);
    expect(details.body.topic.posts).toHaveLength(1);
    expect(details.body.topic.posts[0].body).toContain('базе знаний');

    const list = await request(env.app).get('/api/forum/topics').set('Authorization', `Bearer ${carol.token}`);
    expect(list.body.topics[0]).toMatchObject({ id: topicId, postsCount: 1, authorName: 'Алиса' });

    // Carol cannot delete someone else's post or topic.
    const carolDeletesPost = await request(env.app)
      .delete(`/api/forum/posts/${reply.body.post.id}`)
      .set('Authorization', `Bearer ${carol.token}`);
    expect(carolDeletesPost.status).toBe(403);
    const carolDeletesTopic = await request(env.app)
      .delete(`/api/forum/topics/${topicId}`)
      .set('Authorization', `Bearer ${carol.token}`);
    expect(carolDeletesTopic.status).toBe(403);

    // Bob can delete his own post.
    const bobDeletesPost = await request(env.app)
      .delete(`/api/forum/posts/${reply.body.post.id}`)
      .set('Authorization', `Bearer ${bob.token}`);
    expect(bobDeletesPost.status).toBe(204);

    // Admin can delete any topic.
    const adminDeletes = await request(env.app)
      .delete(`/api/forum/topics/${topicId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminDeletes.status).toBe(204);

    const afterDelete = await request(env.app).get(`/api/forum/topics/${topicId}`).set('Authorization', `Bearer ${alice.token}`);
    expect(afterDelete.status).toBe(404);
  });

  it('lets an administrator manage users, departments and inspect audit logs', async () => {
    const createdDept = await request(env.app)
      .post('/api/admin/departments')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Продажи' });
    expect(createdDept.status).toBe(201);
    const deptId = createdDept.body.department.id;

    const createdUser = await request(env.app)
      .post('/api/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ login: 'manager', password: 'password123', displayName: 'Менеджер', departmentId: deptId });
    expect(createdUser.status).toBe(201);
    expect(createdUser.body.user.departmentName).toBe('Продажи');

    const users = await request(env.app).get('/api/admin/users').set('Authorization', `Bearer ${adminToken}`);
    expect(users.body.users.map((u: any) => u.login)).toEqual(expect.arrayContaining(['admin', 'alice', 'bob', 'carol', 'manager']));

    const updated = await request(env.app)
      .patch(`/api/admin/users/${createdUser.body.user.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'admin', departmentId: null });
    expect(updated.status).toBe(200);
    expect(updated.body.user.role).toBe('admin');
    expect(updated.body.user.departmentId).toBeNull();

    const deactivated = await request(env.app)
      .patch(`/api/admin/users/${bob.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false });
    expect(deactivated.status).toBe(200);
    expect(deactivated.body.user.isActive).toBe(false);

    // Deactivated user cannot use an existing access token anymore.
    const bobMe = await request(env.app).get('/api/me').set('Authorization', `Bearer ${bob.token}`);
    expect(bobMe.status).toBe(401);

    // Admin cannot lock themselves out.
    const adminRow = users.body.users.find((u: any) => u.login === 'admin');
    const selfDeactivate = await request(env.app)
      .patch(`/api/admin/users/${adminRow.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false });
    expect(selfDeactivate.status).toBe(400);

    const stats = await request(env.app).get('/api/admin/stats').set('Authorization', `Bearer ${adminToken}`);
    expect(stats.status).toBe(200);
    expect(stats.body.stats.users).toBeGreaterThanOrEqual(5);

    const audit = await request(env.app).get('/api/admin/audit?limit=200').set('Authorization', `Bearer ${adminToken}`);
    expect(audit.status).toBe(200);
    const actions = audit.body.entries.map((e: any) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['auth.register', 'auth.login', 'admin.user_create', 'admin.user_update', 'admin.department_create']));

    const filtered = await request(env.app).get('/api/admin/audit?action=admin.user_create').set('Authorization', `Bearer ${adminToken}`);
    expect(filtered.body.entries.every((e: any) => e.action === 'admin.user_create')).toBe(true);

    // Department deletion detaches users instead of deleting them.
    const deletedDept = await request(env.app)
      .delete(`/api/admin/departments/${deptId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(deletedDept.status).toBe(204);
  });

  it('updates the company name and exposes it in the contacts tree', async () => {
    const res = await request(env.app)
      .patch('/api/admin/company')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'ООО «Ромашка»' });
    expect(res.status).toBe(200);
    expect(res.body.company.name).toBe('ООО «Ромашка»');

    const tree = await request(env.app).get('/api/contacts/tree').set('Authorization', `Bearer ${alice.token}`);
    expect(tree.body.company.name).toBe('ООО «Ромашка»');
  });
});
