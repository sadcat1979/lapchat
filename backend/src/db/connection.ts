import { DatabaseSync, type StatementSync, type SQLInputValue } from 'node:sqlite';

export interface RunResult {
  changes: number;
  lastInsertRowid: number;
}

/**
 * Thin synchronous wrapper around the built-in node:sqlite driver.
 * Keeps prepared statements cached and exposes typed helpers.
 */
export class Db {
  raw: DatabaseSync;
  private statements = new Map<string, StatementSync>();
  private dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    this.raw = new DatabaseSync(dbPath);
    this.applyPragmas(dbPath);
  }

  private applyPragmas(dbPath: string): void {
    this.raw.exec('PRAGMA foreign_keys = ON;');
    this.raw.exec('PRAGMA busy_timeout = 5000;');
    if (dbPath !== ':memory:') {
      this.raw.exec('PRAGMA journal_mode = WAL;');
    }
  }

  /**
   * Closes the current connection and opens the same database file again.
   * Used after the database file has been replaced by a backup import.
   */
  reopen(dbPath: string = this.dbPath): void {
    this.statements.clear();
    try {
      this.raw.close();
    } catch {
      // connection may already be closed
    }
    this.dbPath = dbPath;
    this.raw = new DatabaseSync(dbPath);
    this.applyPragmas(dbPath);
  }

  exec(sql: string): void {
    this.raw.exec(sql);
  }

  get<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.statement(sql).get(...params) as T | undefined;
  }

  all<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.statement(sql).all(...params) as T[];
  }

  run(sql: string, ...params: SQLInputValue[]): RunResult {
    const result = this.statement(sql).run(...params);
    return {
      changes: Number(result.changes),
      lastInsertRowid: Number(result.lastInsertRowid),
    };
  }

  transaction<T>(fn: () => T): T {
    this.raw.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.raw.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.raw.exec('ROLLBACK');
      } catch {
        // ignore rollback failures
      }
      throw error;
    }
  }

  close(): void {
    this.statements.clear();
    this.raw.close();
  }

  private statement(sql: string): StatementSync {
    let stmt = this.statements.get(sql);
    if (!stmt) {
      stmt = this.raw.prepare(sql);
      this.statements.set(sql, stmt);
    }
    return stmt;
  }
}
