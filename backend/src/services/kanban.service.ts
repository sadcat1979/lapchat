import type { Db } from '../db/connection.js';
import type { KanbanCardDTO, KanbanColumnDTO } from '../domain.js';
import { badRequest, notFound } from '../lib/errors.js';
import type { AuditService } from './audit.service.js';
import type { EventBus } from './events.js';
import type { UsersService } from './users.service.js';

interface ColumnRow {
  id: number;
  title: string;
  position: number;
}

interface CardJoinedRow {
  id: number;
  column_id: number;
  title: string;
  description: string;
  assignee_id: number | null;
  created_by: number;
  position: number;
  created_at: string;
  updated_at: string;
  assignee_login: string | null;
  assignee_name: string | null;
  creator_login: string;
  creator_name: string;
}

export interface CreateCardInput {
  columnId: number;
  title: string;
  description?: string;
  assigneeId?: number | null;
}

export interface UpdateCardInput {
  title?: string;
  description?: string;
  assigneeId?: number | null;
  columnId?: number;
  position?: number;
}

const CARD_SELECT = `
  SELECT c.*,
         a.login AS assignee_login, a.display_name AS assignee_name,
         cr.login AS creator_login, cr.display_name AS creator_name
  FROM kanban_cards c
  LEFT JOIN users a ON a.id = c.assignee_id
  JOIN users cr ON cr.id = c.created_by
`;

export class KanbanService {
  constructor(
    private readonly db: Db,
    private readonly users: UsersService,
    private readonly audit: AuditService,
    private readonly events: EventBus,
  ) {}

  getBoard(): KanbanColumnDTO[] {
    const columns = this.db.all<ColumnRow>('SELECT * FROM kanban_columns ORDER BY position, id');
    const cards = this.db.all<CardJoinedRow>(`${CARD_SELECT} ORDER BY c.column_id, c.position, c.id`);
    const cardsByColumn = new Map<number, KanbanCardDTO[]>();
    for (const card of cards) {
      const list = cardsByColumn.get(card.column_id) ?? [];
      list.push(this.toCardDTO(card));
      cardsByColumn.set(card.column_id, list);
    }
    return columns.map((col) => ({
      id: col.id,
      title: col.title,
      position: col.position,
      cards: cardsByColumn.get(col.id) ?? [],
    }));
  }

  createColumn(title: string): KanbanColumnDTO {
    const normalized = this.normalizeColumnTitle(title);
    const max = this.db.get<{ max_pos: number | null }>('SELECT MAX(position) AS max_pos FROM kanban_columns');
    const position = (max?.max_pos ?? -1) + 1;
    const result = this.db.run('INSERT INTO kanban_columns (title, position) VALUES (?, ?)', normalized, position);
    this.emitChanged();
    return { id: result.lastInsertRowid, title: normalized, position, cards: [] };
  }

  updateColumn(id: number, patch: { title?: string; position?: number }): KanbanColumnDTO {
    const column = this.getColumnRow(id);
    const title = patch.title !== undefined ? this.normalizeColumnTitle(patch.title) : column.title;

    this.db.transaction(() => {
      this.db.run('UPDATE kanban_columns SET title = ? WHERE id = ?', title, id);
      if (patch.position !== undefined) {
        const others = this.db
          .all<{ id: number }>('SELECT id FROM kanban_columns WHERE id != ? ORDER BY position, id', id)
          .map((r) => r.id);
        const index = Math.max(0, Math.min(patch.position, others.length));
        others.splice(index, 0, id);
        others.forEach((colId, idx) => this.db.run('UPDATE kanban_columns SET position = ? WHERE id = ?', idx, colId));
      }
    });

    this.emitChanged();
    return { id, title, position: this.getColumnRow(id).position, cards: [] };
  }

  deleteColumn(id: number): void {
    this.getColumnRow(id);
    this.db.run('DELETE FROM kanban_columns WHERE id = ?', id);
    this.emitChanged();
  }

