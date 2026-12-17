/**
 * Phase 1c-i acceptance: masked columns are allowed as plain projections and masked on output.
 * PROTECTED: the implementer must not edit files under tests/acceptance.
 */
import { createHmac, createHash } from 'node:crypto';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { describe, expect, it } from 'vitest';
import { ConfigError } from '../../src/config.js';
import { QueryFailedError, type QueryRows } from '../../src/query/executor.js';
import { checkQuery, type GateResult } from '../../src/query/gate.js';
import { buildCatalog } from '../../src/schema/catalog.js';
import { createServer } from '../../src/server.js';
import {
  call,
  config,
  connect,
  dbSchema,
  errorText,
  rawConfig,
  recordingExecutor,
} from './helpers.js';

const EMAIL = 'SalesLT.Customer.EmailAddress';
const PHONE = 'SalesLT.Customer.Phone';

function accepted(sql: string): Extract<GateResult, { ok: true }> {
  const result = checkQuery(sql, buildCatalog(config(), dbSchema()));
  if (!result.ok) throw new Error(`Expected ${sql} to pass, got ${result.code}: ${result.message}`);
  return result;
}

describe('the gate follows masked columns to the result', () => {
  it.each<[string, (string | null)[]]>([
    [
      'SELECT c.CustomerID, c.EmailAddress, c.Phone FROM SalesLT.Customer AS c',
      [null, EMAIL, PHONE],
    ],
    ['SELECT EmailAddress AS e FROM SalesLT.Customer', [EMAIL]],
    ['SELECT [phone] FROM [SalesLT].[Customer]', [PHONE]],
    ['SELECT "EMAILADDRESS" FROM SalesLT.Customer', [EMAIL]],
    [
      'WITH x AS (SELECT c.CustomerID AS id, c.EmailAddress AS e FROM SalesLT.Customer AS c) SELECT x.id, x.e FROM x WHERE x.id > 5 ORDER BY x.id',
      [null, EMAIL],
    ],
    [
      'WITH x (id, p) AS (SELECT c.CustomerID, c.Phone FROM SalesLT.Customer AS c) SELECT x.p AS phone FROM x',
      [PHONE],
    ],
    ['SELECT d.e FROM (SELECT c.EmailAddress AS e FROM SalesLT.Customer AS c) AS d', [EMAIL]],
    [
      'SELECT h.SalesOrderID, (SELECT TOP 1 c.Phone FROM SalesLT.Customer AS c WHERE c.CustomerID = h.CustomerID) AS p FROM SalesLT.SalesOrderHeader AS h',
      [null, PHONE],
    ],
    [
      'SELECT a.Phone FROM SalesLT.Customer AS a UNION ALL SELECT b.Phone FROM SalesLT.Customer AS b',
      [PHONE],
    ],
    [
      "SELECT c.FirstName, c.EmailAddress FROM SalesLT.Customer AS c WHERE c.FirstName LIKE 'O%' ORDER BY c.FirstName",
      [null, EMAIL],
    ],
    [
      'SELECT TOP 5 c.EmailAddress FROM SalesLT.Customer AS c JOIN SalesLT.SalesOrderHeader AS h ON h.CustomerID = c.CustomerID',
      [EMAIL],
    ],
  ])('%j', (sql, masks) => {
    const result = accepted(sql);
    expect(result.output.map((o) => o.masked)).toEqual(masks);
  });

  it('names output columns by alias, or by column name', () => {
    const result = accepted('SELECT c.CustomerID, c.EmailAddress AS e FROM SalesLT.Customer AS c');
    expect(result.output.map((o) => o.name)).toEqual(['CustomerID', 'e']);
  });
});

