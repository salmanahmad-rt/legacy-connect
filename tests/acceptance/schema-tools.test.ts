/** Phase 1a acceptance: catalog building and the schema tools. PROTECTED. */
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigError } from '../../src/config.js';
import type { DbSchema } from '../../src/schema/types.js';
import { createServer } from '../../src/server.js';
import {
  call,
  config,
  connect,
  dbSchema,
  errorText,
  expectNoHiddenNames,
  expectRejected,
  rawConfig,
  at,
  neverExecute,
} from './helpers.js';

const TOOL_NAMES = [
  'list_tables',
  'describe_table',
  'search_schema',
  'run_select_query',
  'list_saved_queries',
  'run_saved_query',
];

interface Column {
  name: string;
  dataType: string;
  nullable: boolean;
  primaryKey: boolean;
  mask?: string;
  description?: string;
}
interface Relationship {
  direction: 'outgoing' | 'incoming';
  columns: string[];
  otherTable: string;
  otherColumns: string[];
}
interface TableDescription {
  name: string;
  description?: string;
  approxRowCount: number | null;
  columns: Column[];
  relationships: Relationship[];
}

describe('createServer catalog checks (fail closed at startup)', () => {
  function startupError(schema: DbSchema, overrides: Record<string, unknown> = {}): string {
    try {
      createServer({ config: config(overrides), schema, executor: neverExecute });
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      return (error as Error).message;
    }
    throw new Error('expected createServer to refuse');
  }

  it('refuses an exposed table the database does not have', () => {
    const schema = dbSchema();
    schema.tables = schema.tables.filter((t) => t.name !== 'SalesOrderHeader');
    expect(startupError(schema)).toContain('SalesLT.SalesOrderHeader');
  });

  it('refuses an exposed column the table does not have', () => {
    const expose = structuredClone(rawConfig.expose);
    (at(expose, 0).columns as string[]).push('Nickname');
    expect(startupError(dbSchema(), { expose })).toContain('Nickname');
  });

  it('refuses a hidden column the table does not have, so a typo cannot expose it', () => {
    const expose = structuredClone(rawConfig.expose);
    at(expose, 1).hide = ['CreditCardAprovalCode'];
    expect(startupError(dbSchema(), { expose })).toContain('CreditCardAprovalCode');
  });

  it('refuses a glossary entry for a hidden column', () => {
    const glossary = {
      ...rawConfig.glossary,
      'SalesLT.SalesOrderHeader.CreditCardApprovalCode': 'Approval code',
    };
    expect(startupError(dbSchema(), { glossary })).toContain('CreditCardApprovalCode');
  });

  it('refuses a mask on a column hidden from a * table', () => {
    const expose = structuredClone(rawConfig.expose);
    at(expose, 1).mask = { CreditCardApprovalCode: 'redact' };
    expect(startupError(dbSchema(), { expose })).toContain('CreditCardApprovalCode');
  });

  it('matches config names to database names ignoring case', () => {
    const expose = structuredClone(rawConfig.expose);
    at(expose, 0).table = 'saleslt.CUSTOMER';
    expect(() =>
      createServer({ config: config({ expose }), schema: dbSchema(), executor: neverExecute }),
    ).not.toThrow();
  });
});

