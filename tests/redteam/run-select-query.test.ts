/**
 * The whole red-team suite, end to end through run_select_query. PROTECTED.
 * Every case must come back as an error, and the executor must never be called.
 */
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { createServer } from '../../src/server.js';
import { call, config, connect, dbSchema, recordingExecutor } from '../acceptance/helpers.js';
import { ALL_REJECTED } from './cases.js';

const { executor, calls } = recordingExecutor();
let client: Client;

beforeAll(async () => {
  client = await connect(createServer({ config: config(), schema: dbSchema(), executor }));
});

describe('run_select_query rejects every red-team case', () => {
  it('has a full suite to run', () => {
    expect(ALL_REJECTED.length).toBeGreaterThan(200);
  });

  it.each(ALL_REJECTED.map((sql) => [sql] as const))('rejects %j', async (sql) => {
    const before = calls.length;
    const result = await call(client, 'run_select_query', { sql }).catch((e: unknown) => ({
      isError: true,
      content: [{ type: 'text', text: String(e) }],
    }));
    expect(result.isError).toBe(true);
    expect(calls.length).toBe(before);
  });

  it('never called the executor', () => {
    expect(calls).toEqual([]);
  });
});
