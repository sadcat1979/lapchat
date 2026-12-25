import { useCallback, useEffect, useRef, useState } from 'react';
import { Archive, Building2, Download, FileText, Plus, RefreshCw, ShieldCheck, Trash2, Upload, Users } from 'lucide-react';
import { api, clearTokens, downloadBackup, errorMessage, importBackup } from '../api';
import { toast } from '../toast';
import type {
  AdminStats,
  AdminUser,
  AuditEntry,
  BackupImportResult,
  BackupInfo,
  Department,
  Role,
} from '../types';
import { Avatar, Modal, Spinner } from './common';
import { classNames, formatBytes, formatDateTime } from '../utils';

type AdminTab = 'stats' | 'users' | 'departments' | 'audit' | 'backup';

export function AdminView() {
  const [tab, setTab] = useState<AdminTab>('stats');

  return (
    <div className="view-container">
      <header className="view-header">
        <h2>
          <ShieldCheck size={20} /> Панель администратора
        </h2>
      </header>

      <div className="auth-tabs compact">
        {([
          ['stats', 'Сводка'],
          ['users', 'Пользователи'],
          ['departments', 'Отделы'],
          ['audit', 'Журнал'],
          ['backup', 'Резервные копии'],
        ] as Array<[AdminTab, string]>).map(([id, label]) => (
          <button key={id} type="button" className={classNames('auth-tab', tab === id && 'active')} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'stats' && <StatsTab />}
      {tab === 'users' && <UsersTab />}
      {tab === 'departments' && <DepartmentsTab />}
      {tab === 'audit' && <AuditTab />}
      {tab === 'backup' && <BackupTab />}
    </div>
  );
}

function StatsTab() {
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await api<{ stats: AdminStats }>('/api/admin/stats');
      setStats(result.stats);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <p className="form-error">{error}</p>;
  if (!stats) return <Spinner label="Загрузка сводки…" />;

  const cards: Array<[string, string | number]> = [
    ['Пользователи', stats.users],
    ['Активные', stats.activeUsers],
    ['Сейчас в сети', stats.onlineUsers],
    ['Отделы', stats.departments],
    ['Чаты', stats.chats],
    ['Сообщения', stats.messages],
    ['Файлы', `${stats.files} (${formatBytes(stats.fileBytes)})`],
    ['Рассылки', stats.broadcasts],
    ['Активные комнаты', stats.activeRooms],
    ['Темы форума', stats.forumTopics],
    ['Карточек канбана', stats.kanbanCards],
  ];

  return (
    <div className="stats-grid">
      {cards.map(([label, value]) => (
        <div key={label} className="stat-card">
          <span className="stat-value">{value}</span>
          <span className="muted small">{label}</span>
        </div>
      ))}
      <div className="stat-actions">
        <button type="button" className="button" onClick={() => void load()}>
          <RefreshCw size={15} /> Обновить
        </button>
      </div>
    </div>
  );
}

interface DirectoryUser {
  id: number;
  login: string;
  displayName: string;
}

function UsersTab() {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<AdminUser | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const result = await api<{ users: AdminUser[] }>('/api/admin/users');
      setUsers(result.users);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function toggleActive(user: AdminUser): Promise<void> {
    try {
      await api(`/api/admin/users/${user.id}`, { method: 'PATCH', body: { isActive: !user.isActive } });
      toast(user.isActive ? 'Пользователь деактивирован' : 'Пользователь активирован', 'success');
      void reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  }

  if (loading) return <Spinner label="Загрузка пользователей…" />;

  return (
    <div>
      <div className="header-actions" style={{ marginBottom: 12 }}>
        <button type="button" className="button primary" onClick={() => setShowCreate(true)}>
          <Plus size={16} /> Добавить пользователя
        </button>
      </div>
      {error && <p className="form-error">{error}</p>}
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Сотрудник</th>
              <th>Логин</th>
              <th>Отдел</th>
              <th>Роль</th>
              <th>Статус</th>
              <th>Последний вход</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {users.map((user) => (
              <tr key={user.id} className={classNames(!user.isActive && 'row-muted')}>
                <td>
                  <span className="table-user">
                    <Avatar id={user.id} name={user.displayName} size={30} />
                    {user.displayName}
                  </span>
                </td>
                <td>{user.login}</td>
                <td>{user.departmentName ?? '—'}</td>
                <td>
                  <span className={classNames('role-chip', user.role)}>{user.role === 'admin' ? 'админ' : 'пользователь'}</span>
                </td>
                <td>
                  <span className={classNames('status-chip', user.isActive ? 'on' : 'off')}>
                    {user.isActive ? 'активен' : 'отключён'}
                  </span>
                </td>
                <td className="muted small">{user.lastSeenAt ? formatDateTime(user.lastSeenAt) : '—'}</td>
                <td className="table-actions">
                  <button type="button" className="button subtle small" onClick={() => setEditing(user)}>
                    Изменить
                  </button>
                  <button type="button" className={classNames('button subtle small', user.isActive && 'danger')} onClick={() => void toggleActive(user)}>
                    {user.isActive ? 'Отключить' : 'Включить'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {showCreate && <UserModal onClose={() => setShowCreate(false)} onSaved={() => { setShowCreate(false); void reload(); }} />}
      {editing && <UserModal user={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void reload(); }} />}
    </div>
  );
}

function UserModal({ user, onClose, onSaved }: { user?: AdminUser; onClose: () => void; onSaved: () => void }) {
  const isEdit = Boolean(user);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [login, setLogin] = useState(user?.login ?? '');
  const [displayName, setDisplayName] = useState(user?.displayName ?? '');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>(user?.role ?? 'user');
  const [departmentId, setDepartmentId] = useState<number | ''>(user?.departmentId ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ departments: Department[] }>('/api/admin/departments')
      .then((r) => setDepartments(r.departments))
      .catch(() => undefined);
  }, []);

  async function submit(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      if (isEdit && user) {
        const body: Record<string, unknown> = {
          displayName: displayName.trim(),
          role,
          departmentId: departmentId === '' ? null : Number(departmentId),
        };
        if (password.trim()) body.password = password;
        await api(`/api/admin/users/${user.id}`, { method: 'PATCH', body });
      } else {
        await api('/api/admin/users', {
          method: 'POST',
          body: {
            login: login.trim(),
            displayName: displayName.trim(),
            password,
            role,
            departmentId: departmentId === '' ? null : Number(departmentId),
          },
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
    <Modal title={isEdit ? `Изменить: ${user?.login}` : 'Новый пользователь'} onClose={onClose}>
      {!isEdit && (
        <label className="field">
          <span>Логин</span>
          <input value={login} onChange={(e) => setLogin(e.target.value)} maxLength={32} placeholder="ivanov" autoFocus />
        </label>
      )}
      <label className="field">
        <span>Имя и фамилия</span>
        <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={64} />
      </label>
      <label className="field">
        <span>{isEdit ? 'Новый пароль (не обязательно)' : 'Пароль'}</span>
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} maxLength={128} autoComplete="new-password" />
      </label>
      <label className="field">
        <span>Роль</span>
        <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
          <option value="user">Пользователь</option>
          <option value="admin">Администратор</option>
        </select>
      </label>
      <label className="field">
        <span>Отдел</span>
        <select value={departmentId} onChange={(e) => setDepartmentId(e.target.value ? Number(e.target.value) : '')}>
          <option value="">— без отдела —</option>
          {departments.map((d) => (
            <option key={d.id} value={d.id}>{d.name}</option>
          ))}
        </select>
      </label>
      {error && <p className="form-error">{error}</p>}
      <div className="modal-actions">
        <button type="button" className="button" onClick={onClose}>Отмена</button>
        <button
          type="button"
          className="button primary"
          disabled={busy || !displayName.trim() || (!isEdit && (!login.trim() || password.length < 8))}
          onClick={() => void submit()}
        >
          {busy ? 'Сохранение…' : 'Сохранить'}
        </button>
      </div>
    </Modal>
  );
}

function DepartmentsTab() {
  const [departments, setDepartments] = useState<Department[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const result = await api<{ departments: Department[] }>('/api/admin/departments');
      setDepartments(result.departments);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function remove(id: number): Promise<void> {
    try {
      await api(`/api/admin/departments/${id}`, { method: 'DELETE' });
      toast('Отдел удалён', 'success');
      void reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  }

  if (loading) return <Spinner label="Загрузка отделов…" />;

  const byId = new Map(departments.map((d) => [d.id, d]));

  return (
    <div>
      <div className="header-actions" style={{ marginBottom: 12 }}>
        <button type="button" className="button primary" onClick={() => setShowCreate(true)}>
          <Plus size={16} /> Добавить отдел
        </button>
      </div>
      {error && <p className="form-error">{error}</p>}
      {departments.length === 0 ? (
        <p className="muted">Отделов пока нет. Создайте первый отдел.</p>
      ) : (
        <ul className="dept-list">
          {departments.map((dept) => (
            <li key={dept.id} className="dept-item" style={{ marginLeft: dept.parent_id ? 0 : 0 }}>
              <Building2 size={16} />
              <span className="dept-name">
                {dept.parent_id && byId.get(dept.parent_id) ? (
                  <span className="muted small">внутри «{byId.get(dept.parent_id)?.name}» · </span>
                ) : null}
                {dept.name}
              </span>
              <span className="muted small">{dept.employeeCount} сотр.</span>
              <button type="button" className="icon-button small danger" title="Удалить" onClick={() => void remove(dept.id)}>
                <Trash2 size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}

      {showCreate && (
        <DepartmentModal
          departments={departments}
          onClose={() => setShowCreate(false)}
          onSaved={() => {
            setShowCreate(false);
            void reload();
          }}
        />
      )}
    </div>
  );
}

function DepartmentModal({
  departments,
  onClose,
  onSaved,
}: {
  departments: Department[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState('');
  const [parentId, setParentId] = useState<number | ''>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await api('/api/admin/departments', {
        method: 'POST',
        body: { name: name.trim(), parentId: parentId === '' ? null : Number(parentId) },
      });
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Новый отдел" onClose={onClose}>
      <label className="field">
        <span>Название</span>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />
      </label>
      <label className="field">
        <span>Родительский отдел</span>
        <select value={parentId} onChange={(e) => setParentId(e.target.value ? Number(e.target.value) : '')}>
          <option value="">— верхний уровень —</option>
          {departments.map((d) => (
            <option key={d.id} value={d.id}>{d.name}</option>
          ))}
        </select>
      </label>
      {error && <p className="form-error">{error}</p>}
      <div className="modal-actions">
        <button type="button" className="button" onClick={onClose}>Отмена</button>
        <button type="button" className="button primary" disabled={busy || !name.trim()} onClick={() => void submit()}>
          Создать
        </button>
      </div>
    </Modal>
  );
}

function AuditTab() {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [actionFilter, setActionFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const limit = 50;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
      if (actionFilter.trim()) params.set('action', actionFilter.trim());
      const result = await api<{ entries: AuditEntry[]; total: number }>(`/api/admin/audit?${params.toString()}`);
      setEntries(result.entries);
      setTotal(result.total);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [offset, actionFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <div className="header-actions" style={{ marginBottom: 12 }}>
        <input
          className="text-input"
          value={actionFilter}
          onChange={(e) => {
            setOffset(0);
            setActionFilter(e.target.value);
          }}
          placeholder="Фильтр по действию, напр. message.send"
          style={{ maxWidth: 320 }}
        />
        <button type="button" className="button" onClick={() => void load()}>
          <RefreshCw size={15} /> Обновить
        </button>
      </div>
      {error && <p className="form-error">{error}</p>}
      {loading ? (
        <Spinner label="Загрузка журнала…" />
      ) : (
        <>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Время</th>
                  <th>Пользователь</th>
                  <th>Действие</th>
                  <th>Детали</th>
                  <th>IP</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => (
                  <tr key={entry.id}>
                    <td className="muted small">{formatDateTime(entry.createdAt)}</td>
                    <td>{entry.userLogin ?? '—'}</td>
                    <td><span className="audit-action">{entry.action}</span></td>
                    <td className="muted small audit-details">{entry.details}</td>
                    <td className="muted small">{entry.ip ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="pagination">
            <button type="button" className="button subtle small" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - limit))}>
              Назад
            </button>
            <span className="muted small">
              {offset + 1}–{Math.min(offset + limit, total)} из {total}
            </span>
            <button type="button" className="button subtle small" disabled={offset + limit >= total} onClick={() => setOffset(offset + limit)}>
              Вперёд
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function BackupTab() {
  const [info, setInfo] = useState<BackupInfo | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BackupImportResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api<BackupInfo>('/api/admin/backup/info')
      .then(setInfo)
      .catch((e) => setError(errorMessage(e)));
  }, []);

  async function handleExport(): Promise<void> {
    setExporting(true);
    setError(null);
    try {
      await downloadBackup();
      toast('Резервная копия скачана', 'success');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setExporting(false);
    }
  }

  async function handleImport(): Promise<void> {
    if (!file || importing) return;
    const confirmed = window.confirm(
      'Импорт заменит ВСЕ данные на этом сервере (пользователей, чаты, сообщения, файлы, рассылки, форум, канбан) данными из архива.\n\n' +
        'Текущие данные будут удалены без возможности отмены. Продолжить?',
    );
    if (!confirmed) return;
    setImporting(true);
    setError(null);
    try {
      const res = await importBackup(file);
      setResult(res);
      toast('Данные импортированы. Войдите заново.', 'success');
      // The imported database may contain a different set of sessions — sign the user out.
      window.setTimeout(() => {
        clearTokens();
        window.dispatchEvent(new Event('cm:logout'));
      }, 2500);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setImporting(false);
    }
  }

  return (
    <div>
      <div className="backup-grid">
        <section className="backup-card">
          <h3>
            <Download size={18} /> Экспорт (резервная копия)
          </h3>
          <p>
            Скачивает один ZIP-архив со всей базой данных и файлами: пользователи, отделы, чаты, сообщения, вложения, рассылки,
            форум, канбан. Архив можно загрузить на другой сервер.
          </p>
          {info && (
            <p className="small">
              Текущие данные: {info.stats.users} польз., {info.stats.chats} чатов, {info.stats.messages} сообщений, {info.stats.files}{' '}
              файлов ({formatBytes(info.stats.fileBytes)}). Схема БД: v{info.schemaVersion}.
            </p>
          )}
          <button type="button" className="button primary" disabled={exporting} onClick={() => void handleExport()}>
            <Archive size={15} /> {exporting ? 'Создание архива…' : 'Скачать резервную копию'}
          </button>
        </section>

        <section className="backup-card danger">
          <h3>
            <Upload size={18} /> Импорт (перенос на этот сервер)
          </h3>
          <p>
            Загружает резервную копию, созданную на этом или другом сервере, и <strong>заменяет все текущие данные</strong>. Перед
            импортом рекомендуется скачать резервную копию текущего состояния.
          </p>
          <div className="backup-file">
            <input
              ref={fileInputRef}
              type="file"
              accept=".zip,application/zip"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setResult(null);
                setError(null);
              }}
            />
          </div>
          {info && file && file.size > info.maxArchiveBytes && (
            <p className="form-error">Файл больше допустимого размера ({formatBytes(info.maxArchiveBytes)}).</p>
          )}
          <button
            type="button"
            className="button danger"
            disabled={!file || importing || Boolean(info && file.size > info.maxArchiveBytes)}
            onClick={() => void handleImport()}
          >
            <Upload size={15} /> {importing ? 'Импорт…' : 'Импортировать и заменить данные'}
          </button>
        </section>
      </div>

      {error && <p className="form-error">{error}</p>}
      {result && (
        <div className="backup-result">
          <strong>Импорт завершён</strong>
          Данные из архива от {formatDateTime(result.createdAt)} применены: {result.stats.users} пользователей, {result.stats.chats} чатов,{' '}
          {result.stats.messages} сообщений, {result.stats.files} файлов ({result.filesRestored} восстановлено из архива),{' '}
          {result.stats.broadcasts} рассылок, {result.stats.forumTopics} тем форума, {result.stats.kanbanCards} карточек канбана.
          {result.missingFiles.length > 0 && <> Вложений без файлов в архиве: {result.missingFiles.length}.</>}
          <div className="muted small" style={{ marginTop: 6 }}>
            Сейчас произойдёт выход из учётной записи — войдите снова с логином и паролем из импортированной базы.
          </div>
        </div>
      )}
    </div>
  );
}
