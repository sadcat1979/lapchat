import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { createAuthMiddleware, getAuthUser } from '../middleware/auth.js';
import { parse, parseId } from '../middleware/validate.js';

const columnCreateSchema = z.object({ title: z.string().max(256) });
const columnUpdateSchema = z.object({
  title: z.string().max(256).optional(),
  position: z.number().int().nonnegative().optional(),
});

const cardCreateSchema = z.object({
  columnId: z.number().int().positive(),
  title: z.string().max(256),
  description: z.string().max(10000).optional(),
  assigneeId: z.number().int().positive().nullable().optional(),
});

const cardUpdateSchema = z.object({
  title: z.string().max(256).optional(),
  description: z.string().max(10000).optional(),
  assigneeId: z.number().int().positive().nullable().optional(),
  columnId: z.number().int().positive().optional(),
  position: z.number().int().nonnegative().optional(),
});

export function createKanbanRouter(ctx: AppContext): Router {
  const router = Router();
  const auth = createAuthMiddleware(ctx);

  router.get('/board', auth, (_req, res) => {
    res.json({ columns: ctx.services.kanban.getBoard() });
  });

  router.post('/columns', auth, (req, res) => {
    const body = parse(columnCreateSchema, req.body);
    res.status(201).json({ column: ctx.services.kanban.createColumn(body.title) });
  });

  router.patch('/columns/:id', auth, (req, res) => {
    const id = parseId(req.params.id, 'идентификатор колонки');
    const body = parse(columnUpdateSchema, req.body);
    res.json({ column: ctx.services.kanban.updateColumn(id, body) });
  });

  router.delete('/columns/:id', auth, (req, res) => {
    const id = parseId(req.params.id, 'идентификатор колонки');
    ctx.services.kanban.deleteColumn(id);
    res.status(204).end();
  });

  router.post('/cards', auth, (req, res) => {
    const user = getAuthUser(req);
    const body = parse(cardCreateSchema, req.body);
    res.status(201).json({ card: ctx.services.kanban.createCard(user.id, body) });
  });

  router.patch('/cards/:id', auth, (req, res) => {
    const id = parseId(req.params.id, 'идентификатор карточки');
    const body = parse(cardUpdateSchema, req.body);
    res.json({ card: ctx.services.kanban.updateCard(id, body) });
  });

  router.delete('/cards/:id', auth, (req, res) => {
    const id = parseId(req.params.id, 'идентификатор карточки');
    ctx.services.kanban.deleteCard(id);
    res.status(204).end();
  });

  return router;
}
