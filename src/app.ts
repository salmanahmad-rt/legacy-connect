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

/**
 * Resolves the connection string, connects, checks permissions, introspects
 * the exposed tables, and builds the MCP server. On failure the pool is closed
 * and the error is rethrown without leaking secrets.
 */
export async function createApp(options: {
  config: Config;
  env: Record<string, string | undefined>;
  allowWrite: boolean;
}): Promise<App> {
  const connectionString = resolveConnectionString(options.config, options.env);
  let pool: Awaited<ReturnType<typeof connectSqlServer>> | undefined;

  try {
    pool = await connectSqlServer(connectionString);
    const exposedTables = options.config.expose.map((e) => e.table);
    const permissions = await pool.permissions(exposedTables);
    assertReadOnly(permissions, { allowWrite: options.allowWrite });
    const schema = await pool.introspect(exposedTables);
    const server = createServer({ config: options.config, schema });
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
        // Ignore close errors while surfacing the original failure.
      }
    }
    throw error;
  }
}