  createCard(actorId: number, input: CreateCardInput): KanbanCardDTO {
    this.getColumnRow(input.columnId);
    const title = this.normalizeCardTitle(input.title);
    const description = this.normalizeDescription(input.description ?? '');
    const assigneeId = input.assigneeId ?? null;
    if (assigneeId !== null) this.assertAssignee(assigneeId);

    const max = this.db.get<{ max_pos: number | null }>(
      'SELECT MAX(position) AS max_pos FROM kanban_cards WHERE column_id = ?',
      input.columnId,
    );
    const position = (max?.max_pos ?? -1) + 1;
    const now = new Date().toISOString();
    const result = this.db.run(
      `INSERT INTO kanban_cards (column_id, title, description, assignee_id, created_by, position, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      input.columnId,
      title,
      description,
      assigneeId,
      actorId,
      position,
      now,
      now,
    );

    this.audit.log(actorId, 'kanban.card_create', { cardId: result.lastInsertRowid, columnId: input.columnId });
    this.emitChanged();
    return this.getCardDTO(result.lastInsertRowid);
  }

  updateCard(id: number, patch: UpdateCardInput): KanbanCardDTO {
    const card = this.getCardRow(id);
    const title = patch.title !== undefined ? this.normalizeCardTitle(patch.title) : card.title;
    const description = patch.description !== undefined ? this.normalizeDescription(patch.description) : card.description;

    let assigneeId = card.assignee_id;
    if (patch.assigneeId !== undefined) {
      assigneeId = patch.assigneeId;
      if (assigneeId !== null) this.assertAssignee(assigneeId);
    }

    const shouldMove = patch.columnId !== undefined || patch.position !== undefined;
    const targetColumnId = patch.columnId ?? card.column_id;
    if (patch.columnId !== undefined) this.getColumnRow(targetColumnId);

    const now = new Date().toISOString();

    this.db.transaction(() => {
      this.db.run(
        'UPDATE kanban_cards SET title = ?, description = ?, assignee_id = ?, updated_at = ? WHERE id = ?',
        title,
        description,
        assigneeId,
        now,
        id,
      );

      if (shouldMove) {
        const siblings = this.db
          .all<{ id: number }>(
            'SELECT id FROM kanban_cards WHERE column_id = ? AND id != ? ORDER BY position, id',
            targetColumnId,
            id,
          )
          .map((r) => r.id);
        const index =
          patch.position !== undefined ? Math.max(0, Math.min(patch.position, siblings.length)) : siblings.length;
        siblings.splice(index, 0, id);

        this.db.run('UPDATE kanban_cards SET column_id = ?, position = ? WHERE id = ?', targetColumnId, index, id);
        siblings.forEach((cardId, idx) => this.db.run('UPDATE kanban_cards SET position = ? WHERE id = ?', idx, cardId));

        if (card.column_id !== targetColumnId) {
          const remaining = this.db
            .all<{ id: number }>('SELECT id FROM kanban_cards WHERE column_id = ? ORDER BY position, id', card.column_id)
            .map((r) => r.id);
          remaining.forEach((cardId, idx) => this.db.run('UPDATE kanban_cards SET position = ? WHERE id = ?', idx, cardId));
        }
      }
    });

    this.emitChanged();
    return this.getCardDTO(id);
  }

  deleteCard(id: number): void {
    this.getCardRow(id);
    this.db.run('DELETE FROM kanban_cards WHERE id = ?', id);
    this.emitChanged();
  }

  private getColumnRow(id: number): ColumnRow {
    const row = this.db.get<ColumnRow>('SELECT * FROM kanban_columns WHERE id = ?', id);
    if (!row) throw notFound('Колонка не найдена');
    return row;
  }

  private getCardRow(id: number): CardJoinedRow {
    const row = this.db.get<CardJoinedRow>(`${CARD_SELECT} WHERE c.id = ?`, id);
    if (!row) throw notFound('Карточка не найдена');
    return row;
  }

  private getCardDTO(id: number): KanbanCardDTO {
    return this.toCardDTO(this.getCardRow(id));
  }

  private toCardDTO(row: CardJoinedRow): KanbanCardDTO {
    return {
      id: row.id,
      columnId: row.column_id,
      title: row.title,
      description: row.description,
      assignee:
        row.assignee_id !== null && row.assignee_login !== null
          ? { id: row.assignee_id, login: row.assignee_login, displayName: row.assignee_name ?? row.assignee_login }
          : null,
      createdBy: { id: row.created_by, login: row.creator_login, displayName: row.creator_name },
      position: row.position,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private normalizeColumnTitle(title: string): string {
    const normalized = title.trim();
    if (normalized.length < 1 || normalized.length > 80) {
      throw badRequest('Название колонки должно содержать от 1 до 80 символов');
    }
    return normalized;
  }

  private normalizeCardTitle(title: string): string {
    const normalized = title.trim();
    if (normalized.length < 1 || normalized.length > 120) {
      throw badRequest('Название задачи должно содержать от 1 до 120 символов');
    }
    return normalized;
  }

  private normalizeDescription(description: string): string {
    const normalized = description.trim();
    if (normalized.length > 4000) throw badRequest('Описание задачи не должно превышать 4000 символов');
    return normalized;
  }

  private assertAssignee(assigneeId: number): void {
    const user = this.users.getRowById(assigneeId);
    if (!user || user.is_active !== 1) throw badRequest('Исполнитель не найден или деактивирован');
  }

  private emitChanged(): void {
    this.events.emit({ type: 'kanban:changed', audience: 'all', payload: {} });
  }
}
