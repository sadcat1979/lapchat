import express, { type Express } from 'express';
import cors from 'cors';
import type { AppContext } from './context.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';
import { createAdminRouter } from './routes/admin.routes.js';
import { createAuthRouter } from './routes/auth.routes.js';
import { createBroadcastsRouter } from './routes/broadcasts.routes.js';
import { createChatsRouter } from './routes/chats.routes.js';
import { createFilesRouter } from './routes/files.routes.js';
import { createForumRouter } from './routes/forum.routes.js';
import { createKanbanRouter } from './routes/kanban.routes.js';
import { createRoomsRouter } from './routes/rooms.routes.js';
import { createUsersRouter } from './routes/users.routes.js';

export function createApp(ctx: AppContext): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(
    cors({
      origin: ctx.config.corsOrigin === '*' ? true : ctx.config.corsOrigin.split(',').map((s) => s.trim()),
    }),
  );
  app.use(express.json({ limit: '1mb' }));

  if (ctx.config.logRequests) {
    app.use((req, res, next) => {
      const started = Date.now();
      res.on('finish', () => {
        if (req.path.startsWith('/api')) {
          console.log(`[http] ${req.method} ${req.originalUrl} → ${res.statusCode} (${Date.now() - started} ms)`);
        }
      });
      next();
    });
  }

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', time: new Date().toISOString() });
  });

  app.use('/api/auth', createAuthRouter(ctx));
  app.use('/api', createUsersRouter(ctx));
  app.use('/api', createChatsRouter(ctx));
  app.use('/api', createFilesRouter(ctx));
  app.use('/api/broadcasts', createBroadcastsRouter(ctx));
  app.use('/api/kanban', createKanbanRouter(ctx));
  app.use('/api/forum', createForumRouter(ctx));
  app.use('/api/rooms', createRoomsRouter(ctx));
  app.use('/api/admin', createAdminRouter(ctx));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
