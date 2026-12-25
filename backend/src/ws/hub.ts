import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket } from 'ws';
import type { AppContext, RealtimePresence } from '../context.js';
import type { RoomParticipantDTO } from '../domain.js';
import { verifyAccessToken } from '../lib/jwt.js';
import type { RealtimeEvent } from '../services/events.js';

interface Client {
  ws: WebSocket;
  userId: number;
  login: string;
  displayName: string;
  rooms: Set<number>;
  alive: boolean;
}

interface ClientMessage {
  type?: unknown;
  roomId?: unknown;
  toUserId?: unknown;
  audio?: unknown;
  video?: unknown;
  data?: unknown;
}

const HEARTBEAT_INTERVAL_MS = 30_000;
const MAX_SIGNAL_PAYLOAD_BYTES = 200_000;

/**
 * WebSocket hub: real-time event delivery (messages, reads, presence) and
 * WebRTC signalling relay for audio/video rooms.
 *
 * Room membership is tracked in memory: it is ephemeral by nature and is
 * rebuilt as clients reconnect.
 */
export class RealtimeHub implements RealtimePresence {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  private readonly clientsByUser = new Map<number, Set<Client>>();
  private readonly allClients = new Set<Client>();
  private readonly rooms = new Map<number, Map<number, RoomParticipantDTO>>();
  private readonly unsubscribe: () => void;
  private heartbeat: NodeJS.Timeout | undefined;
  private closed = false;

  constructor(private readonly ctx: AppContext) {
    this.unsubscribe = ctx.events.on((event) => this.handleEvent(event));
  }

  attach(server: HttpServer): void {
    server.on('upgrade', (req, socket, head) => {
      try {
        const url = new URL(req.url ?? '/', 'http://localhost');
        if (url.pathname !== '/ws') {
          this.rejectUpgrade(socket, 404, 'Not Found');
          return;
        }
        const token = url.searchParams.get('token');
        if (!token) {
          this.rejectUpgrade(socket, 401, 'Unauthorized');
          return;
        }
        let userId: number;
        try {
          userId = verifyAccessToken(token, this.ctx.config.jwtSecret).sub;
        } catch {
          this.rejectUpgrade(socket, 401, 'Unauthorized');
          return;
        }
        const user = this.ctx.services.users.getActiveById(userId);
        if (!user) {
          this.rejectUpgrade(socket, 401, 'Unauthorized');
          return;
        }
        this.wss.handleUpgrade(req, socket, head, (ws) => this.handleConnection(ws, user));
      } catch {
        socket.destroy();
      }
    });

    this.heartbeat = setInterval(() => {
      for (const client of this.allClients) {
        if (!client.alive) {
          client.ws.terminate();
          continue;
        }
        client.alive = false;
        try {
          client.ws.ping();
        } catch {
          // ignore
        }
      }
    }, HEARTBEAT_INTERVAL_MS);
    this.heartbeat.unref?.();
  }

  getRoomParticipants(roomId: number): RoomParticipantDTO[] {
    return [...(this.rooms.get(roomId)?.values() ?? [])];
  }

  getOnlineUserIds(): number[] {
    return [...this.clientsByUser.keys()];
  }

  /**
   * Closes every realtime connection (used after a backup import): clients must
   * reconnect and authenticate against the imported database.
   */
  disconnectAll(reason = 'Данные сервера обновлены'): void {
    this.rooms.clear();
    for (const client of [...this.allClients]) {
      try {
        client.ws.close(1012, reason);
      } catch {
        // ignore
      }
    }
    const timer = setTimeout(() => {
      for (const client of [...this.allClients]) {
        try {
          client.ws.terminate();
        } catch {
          // ignore
        }
      }
    }, 1500);
    timer.unref?.();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.unsubscribe();
    for (const client of this.allClients) {
      try {
        client.ws.close(1001, 'Server shutting down');
      } catch {
        // ignore
      }
    }
    this.wss.close();
  }

  // --- Connection lifecycle -------------------------------------------------

  private handleConnection(ws: WebSocket, user: { id: number; login: string; displayName: string; role: string }): void {
    const client: Client = {
      ws,
      userId: user.id,
      login: user.login,
      displayName: user.displayName,
      rooms: new Set(),
      alive: true,
    };

    this.allClients.add(client);
    let userClients = this.clientsByUser.get(user.id);
    const wasOnline = Boolean(userClients && userClients.size > 0);
    if (!userClients) {
      userClients = new Set();
      this.clientsByUser.set(user.id, userClients);
    }
    userClients.add(client);

    ws.on('pong', () => {
      client.alive = true;
    });
    ws.on('message', (raw) => {
      client.alive = true;
      let parsed: ClientMessage;
      try {
        parsed = JSON.parse(raw.toString()) as ClientMessage;
      } catch {
        this.send(client, { type: 'error', payload: { message: 'Некорректный JSON' } });
        return;
      }
      try {
        this.handleClientMessage(client, parsed);
      } catch (error) {
        console.error('[ws] message handler failed', error);
        this.send(client, { type: 'error', payload: { message: 'Ошибка обработки сообщения' } });
      }
    });
    ws.on('close', () => this.handleDisconnect(client));
    ws.on('error', () => {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    });

    this.send(client, {
      type: 'hello',
      payload: {
        user: { id: user.id, login: user.login, displayName: user.displayName, role: user.role },
        onlineUserIds: this.getOnlineUserIds(),
      },
    });

    if (!wasOnline) {
      this.handleEvent({ type: 'presence', audience: 'all', payload: { userId: user.id, online: true } });
    }
  }

