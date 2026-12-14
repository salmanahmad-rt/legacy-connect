#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { SERVER_NAME, SERVER_VERSION } from './server.js';

function usage(): string {
  return `Usage: legacy-connect --config <path> [--i-understand-write-risk]`;
}

function parseArgs(argv: string[]): { configPath: string; allowWrite: boolean } {
  let configPath: string | undefined;
  let allowWrite = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--config') {
      const value = argv[i + 1];
      if (!value || value.startsWith('-')) {
        throw new Error(`--config requires a path.\n${usage()}`);
      }
      configPath = value;
      i += 1;
      continue;
    }
    if (arg === '--i-understand-write-risk') {
      allowWrite = true;
      continue;
    }
    throw new Error(`Unknown argument: ${arg ?? ''}\n${usage()}`);
  }

  if (!configPath) {
    throw new Error(usage());
  }
  return { configPath, allowWrite };
}

// stdout carries the MCP protocol, so all diagnostics go to stderr.
async function main(): Promise<void> {
  const { configPath, allowWrite } = parseArgs(process.argv.slice(2));
  const config = loadConfig(configPath);
  const app = await createApp({ config, env: process.env, allowWrite });
  await app.server.connect(new StdioServerTransport());
  console.error(`${SERVER_NAME} ${SERVER_VERSION} running on stdio`);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exit(1);
});
