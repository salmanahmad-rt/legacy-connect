/**
 * Phase 1b-i acceptance against the SQL Server container: the adapter reads the database
 * name, default schema and collation, and startup follows the collation. PROTECTED.
 * Needs `npm run db:up` and LC_MSSQL_SA_PASSWORD (see .env.example).
 */
import mssql from 'mssql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { ConfigError, parseConfig } from '../../src/config.js';
import { connectSqlServer } from '../../src/db/sqlserver.js';
import { buildCatalog } from '../../src/schema/catalog.js';

const port = Number(process.env.LC_MSSQL_PORT ?? 14330);
const saPassword = process.env.LC_MSSQL_SA_PASSWORD ?? '';
const CS_DB = 'LcCaseSensitive1b';

const connectionString = (database: string) =>
  `Server=127.0.0.1,${String(port)};Database=${database};User Id=sa;Password=${saPassword};Encrypt=true;TrustServerCertificate=true`;

const itemConfig = (table: string) =>
  parseConfig({
    database: { engine: 'sqlserver', connectionStringEnv: 'LC_TEST_DB_URL' },
    expose: [{ table, columns: '*' }],
  });

let admin: mssql.ConnectionPool;

async function dropCaseSensitiveDb(): Promise<void> {
  await admin.query(`
    USE master;
    IF DB_ID('${CS_DB}') IS NOT NULL
    BEGIN
      ALTER DATABASE [${CS_DB}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
      DROP DATABASE [${CS_DB}];
    END`);
}

beforeAll(async () => {
  if (!saPassword) throw new Error('LC_MSSQL_SA_PASSWORD is not set. Run npm run db:up first.');
  admin = await mssql.connect(connectionString('master'));
  await dropCaseSensitiveDb();
  await admin.query(`CREATE DATABASE [${CS_DB}] COLLATE Latin1_General_100_CS_AS`);
  await admin.query(`
    USE [${CS_DB}];
    CREATE TABLE dbo.Item (Id int NOT NULL PRIMARY KEY, Code int NULL, CODE2 int NULL, [CODE] int NULL);`);
}, 60_000);

afterAll(async () => {
  await dropCaseSensitiveDb();
  await admin.close();
});

describe('database info', () => {
  it('reads name, default schema and collation for AdventureWorksLT', async () => {
    const pool = await connectSqlServer(connectionString('AdventureWorksLT'));
    try {
      const schema = await pool.introspect(['SalesLT.Customer']);
      expect(schema.database).toEqual({
        name: 'AdventureWorksLT',
        defaultSchema: 'dbo',
        collation: 'SQL_Latin1_General_CP1_CI_AS',
      });
    } finally {
      await pool.close();
    }
  });

  it('reads a case-sensitive collation and keeps case-only column names apart', async () => {
    const pool = await connectSqlServer(connectionString(CS_DB));
    try {
      const schema = await pool.introspect(['dbo.Item']);
      expect(schema.database.collation).toBe('Latin1_General_100_CS_AS');
      const catalog = buildCatalog(itemConfig('dbo.Item'), schema);
      expect(catalog.caseSensitive).toBe(true);
      expect(catalog.tables[0]?.columns.map((c) => c.name)).toEqual([
        'Id',
        'Code',
        'CODE2',
        'CODE',
      ]);
    } finally {
      await pool.close();
    }
  });
});

describe('startup follows the collation', () => {
  const start = (database: string, table: string) =>
    createApp({
      config: itemConfig(table),
      env: { LC_TEST_DB_URL: connectionString(database) },
      allowWrite: true,
    });

  it('starts on a case-sensitive database when names match exactly', async () => {
    const app = await start(CS_DB, 'dbo.Item');
    await app.close();
  });

  it('refuses a config name in the wrong case on a case-sensitive database', async () => {
    await expect(start(CS_DB, 'dbo.item')).rejects.toThrow(ConfigError);
  });

  it('accepts a config name in any case on a case-insensitive database', async () => {
    const app = await start('AdventureWorksLT', 'saleslt.ADDRESS');
    await app.close();
  });
});