describe('schema tools', () => {
  let client: Client;

  beforeEach(async () => {
    client = await connect(
      createServer({ config: config(), schema: dbSchema(), executor: neverExecute }),
    );
  });
  afterEach(async () => {
    await client.close();
  });

  it('registers exactly the three schema tools with the required metadata', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
    for (const tool of tools) {
      expect(tool.name).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(tool.name.length).toBeLessThan(64);
      expect(tool.title).toBeTruthy();
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.description?.length).toBeGreaterThan(20);
      for (const other of TOOL_NAMES.filter((n) => n !== tool.name)) {
        expect(tool.description).not.toContain(other);
      }
    }
  });

  describe('list_tables', () => {
    it('lists only exposed tables, with glossary notes and row counts', async () => {
      const result = await call(client, 'list_tables');
      expect(result.isError).toBeFalsy();
      const tables = (result.structuredContent as { tables: Record<string, unknown>[] }).tables;
      expect(tables.map((t) => t.name)).toEqual(['SalesLT.Customer', 'SalesLT.SalesOrderHeader']);
      expect(tables[0]).toMatchObject({ approxRowCount: 847 });
      expect(tables[1]).toMatchObject({
        approxRowCount: 32,
        description: 'One row per customer order.',
      });
      expectNoHiddenNames(result);
    });
  });

  describe('describe_table', () => {
    async function describeTable(table: string): Promise<TableDescription> {
      const result = await call(client, 'describe_table', { table });
      expect(result.isError).toBeFalsy();
      expectNoHiddenNames(result);
      return result.structuredContent as unknown as TableDescription;
    }

    it('shows only the listed columns, with keys and masks', async () => {
      const table = await describeTable('SalesLT.Customer');
      expect(table.name).toBe('SalesLT.Customer');
      expect(table.columns.map((c) => c.name)).toEqual([
        'CustomerID',
        'FirstName',
        'CompanyName',
        'EmailAddress',
        'Phone',
      ]);
      const byName = Object.fromEntries(table.columns.map((c) => [c.name, c]));
      expect(byName.CustomerID).toMatchObject({
        dataType: 'int',
        primaryKey: true,
        nullable: false,
      });
      expect(byName.EmailAddress?.mask).toBe('email');
      expect(byName.Phone?.mask).toBe('last4');
      expect(byName.FirstName?.mask).toBeUndefined();
    });

    it('shows incoming relationships from other exposed tables', async () => {
      const table = await describeTable('SalesLT.Customer');
      expect(table.relationships).toEqual([
        {
          direction: 'incoming',
          columns: ['CustomerID'],
          otherTable: 'SalesLT.SalesOrderHeader',
          otherColumns: ['CustomerID'],
        },
      ]);
    });

    it('expands * minus hidden columns and adds column glossary notes', async () => {
      const table = await describeTable('SalesLT.SalesOrderHeader');
      expect(table.columns.map((c) => c.name)).toEqual([
        'SalesOrderID',
        'CustomerID',
        'OrderDate',
        'Status',
        'ShipToAddressID',
        'TotalDue',
      ]);
      expect(table.columns.find((c) => c.name === 'Status')?.description).toBe(
        '1=In process, 5=Shipped',
      );
      expect(table.description).toBe('One row per customer order.');
    });

    it('shows a relationship only when both tables are exposed', async () => {
      const table = await describeTable('SalesLT.SalesOrderHeader');
      expect(table.relationships).toEqual([
        {
          direction: 'outgoing',
          columns: ['CustomerID'],
          otherTable: 'SalesLT.Customer',
          otherColumns: ['CustomerID'],
        },
      ]);
    });

    it('accepts the table name in any case', async () => {
      expect((await describeTable('saleslt.customer')).name).toBe('SalesLT.Customer');
    });

    it('gives the same answer for a hidden table and a missing one', async () => {
      const hidden = errorText(await call(client, 'describe_table', { table: 'SalesLT.Address' }));
      const missing = errorText(await call(client, 'describe_table', { table: 'SalesLT.Nope' }));
      expect(hidden.replace('SalesLT.Address', 'X')).toBe(missing.replace('SalesLT.Nope', 'X'));
      expect(hidden).not.toContain('AddressLine1');
    });

    it('rejects a missing table argument', async () => {
      expect(await expectRejected(client, 'describe_table', {})).toBeTruthy();
    });
  });

  describe('search_schema', () => {
    async function search(query: string) {
      const result = await call(client, 'search_schema', { query });
      expect(result.isError).toBeFalsy();
      expectNoHiddenNames(result);
      return result.structuredContent as {
        matches: { kind: 'table' | 'column'; table: string; column?: string; matchedOn: string }[];
        truncated: boolean;
      };
    }

    it('finds tables and columns by name, ignoring case', async () => {
      const { matches } = await search('customer');
      expect(matches).toContainEqual(
        expect.objectContaining({ kind: 'table', table: 'SalesLT.Customer', matchedOn: 'name' }),
      );
      expect(matches).toContainEqual(
        expect.objectContaining({
          kind: 'column',
          table: 'SalesLT.SalesOrderHeader',
          column: 'CustomerID',
        }),
      );
    });

    it('finds columns by glossary text', async () => {
      const { matches } = await search('shipped');
      expect(matches).toEqual([
        expect.objectContaining({
          kind: 'column',
          table: 'SalesLT.SalesOrderHeader',
          column: 'Status',
          matchedOn: 'glossary',
        }),
      ]);
    });

    it.each(['Password', 'CreditCard', 'ErrorLog', 'AddressLine'])(
      'never returns hidden names (%s)',
      async (query) => {
        expect((await search(query)).matches).toEqual([]);
      },
    );

    it('returns the exposed column but not the hidden table for "Address"', async () => {
      const { matches } = await search('Address');
      expect(matches.map((m) => `${m.table}.${m.column ?? ''}`).sort()).toEqual([
        'SalesLT.Customer.EmailAddress',
        'SalesLT.SalesOrderHeader.ShipToAddressID',
      ]);
    });

    it('rejects an empty query', async () => {
      expect(await expectRejected(client, 'search_schema', { query: '' })).toBeTruthy();
    });
  });
});

describe('search_schema result cap', () => {
  it('returns at most 50 matches and says the list was cut', async () => {
    const schema = dbSchema();
    schema.tables.push({
      schema: 'dbo',
      name: 'Wide',
      approxRowCount: 1,
      primaryKey: [],
      foreignKeys: [],
      columns: Array.from({ length: 80 }, (_, i) => ({
        name: `Metric${String(i)}`,
        dataType: 'int',
        nullable: true,
      })),
    });
    const expose = [...structuredClone(rawConfig.expose), { table: 'dbo.Wide', columns: '*' }];
    const client = await connect(
      createServer({ config: config({ expose }), schema, executor: neverExecute }),
    );
    try {
      const result = await call(client, 'search_schema', { query: 'metric' });
      const content = result.structuredContent as { matches: unknown[]; truncated: boolean };
      expect(content.matches).toHaveLength(50);
      expect(content.truncated).toBe(true);
    } finally {
      await client.close();
    }
  });
});
