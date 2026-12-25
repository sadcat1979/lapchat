import { useCallback, useEffect, useMemo, useState } from 'react';
import { BellRing, Check, CheckCheck, Plus, Send } from 'lucide-react';
import { api, errorMessage } from '../api';
import { toast } from '../toast';
import { useRealtime } from '../realtime';
import type { BroadcastDetails, BroadcastInboxItem, BroadcastSentItem, User } from '../types';
import { Avatar, EmptyState, Modal, Spinner } from './common';
import { classNames, formatDateTime } from '../utils';

interface DirectoryUser {
  id: number;
  login: string;
  displayName: string;
}

export function BroadcastsView({ user }: { user: User }) {
  const { client } = useRealtime();
  const [tab, setTab] = useState<'inbox' | 'sent'>('inbox');
  const [inbox, setInbox] = useState<BroadcastInboxItem[]>([]);
  const [sent, setSent] = useState<BroadcastSentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [openDetails, setOpenDetails] = useState<number | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const [inboxRes, sentRes] = await Promise.all([
        api<{ broadcasts: BroadcastInboxItem[] }>('/api/broadcasts/inbox'),
        api<{ broadcasts: BroadcastSentItem[] }>('/api/broadcasts/sent'),
      ]);
      setInbox(inboxRes.broadcasts);
      setSent(sentRes.broadcasts);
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
    const offNew = client.on('broadcast:new', () => void reload());
    const offRead = client.on('broadcast:read', () => void reload());
    return () => {
      offNew();
      offRead();
    };
  }, [client, reload]);

  async function markRead(id: number): Promise<void> {
    try {
      await api(`/api/broadcasts/${id}/read`, { method: 'POST' });
      setInbox((prev) => prev.map((b) => (b.id === id ? { ...b, readAt: new Date().toISOString() } : b)));
      setOpenDetails(id);
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  }

  const unreadCount = inbox.filter((b) => !b.readAt).length;

  return (
    <div className="view-container">
      <header className="view-header">
        <h2>
          <BellRing size={20} /> Рассылки {unreadCount > 0 && <span className="badge">{unreadCount}</span>}
        </h2>
        <button type="button" className="button primary" onClick={() => setShowCreate(true)}>
          <Plus size={16} /> Создать рассылку
        </button>
      </header>

      <div className="auth-tabs compact">
        <button type="button" className={classNames('auth-tab', tab === 'inbox' && 'active')} onClick={() => setTab('inbox')}>
          Входящие
        </button>
        <button type="button" className={classNames('auth-tab', tab === 'sent' && 'active')} onClick={() => setTab('sent')}>
          Отправленные
        </button>
      </div>

      {loading ? (
        <Spinner label="Загрузка…" />
      ) : tab === 'inbox' ? (
        inbox.length === 0 ? (
          <EmptyState icon={<BellRing size={36} />} title="Входящих рассылок нет" />
        ) : (
          <ul className="card-list">
            {inbox.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className={classNames('card-item', !item.readAt && 'unread')}
                  onClick={() => void markRead(item.id)}
                >
                  <span className="card-item-body">
                    <strong>{item.title}</strong>
                    <span className="card-preview">{item.body}</span>
                    <span className="muted small">
                      {item.authorName} · {formatDateTime(item.createdAt)}
                    </span>
                  </span>
                  <span className={classNames('read-chip', item.readAt && 'read')}>
                    {item.readAt ? <><CheckCheck size={14} /> прочитано</> : <><Send size={14} /> не прочитано</>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )
      ) : sent.length === 0 ? (
        <EmptyState icon={<Send size={36} />} title="Вы ещё не отправляли рассылок" />
      ) : (
        <ul className="card-list">
          {sent.map((item) => (
            <li key={item.id}>
              <button type="button" className="card-item" onClick={() => setOpenDetails(item.id)}>
                <span className="card-item-body">
                  <strong>{item.title}</strong>
                  <span className="card-preview">{item.body}</span>
                  <span className="muted small">{formatDateTime(item.createdAt)}</span>
                </span>
                <span className="read-chip read">
                  <CheckCheck size={14} /> {item.readCount}/{item.totalRecipients}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {showCreate && (
        <CreateBroadcastModal
          user={user}
          onClose={() => setShowCreate(false)}
          onCreated={() => {
            setShowCreate(false);
            void reload();
          }}
        />
      )}

      {openDetails !== null && (
        <BroadcastDetailsModal id={openDetails} onClose={() => setOpenDetails(null)} onRead={() => void reload()} />
      )}
    </div>
  );
}

function CreateBroadcastModal({ user, onClose, onCreated }: { user: User; onClose: () => void; onCreated: () => void }) {
  const [users, setUsers] = useState<DirectoryUser[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ users: DirectoryUser[] }>('/api/users')
      .then((r) => setUsers(r.users.filter((u) => u.id !== user.id)))
      .catch((e) => setError(errorMessage(e)));
  }, [user.id]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return users;
    return users.filter((u) => u.login.toLowerCase().includes(needle) || u.displayName.toLowerCase().includes(needle));
  }, [users, search]);

  async function submit(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await api('/api/broadcasts', { method: 'POST', body: { title: title.trim(), body: body.trim(), userIds: selected } });
      toast('Рассылка отправлена', 'success');
      onCreated();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Новая рассылка" onClose={onClose} wide>
      <label className="field">
        <span>Заголовок</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="Например: Общее собрание" />
      </label>
      <label className="field">
        <span>Текст</span>
        <textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={4000} rows={4} placeholder="Текст рассылки…" />
      </label>

      <div className="search-box">
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Поиск получателей" />
      </div>
      <div className="picker-actions">
        <button type="button" className="button subtle small" onClick={() => setSelected(filtered.map((u) => u.id))}>
          Выбрать всех
        </button>
        <button type="button" className="button subtle small" onClick={() => setSelected([])}>
          Снять выбор
        </button>
        <span className="muted small">Выбрано: {selected.length}</span>
      </div>
      <ul className="user-picker">
        {filtered.map((u) => (
          <li key={u.id}>
            <button
              type="button"
              className={classNames('picker-item', selected.includes(u.id) && 'selected')}
              onClick={() => setSelected((prev) => (prev.includes(u.id) ? prev.filter((x) => x !== u.id) : [...prev, u.id]))}
            >
              <Avatar id={u.id} name={u.displayName} size={32} />
              <span className="picker-text">
                <strong>{u.displayName}</strong>
                <span className="muted small">{u.login}</span>
              </span>
              {selected.includes(u.id) && <Check size={15} />}
            </button>
          </li>
        ))}
      </ul>

      {error && <p className="form-error">{error}</p>}

      <div className="modal-actions">
        <button type="button" className="button" onClick={onClose}>Отмена</button>
        <button type="button" className="button primary" disabled={busy || !title.trim() || !body.trim() || selected.length === 0} onClick={() => void submit()}>
          <Send size={15} /> {busy ? 'Отправка…' : `Отправить (${selected.length})`}
        </button>
      </div>
    </Modal>
  );
}

function BroadcastDetailsModal({ id, onClose, onRead }: { id: number; onClose: () => void; onRead: () => void }) {
  const [details, setDetails] = useState<BroadcastDetails | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ broadcast: BroadcastDetails }>(`/api/broadcasts/${id}`)
      .then((r) => setDetails(r.broadcast))
      .catch((e) => setError(errorMessage(e)));
  }, [id]);

  if (error) return <Modal title="Рассылка" onClose={onClose}><p className="form-error">{error}</p></Modal>;
  if (!details) return <Modal title="Рассылка" onClose={onClose}><Spinner /></Modal>;

  return (
    <Modal title={details.title} onClose={onClose} wide>
      <p className="muted small">
        {details.authorName} · {formatDateTime(details.createdAt)}
      </p>
      <p className="broadcast-body">{details.body}</p>

      {details.isAuthor && (
        <>
          <h4 className="section-subtitle">Подтверждения прочтения ({details.readCount}/{details.recipients.length})</h4>
          <ul className="member-list">
            {details.recipients.map((recipient) => (
              <li key={recipient.userId} className="member-item">
                <Avatar id={recipient.userId} name={recipient.displayName} size={32} />
                <span className="picker-text">
                  <strong>{recipient.displayName}</strong>
                  <span className="muted small">
                    {recipient.readAt ? `прочитано ${formatDateTime(recipient.readAt)}` : 'ещё не прочитано'}
                  </span>
                </span>
                {recipient.readAt ? <CheckCheck size={16} className="icon-success" /> : <span className="muted small">—</span>}
              </li>
            ))}
          </ul>
        </>
      )}
    </Modal>
  );
}
