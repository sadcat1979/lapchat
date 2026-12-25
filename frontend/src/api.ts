import type { BackupImportResult } from './types';

const ACCESS_KEY = 'cm_access_token';
const REFRESH_KEY = 'cm_refresh_token';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function getAccessToken(): string | null {
  return localStorage.getItem(ACCESS_KEY);
}

export function getRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_KEY);
}

export function setTokens(tokens: { accessToken: string; refreshToken: string }): void {
  localStorage.setItem(ACCESS_KEY, tokens.accessToken);
  localStorage.setItem(REFRESH_KEY, tokens.refreshToken);
}

export function clearTokens(): void {
  localStorage.removeItem(ACCESS_KEY);
  localStorage.removeItem(REFRESH_KEY);
  clearPreviewCache();
}

let refreshInFlight: Promise<boolean> | null = null;

/** Refreshes the token pair (single-flight). Returns false when the session is gone. */
export function refreshTokensNow(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      const refreshToken = getRefreshToken();
      if (!refreshToken) return false;
      try {
        const res = await fetch('/api/auth/refresh', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken }),
        });
        if (!res.ok) {
          return false;
        }
        const data = (await res.json()) as { accessToken: string; refreshToken: string };
        setTokens(data);
        return true;
      } catch {
        return false;
      }
    })().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

export interface ApiOptions {
  method?: string;
  body?: unknown;
  formData?: FormData;
  auth?: boolean;
}

async function rawFetch(path: string, options: ApiOptions, withAuth: boolean): Promise<Response> {
  const headers: Record<string, string> = {};
  if (withAuth) {
    const token = getAccessToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }
  let body: BodyInit | undefined;
  if (options.formData) {
    body = options.formData;
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  return fetch(path, { method: options.method ?? 'GET', headers, body });
}

export async function api<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const useAuth = options.auth !== false;
  let res = await rawFetch(path, options, useAuth);

  if (res.status === 401 && useAuth) {
    const refreshed = await refreshTokensNow();
    if (refreshed) {
      res = await rawFetch(path, options, true);
    } else {
      clearTokens();
      window.dispatchEvent(new Event('cm:logout'));
    }
  }

  if (res.status === 204) return undefined as T;

  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  if (!res.ok) {
    const error = (data as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    throw new ApiError(
      res.status,
      error?.code ?? 'REQUEST_FAILED',
      error?.message ?? `Ошибка запроса (${res.status})`,
      error?.details,
    );
  }
  return data as T;
}

// --- Files -----------------------------------------------------------------

async function fetchFileBlob(fileId: number): Promise<Blob> {
  const url = `/api/files/${fileId}/download`;
  let res = await rawFetch(url, {}, true);
  if (res.status === 401) {
    const refreshed = await refreshTokensNow();
    if (refreshed) res = await rawFetch(url, {}, true);
  }
  if (!res.ok) {
    let message = `Не удалось получить файл (${res.status})`;
    try {
      const data = await res.json();
      if (data?.error?.message) message = data.error.message;
    } catch {
      // ignore
    }
    throw new ApiError(res.status, 'FILE_ERROR', message);
  }
  return res.blob();
}

export async function downloadFile(fileId: number, fileName: string): Promise<void> {
  const blob = await fetchFileBlob(fileId);
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = fileName || `file-${fileId}`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 15000);
}

/** Downloads the full server backup archive (admin only) and saves it to disk. */
export async function downloadBackup(): Promise<void> {
  let res = await rawFetch('/api/admin/backup/export', {}, true);
  if (res.status === 401) {
    const refreshed = await refreshTokensNow();
    if (refreshed) res = await rawFetch('/api/admin/backup/export', {}, true);
  }
  if (!res.ok) {
    let message = `Не удалось создать резервную копию (${res.status})`;
    try {
      const data = await res.json();
      if (data?.error?.message) message = data.error.message;
    } catch {
      // ignore
    }
    throw new ApiError(res.status, 'BACKUP_ERROR', message);
  }
  const disposition = res.headers.get('Content-Disposition') ?? '';
  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  const asciiMatch = /filename="?([^";]+)"?/i.exec(disposition);
  let fileName = 'lapchat-backup.zip';
  if (utf8Match) {
    try {
      fileName = decodeURIComponent(utf8Match[1]);
    } catch {
      // keep default name
    }
  } else if (asciiMatch) {
    fileName = asciiMatch[1];
  }

  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
}

/** Uploads a backup archive to the server (admin only). Replaces all server data on success. */
export async function importBackup(file: File): Promise<BackupImportResult> {
  const formData = new FormData();
  formData.append('file', file);
  return api<BackupImportResult>('/api/admin/backup/import', { method: 'POST', formData });
}

const previewCache = new Map<number, string>();

export function clearPreviewCache(): void {
  for (const url of previewCache.values()) URL.revokeObjectURL(url);
  previewCache.clear();
}

/** Returns an object URL for an authenticated image preview (cached per session). */
export async function getPreviewUrl(fileId: number): Promise<string> {
  const cached = previewCache.get(fileId);
  if (cached) return cached;
  const blob = await fetchFileBlob(fileId);
  const objectUrl = URL.createObjectURL(blob);
  previewCache.set(fileId, objectUrl);
  return objectUrl;
}

export function getCachedPreviewUrl(fileId: number): string | undefined {
  return previewCache.get(fileId);
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return 'Неизвестная ошибка';
}
