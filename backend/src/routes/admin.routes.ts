import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { CURRENT_SCHEMA_VERSION } from '../db/migrations.js';
import { badRequest } from '../lib/errors.js';
import { createAuthMiddleware, getAuthUser, requireAdmin } from '../middleware/auth.js';
import { parse, parseId } from '../middleware/validate.js';

const createUserSchema = z.object({
  login: z.string().max(128),
  password: z.string().max(256),
  displayName: z.string().max(256),
  role: z.enum(['admin', 'user']).optional(),
  departmentId: z.number().int().positive().nullable().optional(),
});

const updateUserSchema = z.object({
  displayName: z.string().max(256).optional(),
  role: z.enum(['admin', 'user']).optional(),
  departmentId: z.number().int().positive().nullable().optional(),
  isActive: z.boolean().optional(),
  password: z.string().max(256).optional(),
});

const departmentCreateSchema = z.object({
  name: z.string().max(256),
  parentId: z.number().int().positive().nullable().optional(),
});

const departmentUpdateSchema = z.object({
  name: z.string().max(256).optional(),
  parentId: z.number().int().positive().nullable().optional(),
});

const companySchema = z.object({
  name: z.string().max(256),
});

const auditQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  action: z.string().max(128).optional(),
  userId: z.coerce.number().int().positive().optional(),
});

export function createAdminRouter(ctx: AppContext): Router {
  const router = Router();
  const auth = createAuthMiddleware(ctx);

  router.use(auth, requireAdmin);

  router.get('/stats', (_req, res) => {
    const count = (sql: string): number => ctx.db.get<{ count: number }>(sql)?.count ?? 0;
    const fileBytes = ctx.db.get<{ total: number | null }>('SELECT SUM(size) AS total FROM files')?.total ?? 0;
    res.json({
      stats: {
        users: count('SELECT COUNT(*) AS count FROM users'),
        activeUsers: count('SELECT COUNT(*) AS count FROM users WHERE is_active = 1'),
        onlineUsers: ctx.hub?.getOnlineUserIds().length ?? 0,
        departments: count('SELECT COUNT(*) AS count FROM departments'),
        chats: count('SELECT COUNT(*) AS count FROM chats'),
        messages: count('SELECT COUNT(*) AS count FROM messages'),
        files: count('SELECT COUNT(*) AS count FROM files'),
        fileBytes,
        broadcasts: count('SELECT COUNT(*) AS count FROM broadcasts'),
        activeRooms: count('SELECT COUNT(*) AS count FROM rooms WHERE is_active = 1'),
        forumTopics: count('SELECT COUNT(*) AS count FROM forum_topics'),
        kanbanCards: count('SELECT COUNT(*) AS count FROM kanban_cards'),
      },
    });
  });

  router.get('/users', (req, res) => {
    const query = typeof req.query.query === 'string' ? req.query.query : undefined;
    res.json({ users: ctx.services.users.adminList(query) });
  });

  router.post('/users', (req, res) => {
    const actor = getAuthUser(req);
    const body = parse(createUserSchema, req.body);
    const user = ctx.services.users.adminCreate(body);
    ctx.services.audit.log(actor.id, 'admin.user_create', { userId: user.id, login: user.login, role: user.role }, req.ip);
    res.status(201).json({ user });
  });

  router.patch('/users/:id', (req, res) => {
    const actor = getAuthUser(req);
    const id = parseId(req.params.id, 'идентификатор пользователя');
    const body = parse(updateUserSchema, req.body);
    const user = ctx.services.users.adminUpdate(id, body, actor.id);
    ctx.services.audit.log(actor.id, 'admin.user_update', { userId: id, changes: Object.keys(body) }, req.ip);
    res.json({ user });
  });

  router.get('/departments', (_req, res) => {
    res.json({ departments: ctx.services.users.listDepartments() });
  });

  router.post('/departments', (req, res) => {
    const actor = getAuthUser(req);
    const body = parse(departmentCreateSchema, req.body);
    const department = ctx.services.users.createDepartment(body.name, body.parentId ?? null);
    ctx.services.audit.log(actor.id, 'admin.department_create', { departmentId: department.id, name: department.name }, req.ip);
    res.status(201).json({ department });
  });

  router.patch('/departments/:id', (req, res) => {
    const actor = getAuthUser(req);
    const id = parseId(req.params.id, 'идентификатор отдела');
    const body = parse(departmentUpdateSchema, req.body);
    const department = ctx.services.users.updateDepartment(id, body);
    ctx.services.audit.log(actor.id, 'admin.department_update', { departmentId: id, changes: Object.keys(body) }, req.ip);
    res.json({ department });
  });

  router.delete('/departments/:id', (req, res) => {
    const actor = getAuthUser(req);
    const id = parseId(req.params.id, 'идентификатор отдела');
    ctx.services.users.deleteDepartment(id);
    ctx.services.audit.log(actor.id, 'admin.department_delete', { departmentId: id }, req.ip);
    res.status(204).end();
  });

  router.patch('/company', (req, res) => {
    const actor = getAuthUser(req);
    const body = parse(companySchema, req.body);
    const company = ctx.services.users.updateCompanyName(body.name);
    ctx.services.audit.log(actor.id, 'admin.company_update', { name: company.name }, req.ip);
    res.json({ company });
  });

  router.get('/audit', (req, res) => {
    const query = parse(auditQuerySchema, req.query, 'параметры запроса');
    res.json(ctx.services.audit.list(query));
  });

  // --- Backup / export / import ------------------------------------------------

  const backupUpload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, path.join(ctx.config.filesDir, 'tmp')),
      filename: (_req, _file, cb) => cb(null, `backup-import-${randomUUID()}.zip`),
    }),
    limits: { fileSize: ctx.config.maxBackupSize, files: 1 },
    defParamCharset: 'utf8',
  });

  router.get('/backup/info', (_req, res) => {
    res.json({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      stats: ctx.services.backup.collectStats(),
      maxArchiveBytes: ctx.config.maxBackupSize,
    });
  });

  router.get('/backup/export', async (req, res, next) => {
    const actor = getAuthUser(req);
    const result = await ctx.services.backup.exportToFile({ id: actor.id, login: actor.login }, req.ip);
    res.download(result.filePath, result.fileName, { headers: { 'Cache-Control': 'private, no-store' } }, (error) => {
      void rm(result.filePath, { force: true }).catch(() => undefined);
      if (error && !res.headersSent) next(error);
    });
  });

  router.post('/backup/import', backupUpload.single('file'), async (req, res) => {
    const actor = getAuthUser(req);
    const file = req.file;
    if (!file) throw badRequest('Файл архива не передан (ожидается multipart-поле "file")');
    try {
      const result = await ctx.services.backup.importFromFile(file.path, { id: actor.id, login: actor.login }, req.ip);
      // All realtime connections belong to the replaced database — force clients to reconnect and re-authenticate.
      ctx.hub?.disconnectAll?.('Импортирована резервная копия');
      res.json(result);
    } finally {
      await rm(file.path, { force: true }).catch(() => undefined);
    }
  });

  return router;
}
