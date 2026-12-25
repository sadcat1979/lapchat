import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppError } from '../../src/lib/errors.js';
import { verifyPassword } from '../../src/lib/password.js';
import { createTestEnv, type TestEnv } from '../helpers.js';

async function expectStatus(promise: Promise<unknown>, status: number): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).status).toBe(status);
    return error as AppError;
  }
  throw new Error(`Expected AppError with status ${status}`);
}

describe('AuthService (unit)', () => {
  let env: TestEnv;

  beforeEach(async () => {
    env = await createTestEnv();
  });

  afterEach(async () => {
    await env.close();
  });

  it('registers a user with a hashed password and the "user" role', async () => {
    const result = await env.ctx.services.auth.register({
      login: 'ivanov',
      password: 'super-secret-1',
      displayName: 'Иван Иванов',
    });

    expect(result.user.login).toBe('ivanov');
    expect(result.user.displayName).toBe('Иван Иванов');
    expect(result.user.role).toBe('user');
    expect(result.accessToken).toBeTruthy();
    expect(result.refreshToken).toBeTruthy();

    const row = env.ctx.db.get<{ password_hash: string }>('SELECT password_hash FROM users WHERE login = ?', 'ivanov');
    expect(row?.password_hash).toBeTruthy();
    expect(row?.password_hash).not.toContain('super-secret-1');
    expect(row?.password_hash.startsWith('scrypt$')).toBe(true);
    expect(verifyPassword('super-secret-1', row?.password_hash)).toBe(true);
    expect(verifyPassword('wrong-password', row?.password_hash)).toBe(false);

    const refreshRow = env.ctx.db.get<{ token_hash: string }>('SELECT token_hash FROM refresh_tokens LIMIT 1');
    expect(refreshRow?.token_hash).not.toBe(result.refreshToken);
  });

  it('rejects invalid logins, weak passwords and duplicate logins', async () => {
    await expectStatus(
      env.ctx.services.auth.register({ login: 'ab', password: 'password123', displayName: 'A' }),
      400,
    );
    await expectStatus(
      env.ctx.services.auth.register({ login: 'valid_login', password: 'short', displayName: 'A' }),
      400,
    );
    await expectStatus(
      env.ctx.services.auth.register({ login: 'valid_login', password: 'password123', displayName: '  ' }),
      400,
    );

    await env.ctx.services.auth.register({ login: 'ivanov', password: 'password123', displayName: 'Иван' });
    await expectStatus(
      env.ctx.services.auth.register({ login: 'IVANOV', password: 'password123', displayName: 'Другой Иван' }),
      409,
    );
  });

  it('logs in with valid credentials and rejects wrong ones', async () => {
    await env.ctx.services.auth.register({ login: 'petrov', password: 'password123', displayName: 'Пётр' });

    const ok = await env.ctx.services.auth.login({ login: 'petrov', password: 'password123' }, '10.0.0.1');
    expect(ok.user.login).toBe('petrov');
    expect(ok.accessToken).toBeTruthy();

    // Login is case-insensitive.
    const okUpper = await env.ctx.services.auth.login({ login: 'PETROV', password: 'password123' });
    expect(okUpper.user.login).toBe('petrov');

    await expectStatus(env.ctx.services.auth.login({ login: 'petrov', password: 'wrong' }), 401);
    await expectStatus(env.ctx.services.auth.login({ login: 'nobody', password: 'password123' }), 401);

    const failed = env.ctx.services.audit.list({ action: 'auth.login_failed' });
    expect(failed.total).toBeGreaterThanOrEqual(2);
  });

  it('rejects login of a deactivated user', async () => {
    const registered = await env.ctx.services.auth.register({
      login: 'blocked',
      password: 'password123',
      displayName: 'Блокированный',
    });
    env.ctx.services.users.adminUpdate(registered.user.id, { isActive: false }, 1);

    const error = await expectStatus(env.ctx.services.auth.login({ login: 'blocked', password: 'password123' }), 401);
    expect(error.message).toContain('деактивирована');
  });

  it('rotates refresh tokens and invalidates the old one', async () => {
    const registered = await env.ctx.services.auth.register({
      login: 'rotator',
      password: 'password123',
      displayName: 'Ротатор',
    });

    const refreshed = env.ctx.services.auth.refresh(registered.refreshToken);
    expect(refreshed.refreshToken).not.toBe(registered.refreshToken);
    expect(refreshed.user.id).toBe(registered.user.id);

    // Reusing the old token is treated as token theft and revokes all sessions.
    await expectStatus(Promise.resolve().then(() => env.ctx.services.auth.refresh(registered.refreshToken)), 401);
    await expectStatus(Promise.resolve().then(() => env.ctx.services.auth.refresh(refreshed.refreshToken)), 401);
  });

  it('logs out by revoking the refresh token', async () => {
    const registered = await env.ctx.services.auth.register({
      login: 'leaver',
      password: 'password123',
      displayName: 'Уходящий',
    });

    env.ctx.services.auth.logout(registered.refreshToken);
    await expectStatus(Promise.resolve().then(() => env.ctx.services.auth.refresh(registered.refreshToken)), 401);
  });

  it('exposes provider information with LDAP disabled by default', () => {
    expect(env.ctx.services.auth.getProviders()).toEqual({ local: true, ldap: { enabled: false } });
  });
});
