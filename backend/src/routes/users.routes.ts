import { Router } from 'express';
import type { AppContext } from '../context.js';
import { createAuthMiddleware, getAuthUser } from '../middleware/auth.js';

export function createUsersRouter(ctx: AppContext): Router {
  const router = Router();
  const auth = createAuthMiddleware(ctx);

  router.get('/me', auth, (req, res) => {
    res.json({ user: getAuthUser(req) });
  });

  router.get('/contacts/tree', auth, (_req, res) => {
    res.json(ctx.services.users.getContactsTree());
  });

  router.get('/users', auth, (req, res) => {
    const query = typeof req.query.query === 'string' ? req.query.query.trim().toLowerCase() : '';
    const online = new Set(ctx.hub?.getOnlineUserIds() ?? []);
    const users = ctx.services.users
      .listActive()
      .filter(
        (u) =>
          !query ||
          u.login.toLowerCase().includes(query) ||
          u.displayName.toLowerCase().includes(query),
      )
      .map((u) => ({ ...u, online: online.has(u.id) }));
    res.json({ users });
  });

  return router;
}
