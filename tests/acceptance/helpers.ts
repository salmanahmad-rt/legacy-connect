/**
 * Shared fixtures for the acceptance and red-team tests.
 * PROTECTED: the implementer must not edit files under tests/acceptance.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { expect } from 'vitest';
import { parseConfig, type Config } from '../../src/config.js';
import type {
  QueryExecutor,
  QueryLimits,
  QueryParam,
  QueryRows,
} from '../../src/query/executor.js';
import type { DbDatabase, DbSchema, DbTable } from '../../src/schema/types.js';

export interface ExposeEntry {
  table: string;
  columns: string[] | '*';
  hide?: string[];
  mask?: Record<string, string>;
}

export const rawConfig: {
  database: { engine: string; connectionStringEnv: string };
  expose: ExposeEntry[];
  glossary: Record<string, string>;
} = {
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
    'SalesLT.SalesOrderHeader.Status': '1=In process, 5=Shipped',
  },
};

export function config(overrides: Record<string, unknown> = {}): Config {
  return parseConfig({ ...structuredClone(rawConfig), ...overrides });
}

const col = (name: string, dataType = 'int', nullable = false) => ({ name, dataType, nullable });

export function dbSchema(database: Partial<DbDatabase> = {}): DbSchema {
  const tables: DbTable[] = [
    {
      schema: 'SalesLT',
      name: 'Customer',
      approxRowCount: 847,
      primaryKey: ['CustomerID'],
      columns: [
        col('CustomerID'),
        col('FirstName', 'nvarchar(50)'),
        col('CompanyName', 'nvarchar(128)', true),
        col('EmailAddress', 'nvarchar(50)', true),
        col('Phone', 'nvarchar(25)', true),
        col('PasswordHash', 'varchar(128)'),
        col('PasswordSalt', 'varchar(10)'),
      ],
      foreignKeys: [],
    },
    {
      schema: 'SalesLT',
      name: 'SalesOrderHeader',
      approxRowCount: 32,
      primaryKey: ['SalesOrderID'],
      columns: [
        col('SalesOrderID'),
        col('CustomerID'),
        col('OrderDate', 'datetime'),
        col('Status', 'tinyint'),
        col('ShipToAddressID', 'int', true),
        col('CreditCardApprovalCode', 'varchar(15)', true),
        col('TotalDue', 'money'),
      ],
      foreignKeys: [
        {
          name: 'FK_SalesOrderHeader_Customer',
          columns: ['CustomerID'],
          referencedTable: 'SalesLT.Customer',
          referencedColumns: ['CustomerID'],
        },
        {
          name: 'FK_SalesOrderHeader_Address',
          columns: ['ShipToAddressID'],
          referencedTable: 'SalesLT.Address',
          referencedColumns: ['AddressID'],
        },
      ],
    },
    {
      schema: 'SalesLT',
      name: 'Address',
      approxRowCount: 450,
      primaryKey: ['AddressID'],
      columns: [col('AddressID'), col('AddressLine1', 'nvarchar(60)')],
      foreignKeys: [],
    },
    {
      schema: 'dbo',
      name: 'ErrorLog',
      approxRowCount: 0,
      primaryKey: ['ErrorLogID'],
      columns: [col('ErrorLogID'), col('ErrorMessage', 'nvarchar(4000)')],
      foreignKeys: [],
    },
  ];
  return {
    database: {
      name: 'AdventureWorksLT',
      defaultSchema: 'dbo',
      collation: 'SQL_Latin1_General_CP1_CI_AS',
      ...database,
    },
    tables,
  };
}

/** Names that exist in the database but must never appear in any tool output. */
export const HIDDEN_NAMES = [
  'PasswordHash',
  'PasswordSalt',
  'CreditCardApprovalCode',
  'SalesLT.Address',
  'AddressLine1',
  'ErrorLog',
];

export async function connect(server: McpServer): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'acceptance', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

export interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
}

export async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  return (await client.callTool({ name, arguments: args })) as ToolResult;
}

export function errorText(result: ToolResult): string {
  expect(result.isError).toBe(true);
  return result.content.map((c) => c.text ?? '').join('\n');
}

/** A tool call that is rejected, either as a protocol error or as an isError result. */
export async function expectRejected(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  try {
    return errorText(await call(client, name, args));
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export function expectNoHiddenNames(value: unknown): void {
  const text = JSON.stringify(value);
  for (const name of HIDDEN_NAMES) expect(text).not.toContain(name);
}

/** Element at index, failing the test if it is missing. */
export function at<T>(items: T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`No element at index ${String(index)}`);
  return item;
}

/** An executor that fails the test if anything tries to run SQL. */
export const neverExecute: QueryExecutor = (sql) =>
  Promise.reject(new Error(`the executor must not be called (got: ${sql})`));

/** An executor that records every call and answers with a fixed result. */
export interface RecordedCall {
  sql: string;
  limits: QueryLimits;
  params: readonly QueryParam[];
}

export function recordingExecutor(
  answer:
    | QueryRows
    | ((sql: string, limits: QueryLimits, params: readonly QueryParam[]) => Promise<QueryRows>) = {
    columns: [],
    rows: [],
    truncated: false,
  },
): { executor: QueryExecutor; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const executor: QueryExecutor = (sql, limits, params = []) => {
    calls.push({ sql, limits, params });
    return typeof answer === 'function' ? answer(sql, limits, params) : Promise.resolve(answer);
  };
  return { executor, calls };
}
