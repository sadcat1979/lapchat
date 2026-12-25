import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { createAuthMiddleware, getAuthUser } from '../middleware/auth.js';
import { parse, parseId } from '../middleware/validate.js';

const topicSchema = z.object({
  title: z.string().max(512),
  body: z.string().max(20000),
});

const postSchema = z.object({
  body: z.string().max(20000),
});

export function createForumRouter(ctx: AppContext): Router {
  const router = Router();
  const auth = createAuthMiddleware(ctx);

  router.get('/topics', auth, (_req, res) => {
    res.json({ topics: ctx.services.forum.listTopics() });
  });

  router.post('/topics', auth, (req, res) => {
    const user = getAuthUser(req);
    const body = parse(topicSchema, req.body);
    const topic = ctx.services.forum.createTopic(user.id, body);
    res.status(201).json({ topic });
  });

  router.get('/topics/:id', auth, (req, res) => {
    const id = parseId(req.params.id, 'идентификатор темы');
    res.json({ topic: ctx.services.forum.getTopic(id) });
  });

  router.post('/topics/:id/posts', auth, (req, res) => {
    const user = getAuthUser(req);
    const id = parseId(req.params.id, 'идентификатор темы');
    const body = parse(postSchema, req.body);
    const post = ctx.services.forum.addPost(id, user.id, body.body);
    res.status(201).json({ post });
  });

  router.delete('/topics/:id', auth, (req, res) => {
    const user = getAuthUser(req);
    const id = parseId(req.params.id, 'идентификатор темы');
    ctx.services.forum.deleteTopic(id, { id: user.id, role: user.role });
    res.status(204).end();
  });

  router.delete('/posts/:id', auth, (req, res) => {
    const user = getAuthUser(req);
    const id = parseId(req.params.id, 'идентификатор сообщения');
    ctx.services.forum.deletePost(id, { id: user.id, role: user.role });
    res.status(204).end();
  });

  return router;
}
