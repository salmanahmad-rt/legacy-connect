import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import pkg from '../../package.json' with { type: 'json' };
import { parseConfig } from '../../src/config.js';
import type { QueryExecutor } from '../../src/query/executor.js';
import type { DbSchema } from '../../src/schema/types.js';
import { createServer } from '../../src/server.js';

const neverExecute: QueryExecutor = (sql) =>
  Promise.reject(new Error(`executor must not be called (got: ${sql})`));

const fixtureConfig = parseConfig({
  database: { engine: 'sqlserver', connectionStringEnv: 'LC_DB_URL' },
  expose: [
    {
      table: 'SalesLT.Customer',
      columns: ['CustomerID', 'FirstName', 'CompanyName', 'EmailAddress', 'Phone'],
      mask: { EmailAddress: 'email', Phone: 'last4' },
    },
    {
      table: 'SalesLT.SalesOrderHeader',
      columns: '*',
      hide: ['CreditCardApprovalCode'],
    },
  ],
  glossary: {
    'SalesLT.SalesOrderHeader': 'One row per customer order.',
  },
});

const fixtureSchema: DbSchema = {
  database: {
    name: 'AdventureWorksLT',
    defaultSchema: 'dbo',
    collation: 'SQL_Latin1_General_CP1_CI_AS',
  },
  tables: [
    {
      schema: 'SalesLT',
      name: 'Customer',
      approxRowCount: 847,
      primaryKey: ['CustomerID'],
      columns: [
        { name: 'CustomerID', dataType: 'int', nullable: false },
        { name: 'FirstName', dataType: 'nvarchar(50)', nullable: false },
        { name: 'CompanyName', dataType: 'nvarchar(128)', nullable: true },
        { name: 'EmailAddress', dataType: 'nvarchar(50)', nullable: true },
        { name: 'Phone', dataType: 'nvarchar(25)', nullable: true },
        { name: 'PasswordHash', dataType: 'varchar(128)', nullable: false },
      ],
      foreignKeys: [],
    },
    {
      schema: 'SalesLT',
      name: 'SalesOrderHeader',
      approxRowCount: 32,
      primaryKey: ['SalesOrderID'],
      columns: [
        { name: 'SalesOrderID', dataType: 'int', nullable: false },
        { name: 'CustomerID', dataType: 'int', nullable: false },
        { name: 'CreditCardApprovalCode', dataType: 'varchar(15)', nullable: true },
      ],
      foreignKeys: [
        {
          name: 'FK_SalesOrderHeader_Customer',
          columns: ['CustomerID'],
          referencedTable: 'SalesLT.Customer',
          referencedColumns: ['CustomerID'],
        },
      ],
    },
  ],
};

describe('createServer', () => {
  let client: Client | undefined;

  afterEach(async () => {
    await client?.close();
    client = undefined;
  });

  async function connect(): Promise<Client> {
    const server = createServer({
      config: fixtureConfig,
      schema: fixtureSchema,
      executor: neverExecute,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test-client', version: '0.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    return client;
  }

  it('reports its name and the package version', async () => {
    const c = await connect();
    expect(c.getServerVersion()).toMatchObject({ name: 'legacy-connect', version: pkg.version });
  });

  it('declares the tools capability', async () => {
    const c = await connect();
    expect(c.getServerCapabilities()?.tools).toBeDefined();
  });

  it('lists the schema tools and query tools', async () => {
    const c = await connect();
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'describe_table',
      'list_saved_queries',
      'list_tables',
      'run_saved_query',
      'run_select_query',
      'search_schema',
    ]);
  });
});
