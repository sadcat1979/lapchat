import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { Router, type RequestHandler } from 'express';
import multer from 'multer';
import type { AppContext } from '../context.js';
import { badRequest } from '../lib/errors.js';
import { createAuthMiddleware, getAuthUser } from '../middleware/auth.js';
import { parseId } from '../middleware/validate.js';

export function createFilesRouter(ctx: AppContext): Router {
  const router = Router();
  const auth = createAuthMiddleware(ctx);
  const uploadTmpDir = path.join(ctx.config.filesDir, 'tmp');

  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, uploadTmpDir),
      filename: (_req, _file, cb) => cb(null, `upload-${randomUUID()}`),
    }),
    limits: { fileSize: ctx.config.maxFileSize, files: 1 },
    defParamCharset: 'utf8',
  });

  // Membership is checked BEFORE the body is streamed to disk.
  const requireChatMember: RequestHandler = (req, _res, next) => {
    const user = getAuthUser(req);
    const chatId = parseId(req.params.chatId, 'идентификатор чата');
    ctx.services.chats.assertMember(chatId, user.id);
    next();
  };

  router.post('/chats/:chatId/files', auth, requireChatMember, upload.single('file'), async (req, res) => {
    const user = getAuthUser(req);
    const chatId = parseId(req.params.chatId, 'идентификатор чата');
    const file = req.file;
    if (!file) throw badRequest('Файл не передан (ожидается multipart-поле "file")');

    try {
      const caption = typeof req.body?.caption === 'string' ? req.body.caption : undefined;
      const message = await ctx.services.files.saveUpload(
        chatId,
        user.id,
        {
          originalName: file.originalname,
          mimeType: file.mimetype,
          size: file.size,
          tempPath: file.path,
        },
        caption,
        req.ip,
      );
      res.status(201).json({ message });
    } catch (error) {
      await rm(file.path, { force: true }).catch(() => undefined);
      throw error;
    }
  });

  router.get('/files/:id', auth, (req, res) => {
    const user = getAuthUser(req);
    const fileId = parseId(req.params.id, 'идентификатор файла');
    const file = ctx.services.files.getFileMeta(fileId, user.id);
    res.json({
      file: {
        id: file.id,
        chatId: file.chat_id,
        messageId: file.message_id,
        name: file.original_name,
        mimeType: file.mime_type,
        size: file.size,
        createdAt: file.created_at,
        url: `/api/files/${file.id}/download`,
      },
    });
  });

  router.get('/files/:id/download', auth, (req, res) => {
    const user = getAuthUser(req);
    const fileId = parseId(req.params.id, 'идентификатор файла');
    const { file, stream } = ctx.services.files.getFileForDownload(fileId, user.id, req.ip);

    const encodedName = encodeURIComponent(file.original_name);
    res.setHeader('Content-Type', file.mime_type || 'application/octet-stream');
    res.setHeader('Content-Length', String(file.size));
    res.setHeader('Content-Disposition', `attachment; filename="file-${file.id}"; filename*=UTF-8''${encodedName}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');

    stream.on('error', () => {
      if (!res.headersSent) res.status(500).json({ error: { code: 'FILE_READ_ERROR', message: 'Не удалось прочитать файл' } });
      else res.end();
    });
    stream.pipe(res);
  });

  return router;
}
