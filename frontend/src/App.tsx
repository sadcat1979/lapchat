import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BellRing,
  KanbanSquare,
  LogOut,
  MessagesSquare,
  MessageSquareMore,
  Network,
  PhoneCall,
  ShieldCheck,
  type LucideIcon,
} from 'lucide-react';
import { api, clearTokens, getAccessToken } from './api';
import { AuthPage } from './components/AuthPage';
import { Toasts } from './components/common';
import { ChatsView } from './components/ChatsView';
import { ContactsView } from './components/ContactsView';
import { BroadcastsView } from './components/BroadcastsView';
import { KanbanView } from './components/KanbanView';
import { ForumView } from './components/ForumView';
import { RoomsView } from './components/RoomsView';
import { AdminView } from './components/AdminView';
import { createRealtimeClient } from './realtime';
import { RealtimeProvider } from './realtime';
import { desktop } from './desktop';
import type { RealtimeClient } from './socket';
import type { BroadcastInboxItem, ChatSummary, Message, SectionId, User } from './types';
import { classNames } from './utils';

const NAV_ITEMS: Array<{ id: SectionId; label: string; icon: LucideIcon; adminOnly?: boolean }> = [
  { id: 'chats', label: 'Чаты', icon: MessagesSquare },
  { id: 'contacts', label: 'Контакты', icon: Network },
  { id: 'broadcasts', label: 'Рассылки', icon: BellRing },
  { id: 'kanban', label: 'Канбан', icon: KanbanSquare },
  { id: 'forum', label: 'Форум', icon: MessageSquareMore },
  { id: 'rooms', label: 'Звонки', icon: PhoneCall },
  { id: 'admin', label: 'Админ', icon: ShieldCheck, adminOnly: true },
];

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [checking, setChecking] = useState(true);
  const [section, setSection] = useState<SectionId>('chats');
  const [online, setOnline] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [client, setClient] = useState<RealtimeClient | null>(null);
  const clientRef = useRef<RealtimeClient | null>(null);
  const [openChatId, setOpenChatId] = useState<number | null>(null);
  const handleOpenChatHandled = useCallback(() => setOpenChatId(null), []);

  const logout = useCallback(() => {
    clientRef.current?.stop();
    clientRef.current = null;
    clearTokens();
    setUser(null);
    setSection('chats');
  }, []);

  // Restore session on load.
  useEffect(() => {
    let cancelled = false;
    async function restore(): Promise<void> {
      if (!getAccessToken()) {
        setChecking(false);
        return;
      }
      try {
        const result = await api<{ user: User }>('/api/me');
        if (!cancelled) setUser(result.user);
      } catch {
        clearTokens();
      } finally {
        if (!cancelled) setChecking(false);
      }
    }
    void restore();
    return () => {
      cancelled = true;
    };
  }, []);

  // Global logout event fired by the API layer when the refresh fails.
  useEffect(() => {
    window.addEventListener('cm:logout', logout);
    return () => window.removeEventListener('cm:logout', logout);
  }, [logout]);

  // Desktop shell: a click on a native notification opens the chat or the broadcasts section.
  useEffect(() => {
    const bridge = desktop;
    if (!bridge) return;
    const offChat = bridge.onOpenChat((chatId) => {
      setSection('chats');
      setOpenChatId(chatId);
    });
    const offSection = bridge.onOpenSection((target) => {
      if (NAV_ITEMS.some((item) => item.id === target)) setSection(target as SectionId);
    });
    return () => {
      offChat();
      offSection();
    };
  }, []);

  // Manage the realtime connection lifecycle.
  useEffect(() => {
    if (!user) return;
    const client = createRealtimeClient();
    clientRef.current = client;
    setClient(client);
    const unsubscribeStatus = client.onStatus(setOnline);
    client.start();
    return () => {
      unsubscribeStatus();
      client.stop();
      if (clientRef.current === client) clientRef.current = null;
      setClient(null);
    };
  }, [user]);

  const realtimeValue = useMemo(() => (client ? { client, online } : null), [client, online]);

  // Desktop shell: native Windows notifications for incoming messages/broadcasts and the unread counter in the tray.
  useEffect(() => {
    const bridge = desktop;
    if (!bridge || !client || !user) return;
    let timer: number | null = null;
    const refreshUnread = (): void => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        api<{ chats: ChatSummary[] }>('/api/chats')
          .then((result) => bridge.setUnread(result.chats.reduce((sum, chat) => sum + chat.unreadCount, 0)))
          .catch(() => undefined);
      }, 250);
    };
    const windowActive = (): boolean => document.hasFocus() && document.visibilityState === 'visible';

    const offMessage = client.on('message:new', (message: Message) => {
      refreshUnread();
      if (message.senderId === user.id || windowActive()) return;
      const body = message.kind === 'file' ? `📎 ${message.file?.name ?? 'Файл'}` : message.body.slice(0, 180);
      bridge.notify({ title: message.senderName, body: body || 'Новое сообщение', chatId: message.chatId });
    });
    const offBroadcast = client.on('broadcast:new', (broadcast: BroadcastInboxItem) => {
      if (windowActive()) return;
      bridge.notify({
        title: `Рассылка: ${broadcast.title}`,
        body: `${broadcast.authorName}: ${broadcast.body.slice(0, 160)}`,
        broadcastId: broadcast.id,
      });
    });
    const offRead = client.on('message:read', refreshUnread);
    const offChatNew = client.on('chat:new', refreshUnread);
    const offChatUpdated = client.on('chat:updated', refreshUnread);
    const offChatRemoved = client.on('chat:removed', refreshUnread);
    refreshUnread();

    return () => {
      offMessage();
      offBroadcast();
      offRead();
      offChatNew();
      offChatUpdated();
      offChatRemoved();
      if (timer !== null) window.clearTimeout(timer);
      bridge.setUnread(0);
    };
  }, [client, user]);

  if (checking) {
    return (
      <div className="auth-page">
        <div className="auth-card center">
          <span className="spinner" />
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <>
        <AuthPage onAuthenticated={setUser} />
        <Toasts />
      </>
    );
  }

  if (!realtimeValue) return null;

  const visibleItems = NAV_ITEMS.filter((item) => !item.adminOnly || user.role === 'admin');

  return (
    <RealtimeProvider value={realtimeValue}>
      <div className="app-shell">
        <aside className={classNames('sidebar', mobileNavOpen && 'open')}>
          <div className="sidebar-header">
            <MessagesSquare size={22} />
            <span className="sidebar-title">ЛапЧат</span>
          </div>
          <nav className="sidebar-nav">
            {visibleItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className={classNames('nav-item', section === item.id && 'active')}
                onClick={() => {
                  setSection(item.id);
                  setMobileNavOpen(false);
                }}
              >
                <item.icon size={18} />
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
          <div className="sidebar-footer">
            <div className="user-chip">
              <span className="avatar" style={{ width: 34, height: 34, background: '#4f46e5', fontSize: 13 }}>
                {user.displayName.slice(0, 1).toUpperCase()}
              </span>
              <div className="user-chip-text">
                <strong>{user.displayName}</strong>
                <span className={classNames('presence', online ? 'on' : 'off')}>
                  {online ? 'на связи' : 'не в сети'}
                </span>
              </div>
            </div>
            <button type="button" className="icon-button" onClick={logout} title="Выйти" aria-label="Выйти">
              <LogOut size={17} />
            </button>
          </div>
        </aside>

        {mobileNavOpen && <div className="sidebar-backdrop" onClick={() => setMobileNavOpen(false)} />}

        <main className="main-area">
          <header className="mobile-header">
            <button
              type="button"
              className="icon-button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Открыть меню"
            >
              <MessagesSquare size={20} />
            </button>
            <span className="sidebar-title">{NAV_ITEMS.find((i) => i.id === section)?.label}</span>
            <span className={classNames('presence-dot', online ? 'on' : 'off')} title={online ? 'На связи' : 'Не в сети'} />
          </header>

          {section === 'chats' && (
            <ChatsView user={user} openChatId={openChatId} onOpenChatHandled={handleOpenChatHandled} />
          )}
          {section === 'contacts' && <ContactsView />}
          {section === 'broadcasts' && <BroadcastsView user={user} />}
          {section === 'kanban' && <KanbanView user={user} />}
          {section === 'forum' && <ForumView user={user} />}
          {section === 'rooms' && <RoomsView user={user} />}
          {section === 'admin' && user.role === 'admin' && <AdminView />}
        </main>
      </div>
      <Toasts />
    </RealtimeProvider>
  );
}
