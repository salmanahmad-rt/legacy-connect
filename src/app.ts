import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Config } from './config.js';
import { resolveConnectionString } from './config.js';
import { connectSqlServer } from './db/sqlserver.js';
import { assertReadOnly } from './permissions.js';
import { createServer } from './server.js';

export interface App {
  server: McpServer;
  close(): Promise<void>;
}

export async function createApp(options: {
  config: Config;
  env: Record<string, string | undefined>;
  allowWrite: boolean;
}): Promise<App> {
  const connectionString = resolveConnectionString(options.config, options.env);
  let pool: Awaited<ReturnType<typeof connectSqlServer>> | undefined;

  try {
    pool = await connectSqlServer(connectionString);
    assertReadOnly(await pool.permissions(), { allowWrite: options.allowWrite });
    const exposedTables = options.config.expose.map((e) => e.table);
    const schema = await pool.introspect(exposedTables);
    const server = createServer({
      config: options.config,
      schema,
      executor: pool.execute,
    });
    const active = pool;
    return {
      server,
      close: async () => {
        await active.close();
      },
    };
  } catch (error) {
    if (pool) {
      try {
        await pool.close();
      } catch {
        // Keep the original failure; ignore close errors.
      }
    }
    throw error;
  }
}
