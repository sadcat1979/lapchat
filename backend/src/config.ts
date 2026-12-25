import path from 'node:path';
import { randomBytes } from 'node:crypto';

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface LdapConfig {
  enabled: boolean;
  url: string;
  baseDn: string;
  bindDn: string;
  bindPassword: string;
  userFilter: string;
}

export interface Config {
  env: string;
  host: string;
  port: number;
  dbPath: string;
  filesDir: string;
  maxFileSize: number;
  maxBackupSize: number;
  jwtSecret: string;
  accessTokenTtlSec: number;
  refreshTokenTtlSec: number;
  corsOrigin: string;
  adminLogin: string;
  adminPassword: string;
  companyName: string;
  iceServers: IceServer[];
  ldap: LdapConfig;
  logRequests: boolean;
  jwtSecretGenerated: boolean;
}

function intFromEnv(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseIceServers(raw: string | undefined): IceServer[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((s) => s && typeof s === 'object' && 'urls' in s) as IceServer[];
    }
  } catch {
    // fall through to default
  }
  return [];
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<Config> = {}): Config {
  const nodeEnv = env.NODE_ENV || 'development';
  const dataDir = env.DATA_DIR || path.resolve(process.cwd(), 'data');
  const generatedSecret = randomBytes(32).toString('hex');
  const maxFileSizeMb = intFromEnv(env.MAX_FILE_SIZE_MB, 200);

  const config: Config = {
    env: nodeEnv,
    host: env.HOST || '0.0.0.0',
    port: intFromEnv(env.PORT, 3000),
    dbPath: env.DB_PATH || path.join(dataDir, 'messenger.db'),
    filesDir: env.FILES_DIR || path.join(dataDir, 'files'),
    maxFileSize: maxFileSizeMb * 1024 * 1024,
    maxBackupSize: intFromEnv(env.MAX_BACKUP_SIZE_MB, 2048) * 1024 * 1024,
    jwtSecret: env.JWT_SECRET || generatedSecret,
    jwtSecretGenerated: !env.JWT_SECRET,
    accessTokenTtlSec: intFromEnv(env.ACCESS_TOKEN_TTL_SEC, 900),
    refreshTokenTtlSec: intFromEnv(env.REFRESH_TOKEN_TTL_SEC, 30 * 24 * 60 * 60),
    corsOrigin: env.CORS_ORIGIN || '*',
    adminLogin: env.ADMIN_LOGIN || 'admin',
    adminPassword: env.ADMIN_PASSWORD || 'admin12345',
    companyName: env.COMPANY_NAME || 'Моя компания',
    iceServers: parseIceServers(env.ICE_SERVERS),
    ldap: {
      enabled: env.LDAP_ENABLED === 'true',
      url: env.LDAP_URL || '',
      baseDn: env.LDAP_BASE_DN || '',
      bindDn: env.LDAP_BIND_DN || '',
      bindPassword: env.LDAP_BIND_PASSWORD || '',
      userFilter: env.LDAP_USER_FILTER || '(uid={{login}})',
    },
    logRequests: env.LOG_REQUESTS !== 'false',
  };

  return { ...config, ...overrides };
}
