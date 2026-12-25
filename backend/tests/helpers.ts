import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { loadConfig, type Config } from '../src/config.js';
import { createContext, type AppContext } from '../src/context.js';
import { createApp } from '../src/app.js';
import { RealtimeHub } from '../src/ws/hub.js';
import type { AuthResult, PublicUser } from '../src/domain.js';

export interface TestEnv {
  ctx: AppContext;
  app: ReturnType<typeof createApp>;
  dir: string;
  close(): Promise<void>;
}

export async function createTestEnv(overrides: Partial<Config> = {}): Promise<TestEnv> {
  const dir = await mkdtemp(path.join(tmpdir(), 'lapchat-test-'));
  const config = loadConfig(
    { NODE_ENV: 'test', LOG_REQUESTS: 'false' },
    {
      dbPath: ':memory:',
      filesDir: path.join(dir, 'files'),
      jwtSecret: 'test-secret-key',
      adminLogin: 'admin',
      adminPassword: 'admin12345',
      companyName: 'Тестовая компания',
      ...overrides,
    },
  );
  const ctx = await createContext(config);
  const app = createApp(ctx);
  return {
    ctx,
    app,
    dir,
    async close() {
      try {
        ctx.db.close();
      } catch {
        // already closed
      }
      await rm(dir, { recursive: true, force: true });
    },
  };
}

export interface TestServer {
  server: http.Server;
  hub: RealtimeHub;
  baseUrl: string;
  wsUrl: string;
  close(): Promise<void>;
}

export async function startTestServer(env: TestEnv): Promise<TestServer> {
  const server = http.createServer(env.app);
  const hub = new RealtimeHub(env.ctx);
  env.ctx.hub = hub;
  hub.attach(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return {
    server,
    hub,
    baseUrl: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}/ws`,
    async close() {
      hub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export async function registerUser(
  env: TestEnv,
  login: string,
  displayName?: string,
  password = 'password123',
): Promise<AuthResult> {
  return env.ctx.services.auth.register({ login, password, displayName: displayName ?? login });
}

export function bearer(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}

export interface JsonResponse<T = any> {
  status: number;
  body: T;
  headers: Record<string, string>;
}

/** Small fetch wrapper for integration tests against a real HTTP server. */
export async function httpJson<T = any>(
  baseUrl: string,
  method: string,
  urlPath: string,
  options: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<JsonResponse<T>> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  let body: string | FormData | undefined;
  if (options.body !== undefined) {
    if (options.body instanceof FormData) {
      body = options.body;
    } else {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.body);
    }
  }
  const res = await fetch(`${baseUrl}${urlPath}`, { method, headers, body });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  const resHeaders: Record<string, string> = {};
  res.headers.forEach((value, key) => {
    resHeaders[key.toLowerCase()] = value;
  });
  return { status: res.status, body: parsed as T, headers: resHeaders };
}

export interface SocketMessage {
  type: string;
  payload: any;
}

/** Test WebSocket client with typed waitFor helpers. */
export class TestSocket {
  readonly messages: SocketMessage[] = [];
  private consumed = new Set<number>();
  private waiters: Array<{
    predicate: (m: SocketMessage) => boolean;
    resolve: (m: SocketMessage) => void;
    reject: (e: Error) => void;
    timer: NodeJS.Timeout;
  }> = [];
  closed = false;

  private constructor(readonly ws: WebSocket) {
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as SocketMessage;
      this.messages.push(msg);
      this.flushWaiters();
    });
    ws.on('close', () => {
      this.closed = true;
    });
  }

  static connect(wsUrl: string, token: string): Promise<TestSocket> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${wsUrl}?token=${encodeURIComponent(token)}`);
      const socket = new TestSocket(ws);
      const onOpen = (): void => {
        cleanup();
        resolve(socket);
      };
      const onError = (err: Error): void => {
        cleanup();
        reject(err);
      };
      const onUnexpected = (_req: unknown, res: { statusCode?: number }): void => {
        cleanup();
        ws.on('error', () => undefined);
        reject(new Error(`Unexpected response: ${res.statusCode}`));
      };
      const cleanup = (): void => {
        ws.off('open', onOpen);
        ws.off('error', onError);
        ws.off('unexpected-response', onUnexpected);
      };
      ws.once('open', onOpen);
      ws.once('error', onError);
      ws.once('unexpected-response', onUnexpected);
    });
  }

  send(message: unknown): void {
    this.ws.send(JSON.stringify(message));
  }

  waitFor(type: string, predicate: (m: SocketMessage) => boolean = () => true, timeoutMs = 4000): Promise<SocketMessage> {
    const existing = this.find(type, predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise<SocketMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.timer !== timer);
        reject(new Error(`Timed out waiting for WS message "${type}". Received: ${this.messages.map((m) => m.type).join(', ')}`));
      }, timeoutMs);
      this.waiters.push({ predicate: (m) => m.type === type && predicate(m), resolve, reject, timer });
    });
  }

  expectNoMessage(type: string, timeoutMs = 300): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      setTimeout(() => {
        const found = this.find(type, () => true);
        if (found) reject(new Error(`Unexpected WS message "${type}" received`));
        else resolve();
      }, timeoutMs);
    });
  }

  private find(type: string, predicate: (m: SocketMessage) => boolean): SocketMessage | undefined {
    for (let i = 0; i < this.messages.length; i += 1) {
      if (this.consumed.has(i)) continue;
      const msg = this.messages[i];
      if (msg.type === type && predicate(msg)) {
        this.consumed.add(i);
        return msg;
      }
    }
    return undefined;
  }

  private flushWaiters(): void {
    this.waiters = this.waiters.filter((waiter) => {
      for (let i = 0; i < this.messages.length; i += 1) {
        if (this.consumed.has(i)) continue;
        const msg = this.messages[i];
        if (waiter.predicate(msg)) {
          this.consumed.add(i);
          clearTimeout(waiter.timer);
          waiter.resolve(msg);
          return false;
        }
      }
      return true;
    });
  }

  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}

export function makeUser(overrides: Partial<PublicUser> = {}): PublicUser {
  return {
    id: 1,
    login: 'user',
    displayName: 'User',
    role: 'user',
    departmentId: null,
    authSource: 'local',
    isActive: true,
    createdAt: new Date().toISOString(),
    lastSeenAt: null,
    ...overrides,
  };
}
