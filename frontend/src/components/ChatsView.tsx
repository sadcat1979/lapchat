import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Check,
  CheckCheck,
  File as FileIcon,
  Info,
  Paperclip,
  Plus,
  Search,
  Send,
  UserPlus,
  X,
} from 'lucide-react';
import { api, downloadFile, errorMessage, getPreviewUrl } from '../api';
import { toast } from '../toast';
import { useRealtime } from '../realtime';
import type { ChatDetails, ChatSummary, Message, User } from '../types';
import { Avatar, EmptyState, Modal, Spinner } from './common';
import { classNames, formatBytes, formatChatTime, formatDayLabel, formatTime, isImageMime, isSameDay, splitLinks } from '../utils';

interface ChatsViewProps {
  user: User;
  /** Chat to open on mount or when changed (used by desktop notification clicks). */
  openChatId?: number | null;
  onOpenChatHandled?: () => void;
}

export function ChatsView({ user, openChatId = null, onOpenChatHandled }: ChatsViewProps) {
  const { client, online } = useRealtime();
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [selectedChatId, setSelectedChatId] = useState<number | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [search, setSearch] = useState('');
  const [listLoading, setListLoading] = useState(true);
  const [showNewChat, setShowNewChat] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [mobilePane, setMobilePane] = useState<'list' | 'chat'>('list');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const historyContainerRef = useRef<HTMLDivElement>(null);

  const selectedChat = useMemo(
    () => chats.find((c) => c.id === selectedChatId) ?? null,
    [chats, selectedChatId],
  );

  const reloadChats = useCallback(async () => {
    try {
      const result = await api<{ chats: ChatSummary[] }>('/api/chats');
      setChats(result.chats);
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setListLoading(false);
    }
  }, []);

  useEffect(() => {
    void reloadChats();
  }, [reloadChats]);

  // Open a chat requested from outside (click on a desktop notification).
  useEffect(() => {
    if (openChatId === null) return;
    setSelectedChatId(openChatId);
    setMobilePane('chat');
    onOpenChatHandled?.();
  }, [openChatId, onOpenChatHandled]);

  const loadHistory = useCallback(
    async (chatId: number, before?: number, prepend = false) => {
      setLoadingHistory(true);
      try {
        const query = new URLSearchParams({ limit: '50' });
        if (before) query.set('before', String(before));
        const result = await api<{ messages: Message[]; hasMore: boolean }>(
          `/api/chats/${chatId}/messages?${query.toString()}`,
        );
        setMessages((prev) => (prepend ? [...result.messages, ...prev] : result.messages));
        setHasMore(result.hasMore);
      } catch (error) {
        toast(errorMessage(error), 'error');
      } finally {
        setLoadingHistory(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (selectedChatId === null) return;
    setMessages([]);
    setHasMore(false);
    void loadHistory(selectedChatId);
  }, [selectedChatId, loadHistory]);

  // Mark incoming messages of the open chat as read.
  const markOpenChatRead = useCallback(
    async (chatId: number, latestMessageId: number) => {
      try {
        await api(`/api/chats/${chatId}/read`, { method: 'POST', body: { messageId: latestMessageId } });
        setChats((prev) => prev.map((c) => (c.id === chatId ? { ...c, unreadCount: 0, lastReadMessageId: latestMessageId } : c)));
      } catch {
        // non-critical
      }
    },
    [],
  );

  // Realtime subscriptions.
  useEffect(() => {
    const offMessageNew = client.on('message:new', (payload: Message) => {
      if (payload.chatId === selectedChatId) {
        setMessages((prev) => (prev.some((m) => m.id === payload.id) ? prev : [...prev, payload]));
        if (payload.senderId !== user.id) {
          void markOpenChatRead(payload.chatId, payload.id);
        }
      }
      void reloadChats();
    });

    const offRead = client.on('message:read', (payload: { chatId: number; userId: number; messageIds: number[] }) => {
      if (payload.chatId !== selectedChatId) return;
      setMessages((prev) =>
        prev.map((m) =>
          payload.messageIds.includes(m.id) && !m.readBy.some((r) => r.userId === payload.userId)
            ? { ...m, readBy: [...m.readBy, { userId: payload.userId, displayName: '', readAt: new Date().toISOString() }] }
            : m,
        ),
      );
    });

    const offChatNew = client.on('chat:new', () => void reloadChats());
    const offChatUpdated = client.on('chat:updated', () => void reloadChats());
    const offChatRemoved = client.on('chat:removed', (payload: { chatId: number }) => {
      setChats((prev) => prev.filter((c) => c.id !== payload.chatId));
      setSelectedChatId((current) => (current === payload.chatId ? null : current));
    });

    return () => {
      offMessageNew();
      offRead();
      offChatNew();
      offChatUpdated();
      offChatRemoved();
    };
  }, [client, selectedChatId, user.id, markOpenChatRead, reloadChats]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'auto' });
  }, [messages.length, selectedChatId]);

  async function sendMessage(event?: FormEvent): Promise<void> {
    event?.preventDefault();
    if (selectedChatId === null || !draft.trim() || sending) return;
    setSending(true);
    try {
      const result = await api<{ message: Message }>(`/api/chats/${selectedChatId}/messages`, {
        method: 'POST',
        body: { body: draft.trim() },
      });
      setMessages((prev) => (prev.some((m) => m.id === result.message.id) ? prev : [...prev, result.message]));
      setDraft('');
      void reloadChats();
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setSending(false);
    }
  }

  async function uploadFile(file: File): Promise<void> {
    if (selectedChatId === null) return;
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const result = await api<{ message: Message }>(`/api/chats/${selectedChatId}/files`, {
        method: 'POST',
        formData,
      });
      setMessages((prev) => (prev.some((m) => m.id === result.message.id) ? prev : [...prev, result.message]));
      void reloadChats();
      toast('Файл отправлен', 'success');
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  async function loadOlder(): Promise<void> {
    if (selectedChatId === null || !hasMore || loadingHistory || messages.length === 0) return;
    const container = historyContainerRef.current;
    const previousHeight = container?.scrollHeight ?? 0;
    await loadHistory(selectedChatId, messages[0].id, true);
    requestAnimationFrame(() => {
      if (container) container.scrollTop = container.scrollHeight - previousHeight;
    });
  }

  const filteredChats = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return chats;
    return chats.filter((c) => c.title.toLowerCase().includes(needle) || c.members.some((m) => m.displayName.toLowerCase().includes(needle)));
  }, [chats, search]);

  const totalUnread = useMemo(() => chats.reduce((sum, c) => sum + c.unreadCount, 0), [chats]);

  function openChat(chatId: number): void {
    setSelectedChatId(chatId);
    setMobilePane('chat');
  }

  return (
    <div className={classNames('chats-layout', mobilePane === 'chat' && 'chat-open')}>
      <aside className="chat-list-pane">
        <div className="pane-header">
          <h2>Чаты {totalUnread > 0 && <span className="badge">{totalUnread}</span>}</h2>
          <button type="button" className="icon-button" title="Новый чат" onClick={() => setShowNewChat(true)}>
            <Plus size={18} />
          </button>
        </div>
        <div className="search-box">
          <Search size={15} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Поиск по чатам" />
        </div>

        {listLoading ? (
          <Spinner label="Загрузка чатов…" />
        ) : filteredChats.length === 0 ? (
          <EmptyState icon={<MessagesIcon />} title="Чатов пока нет" hint="Создайте диалог или групповую конференцию" />
        ) : (
          <ul className="chat-list">
            {filteredChats.map((chat) => {
              const peerName = chat.type === 'direct' ? chat.title : chat.title;
              return (
                <li key={chat.id}>
                  <button
                    type="button"
                    className={classNames('chat-item', selectedChatId === chat.id && 'active')}
                    onClick={() => openChat(chat.id)}
                  >
                    {chat.type === 'direct' && chat.peer ? (
                      <Avatar id={chat.peer.id} name={chat.peer.displayName} size={42} />
                    ) : (
                      <span className="avatar group-avatar" style={{ width: 42, height: 42 }}>
                        <UsersIcon />
                      </span>
                    )}
                    <span className="chat-item-body">
                      <span className="chat-item-top">
                        <strong>{peerName}</strong>
                        {chat.lastMessage && <time>{formatChatTime(chat.lastMessage.createdAt)}</time>}
                      </span>
                      <span className="chat-item-bottom">
                        <span className="chat-preview">
                          {chat.lastMessage
                            ? `${chat.lastMessage.senderId === user.id ? 'Вы: ' : chat.type === 'group' ? `${chat.lastMessage.senderName}: ` : ''}${
                                chat.lastMessage.kind === 'file' ? `📎 ${chat.lastMessage.file?.name ?? 'Файл'}` : chat.lastMessage.body
                              }`
                            : 'Нет сообщений'}
                        </span>
                        {chat.unreadCount > 0 && <span className="unread-badge">{chat.unreadCount}</span>}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </aside>

      <section className="chat-pane">
        {selectedChatId === null || !selectedChat ? (
          <EmptyState icon={<MessagesIcon size={44} />} title="Выберите чат" hint="Здесь появятся сообщения выбранного диалога" />
        ) : (
          <>
            <header className="chat-header">
              <button type="button" className="icon-button back-button" onClick={() => setMobilePane('list')} aria-label="Назад к списку">
                ←
              </button>
              {selectedChat.type === 'direct' && selectedChat.peer ? (
                <Avatar id={selectedChat.peer.id} name={selectedChat.peer.displayName} size={38} online={online ? undefined : undefined} />
              ) : (
                <span className="avatar group-avatar" style={{ width: 38, height: 38 }}>
                  <UsersIcon />
                </span>
              )}
              <div className="chat-header-text">
                <strong>{selectedChat.title}</strong>
                <span className="muted small">
                  {selectedChat.type === 'direct'
                    ? selectedChat.peer
                      ? `${selectedChat.peer.login} · участников: ${selectedChat.members.length}`
                      : 'Приватный диалог'
                    : `Участников: ${selectedChat.members.length}`}
                </span>
              </div>
              <button type="button" className="icon-button" title="Сведения о чате" onClick={() => setShowInfo(true)}>
                <Info size={18} />
              </button>
            </header>

            <div className="message-list" ref={historyContainerRef}>
              {hasMore && (
                <div className="load-more-wrap">
                  <button type="button" className="button subtle" onClick={() => void loadOlder()} disabled={loadingHistory}>
                    {loadingHistory ? 'Загрузка…' : 'Загрузить раньше'}
                  </button>
                </div>
              )}
              {messages.map((message, index) => {
                const showDay = index === 0 || !isSameDay(messages[index - 1].createdAt, message.createdAt);
                const mine = message.senderId === user.id;
                return (
                  <div key={message.id}>
                    {showDay && <div className="day-divider"><span>{formatDayLabel(message.createdAt)}</span></div>}
                    <MessageBubble message={message} mine={mine} isLastMine={mine && index === messages.length - 1} membersCount={selectedChat.members.length} />
                  </div>
                );
              })}
              <div ref={bottomRef} />
            </div>

            <form className="composer" onSubmit={sendMessage}>
              <input
                ref={fileInputRef}
                type="file"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void uploadFile(file);
                }}
              />
              <button
                type="button"
                className="icon-button"
                title="Прикрепить файл"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
              >
                <Paperclip size={19} />
              </button>
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void sendMessage();
                  }
                }}
                placeholder="Сообщение… (Enter — отправить, Shift+Enter — новая строка)"
                rows={1}
                maxLength={4000}
              />
              <button type="submit" className="button primary send-button" disabled={sending || !draft.trim() || uploading} title="Отправить">
                <Send size={17} />
              </button>
            </form>
          </>
        )}
      </section>

      {showNewChat && (
        <NewChatModal
          user={user}
          onClose={() => setShowNewChat(false)}
          onCreated={(chat) => {
            setShowNewChat(false);
            void reloadChats();
            openChat(chat.id);
          }}
        />
      )}

      {showInfo && selectedChat && (
        <ChatInfoModal
          chat={selectedChat}
          user={user}
          onClose={() => setShowInfo(false)}
          onChanged={() => void reloadChats()}
        />
      )}
    </div>
  );
}

