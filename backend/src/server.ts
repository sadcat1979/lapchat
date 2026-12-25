import http from 'node:http';
import { loadConfig } from './config.js';
import { createContext } from './context.js';
import { createApp } from './app.js';
import { RealtimeHub } from './ws/hub.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const ctx = await createContext(config);
  const app = createApp(ctx);

  const server = http.createServer(app);
  const hub = new RealtimeHub(ctx);
  ctx.hub = hub;
  hub.attach(server);

  server.listen(config.port, config.host, () => {
    console.log(`[lapchat] API and WebSocket listening on http://${config.host}:${config.port}`);
    if (config.jwtSecretGenerated) {
      console.warn('[lapchat] JWT_SECRET is not set — an ephemeral secret was generated. Sessions will be reset on restart.');
    }
    if (ctx.seed.adminCreated) {
      console.warn(
        `[lapchat] Initial administrator created: login="${config.adminLogin}". Change the password after first login (ADMIN_PASSWORD env on first start).`,
      );
    }
  });

  const shutdown = (signal: string): void => {
    console.log(`[lapchat] ${signal} received, shutting down...`);
    hub.close();
    server.close(() => {
      try {
        ctx.db.close();
      } catch {
        // ignore
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 3000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error('[lapchat] fatal startup error', error);
  process.exit(1);
});
