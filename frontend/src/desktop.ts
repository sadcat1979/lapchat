/**
 * Мост к десктопной оболочке (Electron). В обычном браузере и PWA window.desktop отсутствует,
 * поэтому все вызовы должны проверять наличие моста.
 */

export interface DesktopNotificationPayload {
  title: string;
  body: string;
  chatId?: number;
  broadcastId?: number;
}

export interface DesktopConfig {
  serverUrl: string;
  notifications: boolean;
  error: string;
  version: string;
}

export interface DesktopBridge {
  readonly isDesktop: true;
  readonly platform: string;
  getConfig(): Promise<DesktopConfig>;
  testServer(url: string): Promise<{ ok: boolean; error?: string }>;
  connect(url: string): Promise<{ ok: boolean; error?: string }>;
  notify(payload: DesktopNotificationPayload): void;
  setUnread(count: number): void;
  onOpenChat(callback: (chatId: number) => void): () => void;
  onOpenSection(callback: (section: string) => void): () => void;
}

declare global {
  interface Window {
    desktop?: DesktopBridge;
  }
}

export const desktop: DesktopBridge | undefined = typeof window !== 'undefined' ? window.desktop : undefined;
