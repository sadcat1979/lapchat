import type { Db } from '../db/connection.js';
import type { AuditEntryDTO } from '../domain.js';

export interface AuditFilter {
  limit?: number;
  offset?: number;
  action?: string;
  userId?: number;
}

export class AuditService {
  constructor(private readonly db: Db) {}

  log(userId: number | null, action: string, details: string | Record<string, unknown> = '', ip?: string | null): void {
    const text = typeof details === 'string' ? details : JSON.stringify(details);
    this.db.run(
      'INSERT INTO audit_log (user_id, action, details, ip, created_at) VALUES (?, ?, ?, ?, ?)',
      userId ?? null,
      action,
      text,
      ip ?? null,
      new Date().toISOString(),
    );
  }

  list(filter: AuditFilter = {}): { entries: AuditEntryDTO[]; total: number } {
    const limit = Math.min(Math.max(filter.limit ?? 100, 1), 500);
    const offset = Math.max(filter.offset ?? 0, 0);
    const where: string[] = [];
    const params: (string | number)[] = [];

    if (filter.action) {
      where.push('a.action LIKE ?');
      params.push(`${filter.action}%`);
    }
    if (filter.userId) {
      where.push('a.user_id = ?');
      params.push(filter.userId);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const total = this.db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM audit_log a ${whereSql}`, ...params)?.count ?? 0;
    const rows = this.db.all<{
      id: number;
      user_id: number | null;
      user_login: string | null;
      action: string;
      details: string;
      ip: string | null;
      created_at: string;
    }>(
      `SELECT a.id, a.user_id, u.login AS user_login, a.action, a.details, a.ip, a.created_at
       FROM audit_log a
       LEFT JOIN users u ON u.id = a.user_id
       ${whereSql}
       ORDER BY a.id DESC
       LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    );

    return {
      total,
      entries: rows.map((row) => ({
        id: row.id,
        userId: row.user_id,
        userLogin: row.user_login,
        action: row.action,
        details: row.details,
        ip: row.ip,
        createdAt: row.created_at,
      })),
    };
  }
}