  private handleDisconnect(client: Client): void {
    this.allClients.delete(client);

    for (const roomId of [...client.rooms]) {
      this.removeFromRoom(client, roomId);
    }

    const userClients = this.clientsByUser.get(client.userId);
    if (userClients) {
      userClients.delete(client);
      if (userClients.size === 0) {
        this.clientsByUser.delete(client.userId);
        this.handleEvent({ type: 'presence', audience: 'all', payload: { userId: client.userId, online: false } });
      }
    }
  }

  // --- Client -> server messages -------------------------------------------

  private handleClientMessage(client: Client, msg: ClientMessage): void {
    if (typeof msg.type !== 'string') {
      this.send(client, { type: 'error', payload: { message: 'Не указан тип сообщения' } });
      return;
    }

    switch (msg.type) {
      case 'ping':
        this.send(client, { type: 'pong', payload: { ts: Date.now() } });
        return;

      case 'room:join': {
        const roomId = this.asPositiveInt(msg.roomId);
        if (roomId === null) return this.sendError(client, 'Некорректный идентификатор комнаты');
        try {
          this.ctx.services.rooms.getActive(roomId);
        } catch (error) {
          return this.sendError(client, error instanceof Error ? error.message : 'Комната недоступна');
        }

        const participant: RoomParticipantDTO = {
          userId: client.userId,
          login: client.login,
          displayName: client.displayName,
          audio: msg.audio !== false,
          video: msg.video === true,
        };
        let room = this.rooms.get(roomId);
        if (!room) {
          room = new Map();
          this.rooms.set(roomId, room);
        }
        room.set(client.userId, participant);
        client.rooms.add(roomId);

        const others = [...room.values()].filter((p) => p.userId !== client.userId);
        this.send(client, { type: 'room:state', payload: { roomId, participants: others } });
        this.broadcastToRoom(roomId, { type: 'room:participant_joined', payload: { roomId, participant } }, client.userId);
        this.handleEvent({ type: 'rooms:changed', audience: 'all', payload: {} });
        return;
      }

      case 'room:leave': {
        const roomId = this.asPositiveInt(msg.roomId);
        if (roomId === null) return this.sendError(client, 'Некорректный идентификатор комнаты');
        this.removeFromRoom(client, roomId);
        return;
      }

      case 'room:media': {
        const roomId = this.asPositiveInt(msg.roomId);
        if (roomId === null) return this.sendError(client, 'Некорректный идентификатор комнаты');
        const room = this.rooms.get(roomId);
        const participant = room?.get(client.userId);
        if (!room || !participant) return;
        participant.audio = msg.audio !== false;
        participant.video = msg.video === true;
        this.broadcastToRoom(roomId, { type: 'room:participant_updated', payload: { roomId, participant } });
        return;
      }

      case 'rtc:signal': {
        const roomId = this.asPositiveInt(msg.roomId);
        const toUserId = this.asPositiveInt(msg.toUserId);
        if (roomId === null || toUserId === null || toUserId === client.userId) {
          return this.sendError(client, 'Некорректные параметры сигнала');
        }
        const room = this.rooms.get(roomId);
        if (!room || !room.has(client.userId) || !room.has(toUserId)) {
          return this.sendError(client, 'Один из участников не находится в комнате');
        }
        const serialized = JSON.stringify(msg.data ?? null);
        if (Buffer.byteLength(serialized) > MAX_SIGNAL_PAYLOAD_BYTES) {
          return this.sendError(client, 'Слишком большой объём сигнальных данных');
        }
        this.sendToUser(toUserId, {
          type: 'rtc:signal',
          payload: { fromUserId: client.userId, roomId, data: msg.data ?? null },
        });
        return;
      }

      default:
        this.sendError(client, `Неизвестный тип сообщения: ${msg.type}`);
    }
  }

  private removeFromRoom(client: Client, roomId: number): void {
    const room = this.rooms.get(roomId);
    client.rooms.delete(roomId);
    if (!room) return;
    const removed = room.delete(client.userId);
    if (room.size === 0) this.rooms.delete(roomId);
    if (removed) {
      this.broadcastToRoom(roomId, { type: 'room:participant_left', payload: { roomId, userId: client.userId } });
      this.handleEvent({ type: 'rooms:changed', audience: 'all', payload: {} });
    }
  }

  // --- Event delivery -------------------------------------------------------

  private handleEvent(event: RealtimeEvent): void {
    if (this.closed) return;
    const message = { type: event.type, payload: event.payload };
    if (event.audience === 'all') {
      for (const client of this.allClients) this.send(client, message);
      return;
    }
    for (const userId of event.audience) this.sendToUser(userId, message);
  }

  private broadcastToRoom(roomId: number, message: unknown, exceptUserId?: number): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    for (const userId of room.keys()) {
      if (userId === exceptUserId) continue;
      this.sendToUser(userId, message);
    }
  }

  private sendToUser(userId: number, message: unknown): void {
    const clients = this.clientsByUser.get(userId);
    if (!clients) return;
    for (const client of clients) this.send(client, message);
  }

  private send(client: Client, message: unknown): void {
    if (client.ws.readyState !== WebSocket.OPEN) return;
    try {
      client.ws.send(JSON.stringify(message));
    } catch {
      // ignore broken sockets
    }
  }

  private sendError(client: Client, message: string): void {
    this.send(client, { type: 'error', payload: { message } });
  }

  private asPositiveInt(value: unknown): number | null {
    return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
  }

  private rejectUpgrade(socket: Duplex, status: number, text: string): void {
    try {
      socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\n\r\n`);
    } catch {
      // ignore
    }
    socket.destroy();
  }
}

export type { IncomingMessage };
