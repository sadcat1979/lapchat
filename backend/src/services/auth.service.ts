import type { Config } from '../config.js';
import type { Db } from '../db/connection.js';
import type { AuthResult, AuthTokens, PublicUser, UserRow } from '../domain.js';
import { badRequest, conflict, unauthorized } from '../lib/errors.js';
import { generateRefreshToken, hashRefreshToken, signAccessToken } from '../lib/jwt.js';
import { hashPassword, verifyPassword } from '../lib/password.js';
import type { AuditService } from './audit.service.js';
import type { LdapProvider } from './ldap.js';
import {
  UsersService,
  toPublicUser,
  validateDisplayName,
  validateLogin,
  validatePassword,
} from './users.service.js';

export interface RegisterInput {
  login: string;
  password: string;
  displayName: string;
  departmentId?: number | null;
}

export interface LoginInput {
  login: string;
  password: string;
}

interface RefreshTokenRow {
  id: number;
  user_id: number;
  expires_at: string;
  revoked_at: string | null;
}

export class AuthService {
  constructor(
    private readonly db: Db,
    private readonly users: UsersService,
    private readonly audit: AuditService,
    private readonly config: Config,
    private readonly ldap: LdapProvider,
  ) {}

  async register(input: RegisterInput, ip?: string | null): Promise<AuthResult> {
    const login = validateLogin(input.login);
    const displayName = validateDisplayName(input.displayName);
    const password = validatePassword(input.password);
    const departmentId = input.departmentId ?? null;

    if (this.users.getRowByLogin(login)) throw conflict('Пользователь с таким логином уже существует');
    if (departmentId !== null) {
      const dept = this.db.get<{ id: number }>('SELECT id FROM departments WHERE id = ?', departmentId);
      if (!dept) throw badRequest('Указанный отдел не существует');
    }

    const now = new Date().toISOString();
    const result = this.db.run(
      `INSERT INTO users (login, display_name, password_hash, role, department_id, auth_source, is_active, created_at)
       VALUES (?, ?, ?, 'user', ?, 'local', 1, ?)`,
      login,
      displayName,
      hashPassword(password),
      departmentId,
      now,
    );

    const row = this.users.getRowById(result.lastInsertRowid)!;
    this.audit.log(row.id, 'auth.register', { login: row.login }, ip);
    const tokens = this.issueTokens(row);
    return { ...tokens, user: toPublicUser(row) };
  }

  async login(input: LoginInput, ip?: string | null): Promise<AuthResult> {
    const login = input.login.trim();
    const row = this.users.getRowByLogin(login);

    if (!row) {
      // Just-in-time LDAP provisioning (only when a real LDAP provider is wired in).
      if (this.ldap.enabled) {
        const ldapUser = await this.ldap.authenticate(login, input.password);
        if (ldapUser) {
          const created = this.createLdapUser(ldapUser.login, ldapUser.displayName);
          this.audit.log(created.id, 'auth.login', { login: created.login, source: 'ldap' }, ip);
          const tokens = this.issueTokens(created);
          return { ...tokens, user: toPublicUser(created) };
        }
      }
      this.audit.log(null, 'auth.login_failed', { login }, ip);
      throw unauthorized('Неверный логин или пароль');
    }

    if (row.is_active !== 1) {
      this.audit.log(row.id, 'auth.login_failed', { login, reason: 'inactive' }, ip);
      throw unauthorized('Учётная запись деактивирована');
    }

    let authenticated = false;
    if (row.auth_source === 'ldap') {
      const ldapUser = await this.ldap.authenticate(row.login, input.password);
      authenticated = Boolean(ldapUser);
      if (ldapUser && ldapUser.displayName && ldapUser.displayName !== row.display_name) {
        this.db.run('UPDATE users SET display_name = ? WHERE id = ?', ldapUser.displayName, row.id);
        row.display_name = ldapUser.displayName;
      }
    } else {
      authenticated = verifyPassword(input.password, row.password_hash);
    }

    if (!authenticated) {
      this.audit.log(row.id, 'auth.login_failed', { login }, ip);
      throw unauthorized('Неверный логин или пароль');
    }

    const now = new Date().toISOString();
    this.db.run('UPDATE users SET last_seen_at = ? WHERE id = ?', now, row.id);
    row.last_seen_at = now;
    this.audit.log(row.id, 'auth.login', { login: row.login }, ip);
    const tokens = this.issueTokens(row);
    return { ...tokens, user: toPublicUser(row) };
  }

  refresh(refreshToken: string): AuthResult {
    const hash = hashRefreshToken(refreshToken);
    const now = new Date().toISOString();
    const tokenRow = this.db.get<RefreshTokenRow>('SELECT * FROM refresh_tokens WHERE token_hash = ?', hash);

    if (!tokenRow) throw unauthorized('Сессия недействительна, войдите заново');

    if (tokenRow.revoked_at) {
      // Token reuse detected — revoke every active session of the user.
      this.db.run('UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', now, tokenRow.user_id);
      throw unauthorized('Сессия недействительна, войдите заново');
    }

    if (tokenRow.expires_at <= now) throw unauthorized('Сессия истекла, войдите заново');

    const userRow = this.users.getRowById(tokenRow.user_id);
    if (!userRow || userRow.is_active !== 1) throw unauthorized('Учётная запись недоступна');

    this.db.run('UPDATE refresh_tokens SET revoked_at = ? WHERE id = ?', now, tokenRow.id);
    const tokens = this.issueTokens(userRow);
    return { ...tokens, user: toPublicUser(userRow) };
  }

  logout(refreshToken: string): void {
    const hash = hashRefreshToken(refreshToken);
    this.db.run(
      'UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL',
      new Date().toISOString(),
      hash,
    );
  }

  getProviders(): { local: boolean; ldap: { enabled: boolean } } {
    return { local: true, ldap: { enabled: this.ldap.enabled } };
  }

  private createLdapUser(login: string, displayName: string): UserRow {
    const normalizedLogin = validateLogin(login);
    const now = new Date().toISOString();
    const result = this.db.run(
      `INSERT INTO users (login, display_name, password_hash, role, department_id, auth_source, is_active, created_at)
       VALUES (?, ?, NULL, 'user', NULL, 'ldap', 1, ?)`,
      normalizedLogin,
      displayName.slice(0, 64) || normalizedLogin,
      now,
    );
    return this.users.getRowById(result.lastInsertRowid)!;
  }

  private issueTokens(user: UserRow): AuthTokens {
    const now = new Date();
    // Housekeeping: drop expired and long-revoked refresh tokens.
    this.db.run('DELETE FROM refresh_tokens WHERE expires_at < ?', now.toISOString());

    const refreshToken = generateRefreshToken();
    const expiresAt = new Date(now.getTime() + this.config.refreshTokenTtlSec * 1000).toISOString();
    this.db.run(
      'INSERT INTO refresh_tokens (user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?)',
      user.id,
      hashRefreshToken(refreshToken),
      expiresAt,
      now.toISOString(),
    );

    const accessToken = signAccessToken(
      { sub: user.id, login: user.login, role: user.role },
      this.config.jwtSecret,
      this.config.accessTokenTtlSec,
    );

    return {
      accessToken,
      refreshToken,
      accessTokenExpiresIn: this.config.accessTokenTtlSec,
      refreshTokenExpiresIn: this.config.refreshTokenTtlSec,
    };
  }
}

export type { PublicUser };
