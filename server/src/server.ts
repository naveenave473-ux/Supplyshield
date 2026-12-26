import { loadEnv } from './config/env.js';
import { DatabaseClient } from './db/database.js';
import { seedDatabase } from './db/seed.js';
import { buildApp } from './app.js';

async function main(): Promise<void> {
  const env = loadEnv();
  const db = new DatabaseClient(env.resolvedSqlitePath);
  db.migrate();
  const seeded = seedDatabase(db);

  const { app } = await buildApp(env, db);

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'Shutting down SupplyShield API...');
    try {
      await app.close();
      db.close();
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, 'Error during shutdown');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port: env.PORT, host: env.HOST });
  console.log(
    `SupplyShield API listening on http://localhost:${env.PORT} (db=${env.resolvedSqlitePath}, seeded=${seeded.seeded})`
  );
}

main().catch((err) => {
  console.error('Failed to start SupplyShield API:', err);
  process.exit(1);
});
