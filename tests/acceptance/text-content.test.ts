/**
 * Phase 1c-i acceptance (PLAN.md §9d): every tool returns its result as compact JSON text as
 * well as structuredContent, for clients that read only the text. PROTECTED.
 */
import { describe, expect, it } from 'vitest';
import { createServer } from '../../src/server.js';
import { call, config, connect, dbSchema, recordingExecutor } from './helpers.js';

async function client(rows = 3) {
  const { executor } = recordingExecutor({
    columns: ['CustomerID', 'FirstName'],
    rows: Array.from({ length: rows }, (_, i) => [i, `name-${String(i)}`]),
    truncated: false,
  });
  return connect(createServer({ config: config(), schema: dbSchema(), executor }));
}

describe('text content', () => {
  it.each([
    ['list_tables', {}],
    ['describe_table', { table: 'SalesLT.Customer' }],
    ['search_schema', { query: 'order' }],
    ['run_select_query', { sql: 'SELECT c.CustomerID, c.FirstName FROM SalesLT.Customer AS c' }],
  ] as const)('%s returns its structured result as compact JSON text', async (tool, args) => {
    const result = await call(await client(), tool, args);
    expect(result.isError ?? false).toBe(false);
    const texts = result.content.filter((c) => c.type === 'text').map((c) => c.text ?? '');
    expect(texts).toHaveLength(1);
    const [text = ''] = texts;
    expect(JSON.parse(text)).toEqual(result.structuredContent);
    expect(text).toBe(JSON.stringify(result.structuredContent));
  });

  it('keeps the text under the response size cap', async () => {
    const { executor } = recordingExecutor({
      columns: ['CustomerID', 'FirstName'],
      rows: Array.from({ length: 200 }, (_, i) => [i, 'x'.repeat(100)]),
      truncated: false,
    });
    const c = await connect(
      createServer({
        config: config({ limits: { maxResponseKb: 2 } }),
        schema: dbSchema(),
        executor,
      }),
    );
    const result = await call(c, 'run_select_query', {
      sql: 'SELECT c.CustomerID, c.FirstName FROM SalesLT.Customer AS c',
    });
    const [text = ''] = result.content.map((x) => x.text ?? '');
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(2 * 1024);
    expect(result.structuredContent).toMatchObject({
      truncated: true,
      truncatedReasons: ['max_response_size'],
    });
  });

  it('lists every limit that applied', async () => {
    const { executor } = recordingExecutor({
      columns: ['CustomerID', 'FirstName'],
      rows: Array.from({ length: 50 }, (_, i) => [i, 'x'.repeat(100)]),
      truncated: true,
    });
    const c = await connect(
      createServer({
        config: config({ limits: { maxRows: 50, maxResponseKb: 2 } }),
        schema: dbSchema(),
        executor,
      }),
    );
    const result = await call(c, 'run_select_query', {
      sql: 'SELECT c.CustomerID, c.FirstName FROM SalesLT.Customer AS c',
    });
    expect(result.structuredContent).toMatchObject({
      truncated: true,
      truncatedReasons: ['max_rows', 'max_response_size'],
    });
  });
});
