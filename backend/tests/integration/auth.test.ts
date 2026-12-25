import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestEnv, type TestEnv } from '../helpers.js';

describe('Auth & access control API (integration)', () => {
  let env: TestEnv;

  beforeEach(async () => {
    env = await createTestEnv();
  });

  afterEach(async () => {
    await env.close();
  });

  it('GET /api/health is public', async () => {
    const res = await request(env.app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('registers, logs in, refreshes and logs out', async () => {
    const register = await request(env.app)
      .post('/api/auth/register')
      .send({ login: 'sidorov', password: 'password123', displayName: 'Сидоров' });
    expect(register.status).toBe(201);
    expect(register.body.user).toMatchObject({ login: 'sidorov', displayName: 'Сидоров', role: 'user' });
    expect(register.body.accessToken).toBeTruthy();
    expect(register.body.refreshToken).toBeTruthy();
    expect(JSON.stringify(register.body)).not.toContain('password_hash');

    const duplicate = await request(env.app)
      .post('/api/auth/register')
      .send({ login: 'sidorov', password: 'password123', displayName: 'Другой' });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe('CONFLICT');

    const badLogin = await request(env.app)
      .post('/api/auth/login')
      .send({ login: 'sidorov', password: 'nope' });
    expect(badLogin.status).toBe(401);

    const login = await request(env.app)
      .post('/api/auth/login')
      .send({ login: 'sidorov', password: 'password123' });
    expect(login.status).toBe(200);
    expect(login.body.accessToken).toBeTruthy();

    const me = await request(env.app).get('/api/me').set('Authorization', `Bearer ${login.body.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body.user.login).toBe('sidorov');

    const refreshed = await request(env.app)
      .post('/api/auth/refresh')
      .send({ refreshToken: login.body.refreshToken });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.refreshToken).not.toBe(login.body.refreshToken);

    const oldRefresh = await request(env.app)
      .post('/api/auth/refresh')
      .send({ refreshToken: login.body.refreshToken });
    expect(oldRefresh.status).toBe(401);

    const logout = await request(env.app)
      .post('/api/auth/logout')
      .send({ refreshToken: refreshed.body.refreshToken });
    expect(logout.status).toBe(204);

    const afterLogout = await request(env.app)
      .post('/api/auth/refresh')
      .send({ refreshToken: refreshed.body.refreshToken });
    expect(afterLogout.status).toBe(401);
  });

  it('validates registration payloads', async () => {
    const shortPassword = await request(env.app)
      .post('/api/auth/register')
      .send({ login: 'valid_login', password: '123', displayName: 'Иван' });
    expect(shortPassword.status).toBe(400);
    expect(shortPassword.body.error.message).toContain('Пароль');

    const badLogin = await request(env.app)
      .post('/api/auth/register')
      .send({ login: 'иван', password: 'password123', displayName: 'Иван' });
    expect(badLogin.status).toBe(400);

    const missing = await request(env.app).post('/api/auth/register').send({ login: 'valid_login' });
    expect(missing.status).toBe(400);
  });

  it('protects every API route with authentication', async () => {
    const protectedRoutes: Array<[string, string]> = [
      ['get', '/api/me'],
      ['get', '/api/contacts/tree'],
      ['get', '/api/users'],
      ['get', '/api/chats'],
      ['get', '/api/chats/1/messages'],
      ['post', '/api/chats/1/messages'],
      ['get', '/api/files/1/download'],
      ['get', '/api/broadcasts/inbox'],
      ['get', '/api/kanban/board'],
      ['get', '/api/forum/topics'],
      ['get', '/api/rooms'],
      ['get', '/api/admin/users'],
      ['get', '/api/admin/audit'],
    ];

    for (const [method, url] of protectedRoutes) {
      const res = await (request(env.app) as any)[method](url);
      expect(res.status, `${method.toUpperCase()} ${url} without token`).toBe(401);
    }

    const garbageToken = await request(env.app).get('/api/me').set('Authorization', 'Bearer not-a-jwt');
    expect(garbageToken.status).toBe(401);
  });

  it('restricts admin routes to administrators', async () => {
    const adminLogin = await request(env.app)
      .post('/api/auth/login')
      .send({ login: 'admin', password: 'admin12345' });
    expect(adminLogin.status).toBe(200);
    expect(adminLogin.body.user.role).toBe('admin');

    const adminUsers = await request(env.app)
      .get('/api/admin/users')
      .set('Authorization', `Bearer ${adminLogin.body.accessToken}`);
    expect(adminUsers.status).toBe(200);
    expect(adminUsers.body.users.map((u: any) => u.login)).toContain('admin');

    const userRegister = await request(env.app)
      .post('/api/auth/register')
      .send({ login: 'plainuser', password: 'password123', displayName: 'Обычный' });

    const forbidden = await request(env.app)
      .get('/api/admin/users')
      .set('Authorization', `Bearer ${userRegister.body.accessToken}`);
    expect(forbidden.status).toBe(403);

    const forbiddenAudit = await request(env.app)
      .get('/api/admin/audit')
      .set('Authorization', `Bearer ${userRegister.body.accessToken}`);
    expect(forbiddenAudit.status).toBe(403);

    // A regular user still cannot escalate privileges via registration payload.
    const escalation = await request(env.app)
      .post('/api/auth/register')
      .send({ login: 'sneaky', password: 'password123', displayName: 'Хитрый', role: 'admin' });
    expect(escalation.status).toBe(201);
    expect(escalation.body.user.role).toBe('user');
  });

  it('returns the contacts tree with company, departments and employees', async () => {
    const adminLogin = await request(env.app)
      .post('/api/auth/login')
      .send({ login: 'admin', password: 'admin12345' });
    const adminToken = adminLogin.body.accessToken;

    const dept = await request(env.app)
      .post('/api/admin/departments')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Разработка' });
    expect(dept.status).toBe(201);

    const subDept = await request(env.app)
      .post('/api/admin/departments')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Backend', parentId: dept.body.department.id });
    expect(subDept.status).toBe(201);

    await request(env.app)
      .post('/api/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ login: 'dev1', password: 'password123', displayName: 'Разработчик', departmentId: subDept.body.department.id });

    const register = await request(env.app)
      .post('/api/auth/register')
      .send({ login: 'nodept', password: 'password123', displayName: 'Без отдела' });

    const tree = await request(env.app)
      .get('/api/contacts/tree')
      .set('Authorization', `Bearer ${register.body.accessToken}`);
    expect(tree.status).toBe(200);
    expect(tree.body.company.name).toBe('Тестовая компания');
    expect(tree.body.departments).toHaveLength(1);
    expect(tree.body.departments[0].name).toBe('Разработка');
    expect(tree.body.departments[0].departments[0].name).toBe('Backend');
    expect(tree.body.departments[0].departments[0].employees[0].login).toBe('dev1');
    expect(tree.body.employees.map((e: any) => e.login)).toContain('nodept');
  });
});