function MessagesIcon({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="muted">
      <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
    </svg>
  );
}

function UsersIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  );
}

function MessageBubble({ message, mine, isLastMine, membersCount }: { message: Message; mine: boolean; isLastMine: boolean; membersCount: number }) {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState(false);

  const isImage = message.kind === 'file' && message.file && (isImageMime(message.file.mimeType) || isImageMime(message.file.name));

  useEffect(() => {
    if (!isImage || !message.file) return;
    let cancelled = false;
    getPreviewUrl(message.file.id)
      .then((url) => {
        if (!cancelled) setPreviewUrl(url);
      })
      .catch(() => {
        if (!cancelled) setPreviewError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [isImage, message.file]);

  const others = message.readBy.filter((r) => r.userId !== message.senderId);

  return (
    <div className={classNames('message-row', mine && 'mine')}>
      <div className={classNames('bubble', message.kind === 'file' && 'bubble-file')}>
        {!mine && membersCount > 2 && (
          <span className="bubble-sender">
            {message.senderName}
          </span>
        )}
        {message.kind === 'file' && message.file && (
          <div className="attachment">
            {isImage && previewUrl && (
              <a href={previewUrl} target="_blank" rel="noreferrer">
                <img src={previewUrl} alt={message.file.name} className="attachment-image" />
              </a>
            )}
            {isImage && !previewUrl && !previewError && <Spinner />}
            {(!isImage || previewError) && (
              <button
                type="button"
                className="attachment-download"
                onClick={() => void downloadFile(message.file!.id, message.file!.name)}
              >
                <FileIcon size={22} />
                <span className="attachment-name">{message.file.name}</span>
                <span className="muted small">{formatBytes(message.file.size)}</span>
              </button>
            )}
          </div>
        )}
        {message.body && (
          <p className="bubble-text">
            {splitLinks(message.body).map((chunk, i) =>
              chunk.type === 'link' ? (
                <a key={i} href={chunk.value} target="_blank" rel="noreferrer">
                  {chunk.value}
                </a>
              ) : (
                <span key={i}>{chunk.value}</span>
              ),
            )}
          </p>
        )}
        <span className="bubble-meta">
          {formatTime(message.createdAt)}
          {mine &&
            (others.length > 0 ? (
              <span className="read-ticks read" title={`Прочитано: ${others.map((r) => r.displayName).join(', ')}`}>
                <CheckCheck size={14} />
              </span>
            ) : (
              <span className="read-ticks" title="Не прочитано">
                <Check size={14} />
              </span>
            ))}
          {isLastMine && others.length > 0 && <span className="sr-only">прочитано</span>}
        </span>
      </div>
    </div>
  );
}

interface DirectoryUser {
  id: number;
  login: string;
  displayName: string;
  role: string;
  online?: boolean;
}

function NewChatModal({
  user,
  onClose,
  onCreated,
}: {
  user: User;
  onClose: () => void;
  onCreated: (chat: ChatSummary) => void;
}) {
  const [mode, setMode] = useState<'direct' | 'group'>('direct');
  const [users, setUsers] = useState<DirectoryUser[]>([]);
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [title, setTitle] = useState('');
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

  async function create(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      if (mode === 'direct') {
        const targetId = selectedIds[0];
        if (!targetId) throw new Error('Выберите собеседника');
        const result = await api<{ chat: ChatSummary }>('/api/chats/direct', { method: 'POST', body: { userId: targetId } });
        onCreated(result.chat);
      } else {
        if (!title.trim()) throw new Error('Введите название чата');
        if (selectedIds.length === 0) throw new Error('Выберите хотя бы одного участника');
        const result = await api<{ chat: ChatSummary }>('/api/chats/group', {
          method: 'POST',
          body: { title: title.trim(), memberIds: selectedIds },
        });
        onCreated(result.chat);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function toggleUser(id: number): void {
    setSelectedIds((prev) => {
      if (mode === 'direct') return [id];
      return prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
    });
  }

  return (
    <Modal title="Новый чат" onClose={onClose} wide>
      <div className="auth-tabs compact">
        <button type="button" className={classNames('auth-tab', mode === 'direct' && 'active')} onClick={() => { setMode('direct'); setSelectedIds([]); }}>
          Личный диалог
        </button>
        <button type="button" className={classNames('auth-tab', mode === 'group' && 'active')} onClick={() => { setMode('group'); setSelectedIds([]); }}>
          Групповая конференция
        </button>
      </div>

      {mode === 'group' && (
        <label className="field">
          <span>Название</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={100} placeholder="Например: Проект X" />
        </label>
      )}

      <div className="search-box">
        <Search size={15} />
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Поиск сотрудника" />
      </div>

      <ul className="user-picker">
        {filtered.map((u) => (
          <li key={u.id}>
            <button type="button" className={classNames('picker-item', selectedIds.includes(u.id) && 'selected')} onClick={() => toggleUser(u.id)}>
              <Avatar id={u.id} name={u.displayName} size={34} />
              <span className="picker-text">
                <strong>{u.displayName}</strong>
                <span className="muted small">{u.login}</span>
              </span>
              {selectedIds.includes(u.id) && <Check size={16} />}
            </button>
          </li>
        ))}
        {filtered.length === 0 && <li className="muted" style={{ padding: 12 }}>Никого не найдено</li>}
      </ul>

      {error && <p className="form-error">{error}</p>}

      <div className="modal-actions">
        <button type="button" className="button" onClick={onClose}>
          Отмена
        </button>
        <button
          type="button"
          className="button primary"
          disabled={busy || (mode === 'direct' ? selectedIds.length !== 1 : selectedIds.length === 0 || !title.trim())}
          onClick={() => void create()}
        >
          {busy ? 'Создание…' : mode === 'direct' ? 'Начать диалог' : `Создать (${selectedIds.length})`}
        </button>
      </div>
    </Modal>
  );
}

function ChatInfoModal({
  chat,
  user,
  onClose,
  onChanged,
}: {
  chat: ChatSummary;
  user: User;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [details, setDetails] = useState<ChatDetails>(chat);
  const [adding, setAdding] = useState(false);
  const [candidates, setCandidates] = useState<DirectoryUser[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ chat: ChatDetails }>(`/api/chats/${chat.id}`)
      .then((r) => setDetails(r.chat))
      .catch((e) => toast(errorMessage(e), 'error'));
  }, [chat.id]);

  async function openAdd(): Promise<void> {
    setAdding(true);
    try {
      const memberIds = new Set(details.members.map((m) => m.id));
      const result = await api<{ users: DirectoryUser[] }>('/api/users');
      setCandidates(result.users.filter((u) => !memberIds.has(u.id)));
      setSelected([]);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  }

  async function addMembers(): Promise<void> {
    if (selected.length === 0) return;
    setBusy(true);
    try {
      const result = await api<{ chat: ChatDetails }>(`/api/chats/${chat.id}/members`, {
        method: 'POST',
        body: { userIds: selected },
      });
      setDetails(result.chat);
      setAdding(false);
      onChanged();
      toast('Участники добавлены', 'success');
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function removeMember(memberId: number): Promise<void> {
    try {
      await api(`/api/chats/${chat.id}/members/${memberId}`, { method: 'DELETE' });
      const result = await api<{ chat: ChatDetails }>(`/api/chats/${chat.id}`);
      setDetails(result.chat);
      onChanged();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  }

  const canManage = details.type === 'group' && details.myRole === 'owner';

  return (
    <Modal title={details.title} onClose={onClose}>
      <p className="muted small">
        {details.type === 'direct' ? 'Приватный диалог' : 'Групповая конференция'} · создан {formatChatTime(details.createdAt)}
      </p>
      <h4 className="section-subtitle">Участники ({details.members.length})</h4>
      <ul className="member-list">
        {details.members.map((member) => (
          <li key={member.id} className="member-item">
            <Avatar id={member.id} name={member.displayName} size={34} />
            <span className="picker-text">
              <strong>
                {member.displayName}
                {member.id === user.id ? ' (вы)' : ''}
              </strong>
              <span className="muted small">{member.login}{member.role === 'owner' ? ' · владелец' : ''}</span>
            </span>
            {canManage && member.id !== user.id && (
              <button type="button" className="icon-button danger" title="Удалить из чата" onClick={() => void removeMember(member.id)}>
                <X size={16} />
              </button>
            )}
          </li>
        ))}
      </ul>

      {details.type === 'group' && (
        <>
          {canManage && !adding && (
            <button type="button" className="button" onClick={() => void openAdd()}>
              <UserPlus size={16} /> Добавить участников
            </button>
          )}
          {adding && (
            <div className="add-members">
              <ul className="user-picker">
                {candidates.map((u) => (
                  <li key={u.id}>
                    <button
                      type="button"
                      className={classNames('picker-item', selected.includes(u.id) && 'selected')}
                      onClick={() => setSelected((prev) => (prev.includes(u.id) ? prev.filter((x) => x !== u.id) : [...prev, u.id]))}
                    >
                      <Avatar id={u.id} name={u.displayName} size={30} />
                      <span className="picker-text">
                        <strong>{u.displayName}</strong>
                        <span className="muted small">{u.login}</span>
                      </span>
                      {selected.includes(u.id) && <Check size={15} />}
                    </button>
                  </li>
                ))}
                {candidates.length === 0 && <li className="muted" style={{ padding: 8 }}>Все сотрудники уже в чате</li>}
              </ul>
              <div className="modal-actions">
                <button type="button" className="button" onClick={() => setAdding(false)}>Отмена</button>
                <button type="button" className="button primary" disabled={busy || selected.length === 0} onClick={() => void addMembers()}>
                  Добавить
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
