import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { AppContext } from '../context.js';
import type { PublicUser } from '../domain.js';
import { forbidden, unauthorized } from '../lib/errors.js';
import { verifyAccessToken } from '../lib/jwt.js';

export interface AuthedRequest extends Request {
  user: PublicUser;
}

export function getAuthUser(req: Request): PublicUser {
  const user = (req as AuthedRequest).user;
  if (!user) throw unauthorized();
  return user;
}

export function createAuthMiddleware(ctx: AppContext): RequestHandler {
  return (req, _res, next) => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      next(unauthorized());
      return;
    }
    try {
      const payload = verifyAccessToken(header.slice(7).trim(), ctx.config.jwtSecret);
      const user = ctx.services.users.getActiveById(payload.sub);
      if (!user) {
        next(unauthorized('Учётная запись недоступна'));
        return;
      }
      (req as AuthedRequest).user = user;
      next();
    } catch {
      next(unauthorized('Недействительный или просроченный токен'));
    }
  };
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  const user = getAuthUser(req);
  if (user.role !== 'admin') {
    next(forbidden('Требуются права администратора'));
    return;
  }
  next();
}