async function runWith(
  rows: QueryRows,
  sql: string,
  mask: Record<string, unknown> = { EmailAddress: 'email', Phone: 'last4' },
  columns: string[] = ['CustomerID', 'FirstName', 'CompanyName', 'EmailAddress', 'Phone'],
): Promise<{ structured: Record<string, unknown>; text: string }> {
  const [customer, ...rest] = rawConfig.expose;
  const { executor } = recordingExecutor(rows);
  const client: Client = await connect(
    createServer({
      config: config({ expose: [{ ...customer, columns, mask }, ...rest] }),
      schema: dbSchema(),
      executor,
    }),
  );
  const result = await call(client, 'run_select_query', { sql });
  expect(result.isError ?? false, JSON.stringify(result.content)).toBe(false);
  return {
    structured: result.structuredContent ?? {},
    text: result.content.map((c) => c.text ?? '').join(''),
  };
}

const SQL = 'SELECT c.CustomerID, c.EmailAddress, c.Phone FROM SalesLT.Customer AS c';

describe('masks applied on output', () => {
  it('masks email and last4 and leaves other columns alone', async () => {
    const { structured, text } = await runWith(
      {
        columns: ['CustomerID', 'EmailAddress', 'Phone'],
        rows: [
          [1, 'orlando0@adventure-works.com', '245-555-0173'],
          [2, null, '0173'],
        ],
        truncated: false,
      },
      SQL,
    );
    expect(structured.rows).toEqual([
      [1, 'o***@adventure-works.com', '****0173'],
      [2, null, '****'],
    ]);
    for (const raw of ['orlando0', '245-555']) {
      expect(text).not.toContain(raw);
      expect(JSON.stringify(structured)).not.toContain(raw);
    }
  });

  it('redacts an email without an @', async () => {
    const { structured } = await runWith(
      {
        columns: ['CustomerID', 'EmailAddress', 'Phone'],
        rows: [[1, 'not-an-email', null]],
        truncated: false,
      },
      SQL,
    );
    expect(structured.rows).toEqual([[1, '[redacted]', null]]);
  });

  it('applies redact, pattern and hash', async () => {
    const mask = {
      CompanyName: 'redact',
      EmailAddress: 'hash',
      Phone: { pattern: { keepFirst: 3, keepLast: 2 } },
    };
    const sql = 'SELECT c.CompanyName, c.EmailAddress, c.Phone FROM SalesLT.Customer AS c';
    const rows: QueryRows = {
      columns: ['CompanyName', 'EmailAddress', 'Phone'],
      rows: [
        ['A Bike Store', 'orlando0@adventure-works.com', '245-555-0173'],
        ['Other', 'orlando0@adventure-works.com', '12345'],
        ['Third', 'keith0@adventure-works.com', 'Hé😀llo-wörld'],
      ],
      truncated: false,
    };
    const { structured, text } = await runWith(rows, sql, mask);
    const out = structured.rows as string[][];

    expect(out.map((r) => r[0])).toEqual(['[redacted]', '[redacted]', '[redacted]']);
    expect(out.map((r) => r[2])).toEqual(['245****73', '****', 'Hé😀****ld']);

    // hash: stable for equal values, different for different values, keyed (not a plain digest).
    const [h1, h2, h3] = out.map((r) => r[1]);
    expect(h1).toMatch(/^h:[0-9a-f]{16}$/);
    expect(h1).toBe(h2);
    expect(h3).not.toBe(h1);
    const plain = 'orlando0@adventure-works.com';
    expect(text).not.toContain(createHash('sha256').update(plain).digest('hex').slice(0, 16));
    expect(text).not.toContain(createHmac('sha256', '').update(plain).digest('hex').slice(0, 16));
    expect(text).not.toContain('A Bike Store');
    expect(text).not.toContain('orlando0');
  });

  it('masks numbers and dates as strings', async () => {
    const { structured } = await runWith(
      {
        columns: ['CustomerID', 'EmailAddress', 'Phone'],
        rows: [[1, null, 1234567]],
        truncated: false,
      },
      SQL,
    );
    expect(structured.rows).toEqual([[1, null, '****4567']]);
  });

  it('masks a column that reached the result through a CTE alias', async () => {
    const { structured } = await runWith(
      { columns: ['p'], rows: [['245-555-0173']], truncated: false },
      'WITH x AS (SELECT c.Phone AS p FROM SalesLT.Customer AS c) SELECT x.p FROM x',
    );
    expect(structured.rows).toEqual([['****0173']]);
  });

  it('refuses to answer if the result shape does not match the approved query', async () => {
    const { executor } = recordingExecutor({
      columns: ['CustomerID', 'EmailAddress'],
      rows: [[1, 'orlando0@adventure-works.com']],
      truncated: false,
    });
    const client = await connect(createServer({ config: config(), schema: dbSchema(), executor }));
    const text = errorText(await call(client, 'run_select_query', { sql: SQL }));
    expect(text).not.toContain('orlando0');
  });
});

