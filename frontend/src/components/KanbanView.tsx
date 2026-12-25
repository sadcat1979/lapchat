import { useCallback, useEffect, useState } from 'react';
import { KanbanSquare, Pencil, Plus, Trash2, User as UserIcon } from 'lucide-react';
import { api, errorMessage } from '../api';
import { toast } from '../toast';
import { useRealtime } from '../realtime';
import type { KanbanCard, KanbanColumn, User } from '../types';
import { Avatar, EmptyState, Modal, Spinner } from './common';
import { classNames, formatDateTime } from '../utils';

interface DirectoryUser {
  id: number;
  login: string;
  displayName: string;
}

export function KanbanView({ user }: { user: User }) {
  const { client } = useRealtime();
  const [columns, setColumns] = useState<KanbanColumn[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreateCard, setShowCreateCard] = useState(false);
  const [editingCard, setEditingCard] = useState<KanbanCard | null>(null);
  const [showAddColumn, setShowAddColumn] = useState(false);
  const [newColumnName, setNewColumnName] = useState('');

  const reload = useCallback(async () => {
    try {
      const result = await api<{ columns: KanbanColumn[] }>('/api/kanban/board');
      setColumns(result.columns);
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    const off = client.on('kanban:changed', () => void reload());
    return () => off();
  }, [client, reload]);

  async function addColumn(): Promise<void> {
    if (!newColumnName.trim()) return;
    try {
      await api('/api/kanban/columns', { method: 'POST', body: { title: newColumnName.trim() } });
      setNewColumnName('');
      setShowAddColumn(false);
      void reload();
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  }

  async function moveCard(card: KanbanCard, direction: -1 | 1): Promise<void> {
    const columnIndex = columns.findIndex((c) => c.id === card.columnId);
    const target = columns[columnIndex + direction];
    if (!target) return;
    try {
      await api(`/api/kanban/cards/${card.id}`, { method: 'PATCH', body: { columnId: target.id } });
      void reload();
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  }

  async function deleteCard(id: number): Promise<void> {
    try {
      await api(`/api/kanban/cards/${id}`, { method: 'DELETE' });
      void reload();
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  }

  if (loading) return <div className="view-container"><Spinner label="Загрузка доски…" /></div>;

  return (
    <div className="view-container">
      <header className="view-header">
        <h2>
          <KanbanSquare size={20} /> Канбан-доска
        </h2>
        <div className="header-actions">
          <button type="button" className="button" onClick={() => setShowAddColumn(true)}>
            <Plus size={16} /> Колонка
          </button>
          <button type="button" className="button primary" onClick={() => setShowCreateCard(true)}>
            <Plus size={16} /> Задача
          </button>
        </div>
      </header>

      {columns.length === 0 ? (
        <EmptyState icon={<KanbanSquare size={36} />} title="Доска пуста" hint="Добавьте первую колонку" />
      ) : (
        <div className="kanban-board">
          {columns.map((column, columnIndex) => (
            <section key={column.id} className="kanban-column">
              <header className="kanban-column-header">
                <strong>{column.title}</strong>
                <span className="muted small">{column.cards.length}</span>
              </header>
              <div className="kanban-cards">
                {column.cards.map((card, cardIndex) => (
                  <article key={card.id} className="kanban-card">
                    <p className="kanban-card-title">{card.title}</p>
                    {card.description && <p className="kanban-card-desc muted small">{card.description}</p>}
                    <div className="kanban-card-footer">
                      {card.assignee ? (
                        <span className="kanban-assignee">
                          <Avatar id={card.assignee.id} name={card.assignee.displayName} size={22} />
                          <span className="muted small">{card.assignee.displayName}</span>
                        </span>
                      ) : (
                        <span className="kanban-assignee muted small">
                          <UserIcon size={14} /> без исполнителя
                        </span>
                      )}
                      <span className="kanban-card-actions">
                        {cardIndex > 0 && (
                          <button type="button" className="icon-button small" title="Выше" onClick={() => void moveCard(card, -1)}>↑</button>
                        )}
                        {cardIndex < column.cards.length - 1 && (
                          <button type="button" className="icon-button small" title="Ниже" onClick={() => void moveCard(card, 1)}>↓</button>
                        )}
                        <button type="button" className="icon-button small" title="Изменить" onClick={() => setEditingCard(card)}>
                          <Pencil size={14} />
                        </button>
                        <button type="button" className="icon-button small danger" title="Удалить" onClick={() => void deleteCard(card.id)}>
                          <Trash2 size={14} />
                        </button>
                      </span>
                    </div>
                  </article>
                ))}
              </div>
              {columnIndex === 0 && (
                <button type="button" className="button subtle small full-width" onClick={() => setShowCreateCard(true)}>
                  <Plus size={14} /> Добавить задачу
                </button>
              )}
            </section>
          ))}
        </div>
      )}

      {showAddColumn && (
        <Modal title="Новая колонка" onClose={() => setShowAddColumn(false)}>
          <label className="field">
            <span>Название</span>
            <input value={newColumnName} onChange={(e) => setNewColumnName(e.target.value)} maxLength={80} placeholder="Например: Проверка" autoFocus />
          </label>
          <div className="modal-actions">
            <button type="button" className="button" onClick={() => setShowAddColumn(false)}>Отмена</button>
            <button type="button" className="button primary" disabled={!newColumnName.trim()} onClick={() => void addColumn()}>Создать</button>
          </div>
        </Modal>
      )}

      {(showCreateCard || editingCard) && (
        <CardModal
          columns={columns}
          card={editingCard}
          onClose={() => {
            setShowCreateCard(false);
            setEditingCard(null);
          }}
          onSaved={() => {
            setShowCreateCard(false);
            setEditingCard(null);
            void reload();
          }}
        />
      )}
    </div>
  );
}

function CardModal({
  columns,
  card,
  onClose,
  onSaved,
}: {
  columns: KanbanColumn[];
  card: KanbanCard | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [users, setUsers] = useState<DirectoryUser[]>([]);
  const [title, setTitle] = useState(card?.title ?? '');
  const [description, setDescription] = useState(card?.description ?? '');
  const [columnId, setColumnId] = useState(card?.columnId ?? columns[0]?.id ?? 0);
  const [assigneeId, setAssigneeId] = useState<number | null>(card?.assignee?.id ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ users: DirectoryUser[] }>('/api/users')
      .then((r) => setUsers(r.users))
      .catch((e) => setError(errorMessage(e)));
  }, []);

  async function submit(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      if (card) {
        await api(`/api/kanban/cards/${card.id}`, {
          method: 'PATCH',
          body: { title: title.trim(), description: description.trim(), columnId, assigneeId },
        });
      } else {
        await api('/api/kanban/cards', {
          method: 'POST',
          body: { columnId, title: title.trim(), description: description.trim(), assigneeId },
        });
      }
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={card ? 'Редактировать задачу' : 'Новая задача'} onClose={onClose}>
      <label className="field">
        <span>Заголовок</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} autoFocus />
      </label>
      <label className="field">
        <span>Описание</span>
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={4000} rows={3} />
      </label>
      <label className="field">
        <span>Колонка</span>
        <select value={columnId} onChange={(e) => setColumnId(Number(e.target.value))}>
          {columns.map((c) => (
            <option key={c.id} value={c.id}>{c.title}</option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Исполнитель</span>
        <select value={assigneeId ?? ''} onChange={(e) => setAssigneeId(e.target.value ? Number(e.target.value) : null)}>
          <option value="">— не назначен —</option>
          {users.map((u) => (
            <option key={u.id} value={u.id}>{u.displayName} ({u.login})</option>
          ))}
        </select>
      </label>
      {card && <p className="muted small">Создана {formatDateTime(card.createdAt)} · автор: {card.createdBy.displayName}</p>}
      {error && <p className="form-error">{error}</p>}
      <div className="modal-actions">
        <button type="button" className="button" onClick={onClose}>Отмена</button>
        <button type="button" className="button primary" disabled={busy || !title.trim()} onClick={() => void submit()}>
          {busy ? 'Сохранение…' : 'Сохранить'}
        </button>
      </div>
    </Modal>
  );
}
