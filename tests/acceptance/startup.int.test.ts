/**
 * Phase 1a acceptance against the AdventureWorksLT container. PROTECTED.
 * Needs `npm run db:up` and LC_MSSQL_SA_PASSWORD (see .env.example).
 */
import { randomBytes } from 'node:crypto';
import mssql from 'mssql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseConfig } from '../../src/config.js';
import { WritePermissionError } from '../../src/permissions.js';
import { call, connect } from './helpers.js';

const port = Number(process.env.LC_MSSQL_PORT ?? 14330);
const saPassword = process.env.LC_MSSQL_SA_PASSWORD ?? '';
const readerPassword = `Rd-${randomBytes(12).toString('hex')}-1a`;
const writerPassword = `Wr-${randomBytes(12).toString('hex')}-1a`;
const sideDoorPassword = `Sd-${randomBytes(12).toString('hex')}-1a`;

const connectionString = (user: string, password: string) =>
  `Server=127.0.0.1,${String(port)};Database=AdventureWorksLT;User Id=${user};Password=${password};Encrypt=true;TrustServerCertificate=true`;

const config = parseConfig({
  database: { engine: 'sqlserver', connectionStringEnv: 'LC_TEST_DB_URL' },
  expose: [
    {
      table: 'SalesLT.Customer',
      columns: ['CustomerID', 'FirstName', 'LastName', 'EmailAddress', 'Phone'],
      mask: { EmailAddress: 'email', Phone: 'last4' },
    },
    { table: 'SalesLT.SalesOrderHeader', columns: '*', hide: ['CreditCardApprovalCode'] },
  ],
});

let admin: mssql.ConnectionPool;

async function dropLogins(): Promise<void> {
  for (const name of ['lc_reader_1a', 'lc_writer_1a', 'lc_sidedoor_1a']) {
    await admin.query(
      `IF USER_ID('${name}') IS NOT NULL DROP USER [${name}];
       IF SUSER_ID('${name}') IS NOT NULL DROP LOGIN [${name}];`,
    );
  }
}

beforeAll(async () => {
  if (!saPassword) throw new Error('LC_MSSQL_SA_PASSWORD is not set. Run npm run db:up first.');
  admin = await mssql.connect(connectionString('sa', saPassword));
  await dropLogins();
  await admin.query(`
    CREATE LOGIN lc_reader_1a WITH PASSWORD = '${readerPassword}', CHECK_POLICY = OFF;
    CREATE USER lc_reader_1a FOR LOGIN lc_reader_1a;
    GRANT SELECT ON SCHEMA::SalesLT TO lc_reader_1a;
    CREATE LOGIN lc_writer_1a WITH PASSWORD = '${writerPassword}', CHECK_POLICY = OFF;
    CREATE USER lc_writer_1a FOR LOGIN lc_writer_1a;
    GRANT SELECT ON SCHEMA::SalesLT TO lc_writer_1a;
    GRANT INSERT ON SalesLT.Customer TO lc_writer_1a;
    CREATE LOGIN lc_sidedoor_1a WITH PASSWORD = '${sideDoorPassword}', CHECK_POLICY = OFF;
    CREATE USER lc_sidedoor_1a FOR LOGIN lc_sidedoor_1a;
    GRANT SELECT ON SCHEMA::SalesLT TO lc_sidedoor_1a;
    GRANT UPDATE ON SalesLT.Address TO lc_sidedoor_1a;
    GRANT EXECUTE ON dbo.uspLogError TO lc_sidedoor_1a;
  `);
});

afterAll(async () => {
  await dropLogins();
  await admin.close();
});

async function startupError(env: Record<string, string>, password: string): Promise<string> {
  try {
    const app = await createApp({ config, env, allowWrite: false });
    await app.close();
  } catch (error) {
    expect(error).toBeInstanceOf(WritePermissionError);
    const message = (error as Error).message;
    expect(message).toContain('--i-understand-write-risk');
    expect(message).not.toContain(password);
    return message;
  }
  throw new Error('expected createApp to refuse a login that can write');
}

describe('startup against SQL Server', () => {
  it('starts with a SELECT-only login and serves the real schema', async () => {
    const app = await createApp({
      config,
      env: { LC_TEST_DB_URL: connectionString('lc_reader_1a', readerPassword) },
      allowWrite: false,
    });
    const client = await connect(app.server);
    try {
      const list = await call(client, 'list_tables');
      const tables = (
        list.structuredContent as { tables: { name: string; approxRowCount: number | null }[] }
      ).tables;
      expect(tables.map((t) => t.name)).toEqual(['SalesLT.Customer', 'SalesLT.SalesOrderHeader']);
      expect(tables[0]?.approxRowCount).toBe(847);

      const described = await call(client, 'describe_table', { table: 'SalesLT.Customer' });
      const columns = (
        described.structuredContent as {
          columns: { name: string; dataType: string; primaryKey: boolean }[];
        }
      ).columns;
      expect(columns.map((c) => c.name)).toEqual([
        'CustomerID',
        'FirstName',
        'LastName',
        'EmailAddress',
        'Phone',
      ]);
      expect(columns[0]).toMatchObject({ name: 'CustomerID', dataType: 'int', primaryKey: true });
      expect(JSON.stringify(described)).not.toContain('PasswordHash');

      const header = await call(client, 'describe_table', { table: 'SalesLT.SalesOrderHeader' });
      const text = JSON.stringify(header);
      expect(text).not.toContain('CreditCardApprovalCode');
      expect(text).toContain('"otherTable":"SalesLT.Customer"');
      expect(text).not.toContain('SalesLT.Address');
    } finally {
      await client.close();
      await app.close();
    }
  });

  it('refuses a login with INSERT on an exposed table', async () => {
    const message = await startupError(
      { LC_TEST_DB_URL: connectionString('lc_writer_1a', writerPassword) },
      writerPassword,
    );
    expect(message).toContain('INSERT');
  });

  it('refuses a login that can write to a table or run a procedure outside the exposed tables', async () => {
    const message = await startupError(
      { LC_TEST_DB_URL: connectionString('lc_sidedoor_1a', sideDoorPassword) },
      sideDoorPassword,
    );
    expect(message).toContain('UPDATE');
    expect(message).toContain('EXECUTE');
  });

  it('refuses the sa login', async () => {
    await startupError({ LC_TEST_DB_URL: connectionString('sa', saPassword) }, saPassword);
  });

  it('starts a login that can write only with the explicit override', async () => {
    const app = await createApp({
      config,
      env: { LC_TEST_DB_URL: connectionString('lc_writer_1a', writerPassword) },
      allowWrite: true,
    });
    await app.close();
  });
});
