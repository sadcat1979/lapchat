import jwt from 'jsonwebtoken';
import { createHash, randomBytes } from 'node:crypto';
import type { Role } from '../domain.js';

export interface AccessTokenPayload {
  sub: number;
  login: string;
  role: Role;
}

interface RawPayload extends jwt.JwtPayload {
  typ?: string;
  login?: string;
  role?: Role;
}

export function signAccessToken(payload: AccessTokenPayload, secret: string, ttlSec: number): string {
  return jwt.sign({ sub: payload.sub, login: payload.login, role: payload.role, typ: 'access' }, secret, {
    expiresIn: ttlSec,
  });
}

export function verifyAccessToken(token: string, secret: string): AccessTokenPayload {
  const decoded = jwt.verify(token, secret) as RawPayload;
  if (decoded.typ !== 'access' || typeof decoded.sub !== 'number') {
    throw new Error('Invalid access token payload');
  }
  return { sub: decoded.sub, login: String(decoded.login ?? ''), role: decoded.role === 'admin' ? 'admin' : 'user' };
}

export function generateRefreshToken(): string {
  return randomBytes(48).toString('base64url');
}

export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
