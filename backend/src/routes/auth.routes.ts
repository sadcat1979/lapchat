import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { parse } from '../middleware/validate.js';

const registerSchema = z.object({
  login: z.string().max(128),
  password: z.string().max(256),
  displayName: z.string().max(256),
  departmentId: z.number().int().positive().nullable().optional(),
});

const loginSchema = z.object({
  login: z.string().max(128),
  password: z.string().max(256),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(10).max(512),
});

export function createAuthRouter(ctx: AppContext): Router {
  const router = Router();

  router.post('/register', async (req, res) => {
    const body = parse(registerSchema, req.body);
    const result = await ctx.services.auth.register(body, req.ip);
    res.status(201).json(result);
  });

  router.post('/login', async (req, res) => {
    const body = parse(loginSchema, req.body);
    const result = await ctx.services.auth.login(body, req.ip);
    res.json(result);
  });

  router.post('/refresh', (req, res) => {
    const body = parse(refreshSchema, req.body);
    const result = ctx.services.auth.refresh(body.refreshToken);
    res.json(result);
  });

  router.post('/logout', (req, res) => {
    const body = parse(refreshSchema, req.body);
    ctx.services.auth.logout(body.refreshToken);
    res.status(204).end();
  });

  router.get('/providers', (_req, res) => {
    res.json(ctx.services.auth.getProviders());
  });

  return router;
}