describe('mask config', () => {
  it('accepts a pattern mask and shows it in describe_table', async () => {
    const [customer, ...rest] = rawConfig.expose;
    const cfg = config({
      expose: [
        {
          ...customer,
          mask: { EmailAddress: 'email', Phone: { pattern: { keepFirst: 0, keepLast: 4 } } },
        },
        ...rest,
      ],
    });
    const client = await connect(
      createServer({ config: cfg, schema: dbSchema(), executor: recordingExecutor().executor }),
    );
    const result = await call(client, 'describe_table', { table: 'SalesLT.Customer' });
    const columns = (result.structuredContent as { columns: { name: string; mask?: string }[] })
      .columns;
    expect(columns.find((c) => c.name === 'Phone')?.mask).toBe('pattern');
  });

  it.each([
    [{ pattern: { keepFirst: -1, keepLast: 2 } }],
    [{ pattern: { keepFirst: 9, keepLast: 0 } }],
    [{ pattern: { keepFirst: 1.5, keepLast: 0 } }],
    [{ pattern: {} }],
    ['shuffle'],
  ])('rejects the mask %j and names the key', (mask) => {
    const [customer, ...rest] = rawConfig.expose;
    expect(() => config({ expose: [{ ...customer, mask: { Phone: mask } }, ...rest] })).toThrow(
      ConfigError,
    );
    expect(() => config({ expose: [{ ...customer, mask: { Phone: mask } }, ...rest] })).toThrow(
      /Phone/,
    );
  });
});

describe('database errors', () => {
  async function failWith(sql: string, error: Error): Promise<string> {
    const { executor } = recordingExecutor(() => Promise.reject(error));
    const client = await connect(createServer({ config: config(), schema: dbSchema(), executor }));
    return errorText(await call(client, 'run_select_query', { sql }));
  }

  const conversion = () =>
    new QueryFailedError(
      "Conversion failed when converting the nvarchar value 'orlando0@adventure-works.com' to data type int.",
      245,
    );

  it('hides the message when the query reads a masked column', async () => {
    const text = await failWith(
      'SELECT c.EmailAddress, CAST(c.FirstName AS int) AS n FROM SalesLT.Customer AS c',
      conversion(),
    );
    expect(text).toContain('SQL Server error 245');
    expect(text).toMatch(/masked/i);
    expect(text).not.toContain('orlando0');
    expect(text).not.toContain('Conversion failed');
  });

  it('passes the number and message through otherwise', async () => {
    const text = await failWith(
      'SELECT CAST(c.FirstName AS int) AS n FROM SalesLT.Customer AS c',
      conversion(),
    );
    expect(text).toContain('245');
    expect(text).toContain('Conversion failed');
  });

  it('never includes a stack trace', async () => {
    const error = new QueryFailedError('Divide by zero error encountered.', 8134);
    const text = await failWith('SELECT 1 / 0 AS x', error);
    expect(text).toContain('8134');
    expect(text).not.toMatch(/\n\s+at /);
  });
});
