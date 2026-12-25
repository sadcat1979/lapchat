import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { createAuthMiddleware, getAuthUser } from '../middleware/auth.js';
import { parse, parseId } from '../middleware/validate.js';

const directSchema = z.object({
  userId: z.number().int().positive(),
});

const groupSchema = z.object({
  title: z.string().max(256),
  memberIds: z.array(z.number().int().positive()).max(500),
});

const addMembersSchema = z.object({
  userIds: z.array(z.number().int().positive()).max(500),
});

const messageSchema = z.object({
  body: z.string().max(10000),
});

const readSchema = z.object({
  messageId: z.number().int().nonnegative(),
});

const listQuerySchema = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export function createChatsRouter(ctx: AppContext): Router {
  const router = Router();
  const auth = createAuthMiddleware(ctx);

  router.get('/chats', auth, (req, res) => {
    const user = getAuthUser(req);
    res.json({ chats: ctx.services.chats.listForUser(user.id) });
  });

  router.post('/chats/direct', auth, (req, res) => {
    const user = getAuthUser(req);
    const body = parse(directSchema, req.body);
    const chat = ctx.services.chats.createDirect(user.id, body.userId);
    res.json({ chat });
  });

  router.post('/chats/group', auth, (req, res) => {
    const user = getAuthUser(req);
    const body = parse(groupSchema, req.body);
    const chat = ctx.services.chats.createGroup(user.id, body.title, body.memberIds);
    res.status(201).json({ chat });
  });

  router.get('/chats/:id', auth, (req, res) => {
    const user = getAuthUser(req);
    const chatId = parseId(req.params.id, 'идентификатор чата');
    res.json({ chat: ctx.services.chats.getDetails(chatId, user.id) });
  });

  router.post('/chats/:id/members', auth, (req, res) => {
    const user = getAuthUser(req);
    const chatId = parseId(req.params.id, 'идентификатор чата');
    const body = parse(addMembersSchema, req.body);
    res.json({ chat: ctx.services.chats.addMembers(chatId, user.id, body.userIds) });
  });

  router.delete('/chats/:id/members/:userId', auth, (req, res) => {
    const user = getAuthUser(req);
    const chatId = parseId(req.params.id, 'идентификатор чата');
    const targetId = parseId(req.params.userId, 'идентификатор пользователя');
    ctx.services.chats.removeMember(chatId, user.id, targetId);
    res.status(204).end();
  });

  router.get('/chats/:id/messages', auth, (req, res) => {
    const user = getAuthUser(req);
    const chatId = parseId(req.params.id, 'идентификатор чата');
    const query = parse(listQuerySchema, req.query, 'параметры запроса');
    res.json(ctx.services.messages.list(chatId, user.id, { before: query.before, limit: query.limit }));
  });

  router.post('/chats/:id/messages', auth, (req, res) => {
    const user = getAuthUser(req);
    const chatId = parseId(req.params.id, 'идентификатор чата');
    const body = parse(messageSchema, req.body);
    const message = ctx.services.messages.sendText(chatId, user.id, body.body, req.ip);
    res.status(201).json({ message });
  });

  router.post('/chats/:id/read', auth, (req, res) => {
    const user = getAuthUser(req);
    const chatId = parseId(req.params.id, 'идентификатор чата');
    const body = parse(readSchema, req.body);
    res.json(ctx.services.messages.markRead(chatId, user.id, body.messageId));
  });

  return router;
}
