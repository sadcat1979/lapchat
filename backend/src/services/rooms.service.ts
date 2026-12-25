import type { Db } from '../db/connection.js';
import type { Role, RoomDTO, RoomKind } from '../domain.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import type { AuditService } from './audit.service.js';
import type { EventBus } from './events.js';

interface RoomRow {
  id: number;
  name: string;
  kind: RoomKind;
  created_by: number;
  created_at: string;
  is_active: number;
  created_by_name: string;
}

export interface RoomActor {
  id: number;
  role: Role;
}

export class RoomsService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly events: EventBus,
  ) {}

  listActive(): RoomDTO[] {
    return this.db
      .all<RoomRow>(
        `SELECT r.*, u.display_name AS created_by_name
         FROM rooms r JOIN users u ON u.id = r.created_by
         WHERE r.is_active = 1
         ORDER BY r.id DESC`,
      )
      .map((row) => this.toDTO(row));
  }

  getActive(id: number): RoomDTO {
    const row = this.db.get<RoomRow>(
      `SELECT r.*, u.display_name AS created_by_name
       FROM rooms r JOIN users u ON u.id = r.created_by
       WHERE r.id = ?`,
      id,
    );
    if (!row) throw notFound('Комната не найдена');
    if (row.is_active !== 1) throw badRequest('Комната уже закрыта');
    return this.toDTO(row);
  }

  create(actorId: number, input: { name: string; kind: RoomKind }): RoomDTO {
    const name = input.name.trim();
    if (name.length < 1 || name.length > 80) throw badRequest('Название комнаты должно содержать от 1 до 80 символов');
    if (input.kind !== 'audio' && input.kind !== 'video') throw badRequest('Тип комнаты должен быть audio или video');
    const now = new Date().toISOString();
    const result = this.db.run(
      'INSERT INTO rooms (name, kind, created_by, created_at, is_active) VALUES (?, ?, ?, ?, 1)',
      name,
      input.kind,
      actorId,
      now,
    );
    this.audit.log(actorId, 'room.create', { roomId: result.lastInsertRowid, kind: input.kind });
    this.emitRoomsChanged();
    return this.getActive(result.lastInsertRowid);
  }

  close(id: number, actor: RoomActor): void {
    const row = this.db.get<RoomRow>(
      `SELECT r.*, u.display_name AS created_by_name
       FROM rooms r JOIN users u ON u.id = r.created_by
       WHERE r.id = ?`,
      id,
    );
    if (!row) throw notFound('Комната не найдена');
    if (row.created_by !== actor.id && actor.role !== 'admin') {
      throw forbidden('Закрыть комнату может только её создатель или администратор');
    }
    if (row.is_active !== 1) return;
    this.db.run('UPDATE rooms SET is_active = 0 WHERE id = ?', id);
    this.audit.log(actor.id, 'room.close', { roomId: id });
    this.events.emit({ type: 'room:closed', audience: 'all', payload: { roomId: id } });
    this.emitRoomsChanged();
  }

  private emitRoomsChanged(): void {
    this.events.emit({ type: 'rooms:changed', audience: 'all', payload: {} });
  }

  private toDTO(row: RoomRow): RoomDTO {
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      createdBy: row.created_by,
      createdByName: row.created_by_name,
      createdAt: row.created_at,
      isActive: row.is_active === 1,
      participants: [],
    };
  }
}
