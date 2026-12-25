import { useEffect, useState, type FormEvent } from 'react';
import { LogIn, UserPlus } from 'lucide-react';
import { api, errorMessage, setTokens } from '../api';
import type { AuthResponse, User } from '../types';
import { classNames } from '../utils';
import { toast } from '../toast';

interface ProvidersInfo {
  local: boolean;
  ldap: { enabled: boolean };
}

export function AuthPage({ onAuthenticated }: { onAuthenticated: (user: User) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [providers, setProviders] = useState<ProvidersInfo | null>(null);

  useEffect(() => {
    api<ProvidersInfo>('/api/auth/providers', { auth: false }).then(setProviders).catch(() => undefined);
  }, []);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const path = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const body =
        mode === 'login'
          ? { login: login.trim(), password }
          : { login: login.trim(), password, displayName: displayName.trim() || login.trim() };
      const result = await api<AuthResponse>(path, { method: 'POST', body, auth: false });
      setTokens(result);
      toast(mode === 'login' ? 'Добро пожаловать!' : 'Регистрация завершена', 'success');
      onAuthenticated(result.user);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <form className="auth-card" onSubmit={submit}>
        <div className="auth-logo">
          <img src="/favicon.svg" alt="" width={56} height={56} />
          <h1>ЛапЧат</h1>
          <p className="muted">Внутренний чат, звонки и база знаний компании</p>
        </div>

        <div className="auth-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            className={classNames('auth-tab', mode === 'login' && 'active')}
            onClick={() => setMode('login')}
          >
            <LogIn size={16} /> Вход
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'register'}
            className={classNames('auth-tab', mode === 'register' && 'active')}
            onClick={() => setMode('register')}
          >
            <UserPlus size={16} /> Регистрация
          </button>
        </div>

        <label className="field">
          <span>Логин</span>
          <input
            value={login}
            onChange={(e) => setLogin(e.target.value)}
            autoComplete="username"
            required
            minLength={3}
            maxLength={32}
            placeholder="ivanov"
          />
        </label>

        {mode === 'register' && (
          <label className="field">
            <span>Имя и фамилия</span>
            <input
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              autoComplete="name"
              maxLength={64}
              placeholder="Иван Иванов"
            />
          </label>
        )}

        <label className="field">
          <span>Пароль</span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            required
            minLength={mode === 'register' ? 8 : 1}
            maxLength={128}
            placeholder="••••••••"
          />
        </label>

        {mode === 'register' && <p className="muted small">Пароль — не короче 8 символов. Логин: латиница, 3–32 символа.</p>}

        {error && <p className="form-error">{error}</p>}

        <button type="submit" className="button primary" disabled={busy}>
          {busy ? 'Подождите…' : mode === 'login' ? 'Войти' : 'Создать аккаунт'}
        </button>

        {providers && (
          <p className="muted small auth-footnote">
            {providers.ldap.enabled
              ? 'Доступен вход по логину и паролю, в том числе через LDAP/AD.'
              : 'LDAP/AD-интеграция отключена (используется локальная база пользователей).'}
          </p>
        )}
      </form>
    </div>
  );
}
