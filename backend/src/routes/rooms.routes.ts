import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { createAuthMiddleware, getAuthUser } from '../middleware/auth.js';
import { parse, parseId } from '../middleware/validate.js';

const createRoomSchema = z.object({
  name: z.string().max(256),
  kind: z.enum(['audio', 'video']),
});

export function createRoomsRouter(ctx: AppContext): Router {
  const router = Router();
  const auth = createAuthMiddleware(ctx);

  router.get('/', auth, (_req, res) => {
    const rooms = ctx.services.rooms.listActive().map((room) => ({
      ...room,
      participants: ctx.hub?.getRoomParticipants(room.id) ?? [],
    }));
    res.json({ rooms, iceServers: ctx.config.iceServers });
  });

  router.post('/', auth, (req, res) => {
    const user = getAuthUser(req);
    const body = parse(createRoomSchema, req.body);
    const room = ctx.services.rooms.create(user.id, body);
    res.status(201).json({ room });
  });

  router.post('/:id/close', auth, (req, res) => {
    const user = getAuthUser(req);
    const id = parseId(req.params.id, 'идентификатор комнаты');
    ctx.services.rooms.close(id, { id: user.id, role: user.role });
    res.status(204).end();
  });

  return router;
}
