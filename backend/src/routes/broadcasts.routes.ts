import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { createAuthMiddleware, getAuthUser } from '../middleware/auth.js';
import { parse, parseId } from '../middleware/validate.js';

const createSchema = z.object({
  title: z.string().max(256),
  body: z.string().max(10000),
  userIds: z.array(z.number().int().positive()).min(1).max(1000),
});

export function createBroadcastsRouter(ctx: AppContext): Router {
  const router = Router();
  const auth = createAuthMiddleware(ctx);

  router.get('/inbox', auth, (req, res) => {
    const user = getAuthUser(req);
    res.json({ broadcasts: ctx.services.broadcasts.listInbox(user.id) });
  });

  router.get('/sent', auth, (req, res) => {
    const user = getAuthUser(req);
    res.json({ broadcasts: ctx.services.broadcasts.listSent(user.id) });
  });

  router.post('/', auth, (req, res) => {
    const user = getAuthUser(req);
    const body = parse(createSchema, req.body);
    const broadcast = ctx.services.broadcasts.create(user.id, body, req.ip);
    res.status(201).json({ broadcast });
  });

  router.get('/:id', auth, (req, res) => {
    const user = getAuthUser(req);
    const id = parseId(req.params.id, 'идентификатор рассылки');
    res.json({ broadcast: ctx.services.broadcasts.getDetails(id, user.id) });
  });

  router.post('/:id/read', auth, (req, res) => {
    const user = getAuthUser(req);
    const id = parseId(req.params.id, 'идентификатор рассылки');
    res.json(ctx.services.broadcasts.markRead(id, user.id, req.ip));
  });

  return router;
}
