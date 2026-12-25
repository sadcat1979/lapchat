import { getAccessToken, refreshTokensNow } from './api';

type MessageHandler = (payload: any) => void;
type StatusHandler = (connected: boolean) => void;

/**
 * WebSocket client with auto-reconnect. Tokens are passed via query string
 * (browsers cannot set Authorization headers on WebSocket handshakes).
 */
export class RealtimeClient {
  private ws: WebSocket | null = null;
  private handlers = new Map<string, Set<MessageHandler>>();
  private statusHandlers = new Set<StatusHandler>();
  private reconnectTimer: number | null = null;
  private attempts = 0;
  private stopped = true;
  private connected = false;

  constructor(private readonly url: string) {}

  start(): void {
    this.stopped = false;
    this.attempts = 0;
    void this.open();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onopen = null;
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    this.setConnected(false);
  }

  send(type: string, payload: Record<string, unknown> = {}): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify({ type, ...payload }));
      return true;
    } catch {
      return false;
    }
  }

  on(type: string, handler: MessageHandler): () => void {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
    };
  }

  onStatus(handler: StatusHandler): () => void {
    this.statusHandlers.add(handler);
    handler(this.connected);
    return () => {
      this.statusHandlers.delete(handler);
    };
  }

  private setConnected(value: boolean): void {
    if (this.connected === value) return;
    this.connected = value;
    for (const handler of this.statusHandlers) handler(value);
  }

  private async open(): Promise<void> {
    if (this.stopped) return;
    // On reconnects make sure the access token is fresh before the handshake.
    if (this.attempts > 0) {
      await refreshTokensNow();
    }
    if (this.stopped) return;
    const token = getAccessToken();
    if (!token) {
      this.scheduleReconnect();
      return;
    }

    let ws: WebSocket;
    try {
      ws = new WebSocket(`${this.url}?token=${encodeURIComponent(token)}`);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.attempts = 0;
      this.setConnected(true);
    };
    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      try {
        const message = JSON.parse(String(event.data)) as { type?: string; payload?: unknown };
        if (typeof message.type === 'string') this.dispatch(message.type, message.payload);
      } catch {
        // ignore malformed frames
      }
    };
    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
      this.setConnected(false);
      if (!this.stopped) this.scheduleReconnect();
    };
    ws.onerror = () => {
      try {
        ws.close();
      } catch {
        // ignore
      }
    };
  }

  private dispatch(type: string, payload: unknown): void {
    const set = this.handlers.get(type);
    if (!set) return;
    for (const handler of set) {
      try {
        handler(payload);
      } catch (error) {
        console.error(`[socket] handler for "${type}" failed`, error);
      }
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null) return;
    this.attempts += 1;
    const delay = Math.min(1000 * 2 ** Math.min(this.attempts - 1, 4), 10000);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      void this.open();
    }, delay);
  }
}

export function buildSocketUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${protocol}://${window.location.host}/ws`;
}
