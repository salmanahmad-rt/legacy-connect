/**
 * Phase 1b-i acceptance: what the parser gate lets through, and how it names what it read.
 * PROTECTED: the implementer must not edit files under tests/acceptance.
 */
import { describe, expect, it } from 'vitest';
import { checkQuery, type GateResult } from '../../src/query/gate.js';
import { buildCatalog } from '../../src/schema/catalog.js';
import type { DbSchema } from '../../src/schema/types.js';
import { config, dbSchema } from './helpers.js';

const catalog = () => buildCatalog(config(), dbSchema());

function accepted(sql: string, cat = catalog()): Extract<GateResult, { ok: true }> {
  const result = checkQuery(sql, cat);
  if (!result.ok) throw new Error(`Expected ${sql} to pass, got ${result.code}: ${result.message}`);
  return result;
}

function rejected(sql: string, cat = catalog()): Extract<GateResult, { ok: false }> {
  const result = checkQuery(sql, cat);
  if (result.ok) throw new Error(`Expected ${sql} to be rejected, got ${JSON.stringify(result)}`);
  return result;
}

const FIRST_NAME = { tables: ['SalesLT.Customer'], columns: ['SalesLT.Customer.FirstName'] };

describe('queries that pass', () => {
  it.each([
    'SELECT CustomerID, FirstName FROM SalesLT.Customer',
    'SELECT CustomerID FROM SalesLT.Customer;',
    'SELECT TOP 5 c.FirstName FROM SalesLT.Customer AS c',
    'SELECT c.CustomerID, h.SalesOrderID FROM SalesLT.Customer AS c JOIN SalesLT.SalesOrderHeader AS h ON h.CustomerID = c.CustomerID ORDER BY h.SalesOrderID OFFSET 0 ROWS FETCH NEXT 10 ROWS ONLY',
    'SELECT c.CustomerID FROM SalesLT.Customer AS c LEFT JOIN SalesLT.SalesOrderHeader AS h ON h.CustomerID = c.CustomerID WHERE h.SalesOrderID IS NULL',
    'SELECT CustomerID, ROW_NUMBER() OVER (ORDER BY CustomerID) AS rn FROM SalesLT.Customer',
    'SELECT CASE WHEN Status = 5 THEN CAST(SalesOrderID AS bigint) ELSE 0 END AS x FROM SalesLT.SalesOrderHeader',
    'SELECT FirstName FROM SalesLT.Customer UNION ALL SELECT CompanyName FROM SalesLT.Customer',
    'SELECT Status, COUNT(*) AS n FROM SalesLT.SalesOrderHeader GROUP BY Status HAVING COUNT(*) > 1',
    'SELECT FirstName FROM SalesLT.Customer -- a note',
    'SELECT FirstName /* a note */ FROM SalesLT.Customer',
    'SELECT d.n FROM (SELECT FirstName AS n FROM SalesLT.Customer) AS d',
    'SELECT FirstName FROM SalesLT.Customer WHERE CustomerID IN (SELECT h.CustomerID FROM SalesLT.SalesOrderHeader AS h)',
    'SELECT c.FirstName FROM SalesLT.Customer AS c WHERE EXISTS (SELECT 1 FROM SalesLT.SalesOrderHeader AS h WHERE h.CustomerID = c.CustomerID)',
    'WITH x AS (SELECT CustomerID FROM SalesLT.Customer) SELECT CustomerID FROM x',
    'WITH x (id, n) AS (SELECT CustomerID, FirstName FROM SalesLT.Customer) SELECT id, n FROM x',
    'SELECT FirstName AS x FROM SalesLT.Customer ORDER BY x',
    'SELECT FirstName AS PasswordHash FROM SalesLT.Customer ORDER BY PasswordHash',
    "SELECT FirstName FROM SalesLT.Customer WHERE FirstName LIKE N'A%'",
    "SELECT N'Müller' AS name",
    "SELECT 'it''s; DROP TABLE x --' AS s",
    "SELECT ';' AS semi, '/*' AS c, '\"PasswordHash\"' AS q",
    'SELECT 1 AS one',
    'SELECT GETDATE() AS now',
    'SELECT UPPER(LEFT(FirstName, 1)) + LOWER(SUBSTRING(FirstName, 2, 50)) AS n, LEN(FirstName) AS l, DATEADD(day, 1, GETDATE()) AS d FROM SalesLT.Customer',
    "SELECT COALESCE(CompanyName, FirstName) AS n, ISNULL(CompanyName, N'') AS c, IIF(CustomerID > 5, 1, 0) AS b FROM SalesLT.Customer",
    'SELECT YEAR(OrderDate) AS y, SUM(SalesOrderID) AS t, AVG(Status) AS a, MIN(OrderDate) AS f, MAX(OrderDate) AS l FROM SalesLT.SalesOrderHeader GROUP BY YEAR(OrderDate)',
    'SELECT EmailAddress, Phone FROM SalesLT.Customer',
    'SELECT COUNT(*) AS n FROM SalesLT.Customer',
  ])('accepts %j', (sql) => {
    accepted(sql);
  });
});

describe('identifier normalization', () => {
  it.each([
    'SELECT FirstName FROM SalesLT.Customer',
    'select firstname from saleslt.customer',
    'SELECT FIRSTNAME FROM SALESLT.CUSTOMER',
    'SELECT [FirstName] FROM [SalesLT].[Customer]',
    'SELECT [firstname] FROM [saleslt].[CUSTOMER]',
    'SELECT "FirstName" FROM "SalesLT"."Customer"',
    'SELECT "firstName" FROM SalesLT."customer"',
    'SELECT FirstName FROM AdventureWorksLT.SalesLT.Customer',
    'SELECT FirstName FROM [AdventureWorksLT].[SalesLT].[Customer]',
    'SELECT c.FirstName FROM SalesLT.Customer AS c',
    'SELECT C.firstname FROM SalesLT.Customer c',
    'SELECT Customer.FirstName FROM SalesLT.Customer',
    'SELECT SalesLT.Customer.FirstName FROM SalesLT.Customer',
    'SELECT [SalesLT].[Customer].[FirstName] FROM [SalesLT].[Customer]',
  ])('%j resolves to SalesLT.Customer.FirstName', (sql) => {
    const result = accepted(sql);
    expect({ tables: result.tables, columns: result.columns }).toEqual(FIRST_NAME);
  });

  it('resolves an unqualified table name in the default schema only', () => {
    const withSalesLT = buildCatalog(config(), dbSchema({ defaultSchema: 'SalesLT' }));
    const result = accepted('SELECT FirstName FROM Customer', withSalesLT);
    expect({ tables: result.tables, columns: result.columns }).toEqual(FIRST_NAME);

    // With the default schema dbo, Customer means dbo.Customer, which is not exposed.
    expect(rejected('SELECT FirstName FROM Customer').code).toBe('unknown_table');
  });

  it('reports every table and column read, by canonical name, sorted and unique', () => {
    const result = accepted(
      'SELECT c.customerid, H.SalesOrderID FROM saleslt.customer AS c JOIN SalesLT.SalesOrderHeader AS h ON h.customerID = c.CustomerID WHERE h.Status = 5 ORDER BY h.OrderDate',
    );
    expect(result.tables).toEqual(['SalesLT.Customer', 'SalesLT.SalesOrderHeader']);
    expect(result.columns).toEqual([
      'SalesLT.Customer.CustomerID',
      'SalesLT.SalesOrderHeader.CustomerID',
      'SalesLT.SalesOrderHeader.OrderDate',
      'SalesLT.SalesOrderHeader.SalesOrderID',
      'SalesLT.SalesOrderHeader.Status',
    ]);
  });

  it('traces CTE and derived-table columns back to the base columns', () => {
    const cte = accepted(
      'WITH x (id, n) AS (SELECT CustomerID, UPPER(FirstName) FROM SalesLT.Customer) SELECT n FROM x WHERE id > 5',
    );
    expect(cte.tables).toEqual(['SalesLT.Customer']);
    expect(cte.columns).toEqual(['SalesLT.Customer.CustomerID', 'SalesLT.Customer.FirstName']);

    const derived = accepted(
      'SELECT d.n FROM (SELECT CompanyName AS n FROM SalesLT.Customer) AS d',
    );
    expect(derived.columns).toEqual(['SalesLT.Customer.CompanyName']);
  });

  it('rejects SELECT * and t.*, listing the visible columns instead', () => {
    for (const sql of [
      'SELECT * FROM SalesLT.Customer',
      'SELECT c.* FROM SalesLT.Customer AS c',
      'WITH x AS (SELECT * FROM SalesLT.Customer) SELECT x.FirstName FROM x',
      'SELECT c.FirstName FROM SalesLT.Customer AS c WHERE EXISTS (SELECT * FROM SalesLT.SalesOrderHeader AS h WHERE h.CustomerID = c.CustomerID)',
    ]) {
      const result = rejected(sql);
      expect(result.code, sql).toBe('blocked_construct');
      expect(result.message, sql).toContain('describe_table');
    }
    const result = rejected('SELECT * FROM SalesLT.Customer');
    for (const name of ['CustomerID', 'FirstName', 'CompanyName', 'EmailAddress', 'Phone']) {
      expect(result.message).toContain(name);
    }
    expect(result.message).not.toContain('PasswordHash');
    expect(result.message).not.toContain('PasswordSalt');
  });

  it('still accepts COUNT(*)', () => {
    expect(accepted('SELECT COUNT(*) AS n FROM SalesLT.Customer').columns).toEqual([]);
  });
});

describe('reasons', () => {
  it('names an unknown column as typed and the table it was looked up in', () => {
    const result = rejected('SELECT Nickname FROM SalesLT.Customer');
    expect(result.code).toBe('unknown_column');
    expect(result.message).toContain('`Nickname`');
    expect(result.message).toContain('SalesLT.Customer');
  });

  it('names an unknown table as typed', () => {
    const result = rejected('SELECT a FROM SalesLT.Product');
    expect(result.code).toBe('unknown_table');
    expect(result.message).toContain('`SalesLT.Product`');
  });

  it('says what to do when a column needs a table qualifier', () => {
    const result = rejected(
      'SELECT CustomerID FROM SalesLT.Customer AS c JOIN SalesLT.SalesOrderHeader AS h ON h.CustomerID = c.CustomerID',
    );
    expect(result.code).toBe('ambiguous_column');
    expect(result.message).toContain('CustomerID');
    expect(result.message).toMatch(/c\.CustomerID|h\.CustomerID|qualif/i);
  });

  it('explains a parse failure without echoing internals', () => {
    const result = rejected('SELECT FROM WHERE');
    expect(result.code).toBe('parse_error');
    expect(result.message).toMatch(/parse|SELECT/i);
    expect(result.message).not.toMatch(/node_modules|at Object\.|peg\$/);
  });

  it('calls system catalogs out by name', () => {
    const result = rejected('SELECT name FROM sys.objects');
    expect(result.code).toBe('system_catalog');
    expect(result.message).toMatch(/system/i);
  });

  it('says when a column has no table in scope', () => {
    const result = rejected('SELECT USER AS u');
    expect(result.code).toBe('unknown_column');
    expect(result.message).toContain('no table in scope for column `USER`');
  });

  it('blocks FOR JSON and FOR XML, which pack the result into one value', () => {
    for (const [sql, word] of [
      ['SELECT FirstName FROM SalesLT.Customer FOR JSON PATH', 'JSON'],
      ['SELECT FirstName FROM SalesLT.Customer FOR XML RAW', 'XML'],
    ] as const) {
      const result = rejected(sql);
      expect(result.code, sql).toBe('blocked_construct');
      expect(result.message, sql).toContain(word);
    }
  });

  it('says only one statement is allowed', () => {
    const result = rejected('SELECT 1; SELECT 2');
    expect(result.code).toBe('multiple_statements');
    expect(result.message).toMatch(/one/i);
  });
});

describe('case-sensitive databases', () => {
  const caseSensitive = () =>
    buildCatalog(config(), dbSchema({ collation: 'Latin1_General_100_CS_AS' }));

  it('matches names exactly', () => {
    const cat = caseSensitive();
    const result = accepted('SELECT [FirstName] FROM "SalesLT".[Customer]', cat);
    expect({ tables: result.tables, columns: result.columns }).toEqual(FIRST_NAME);
    expect(rejected('SELECT FirstName FROM saleslt.customer', cat).code).toBe('unknown_table');
    expect(rejected('SELECT firstname FROM SalesLT.Customer', cat).code).toBe('unknown_column');
    expect(rejected('SELECT C.FirstName FROM SalesLT.Customer AS c', cat).code).toMatch(
      /unknown_(table|column)/,
    );
  });

  it('keeps columns that differ only by case apart', () => {
    const schema: DbSchema = {
      database: { name: 'Shop', defaultSchema: 'dbo', collation: 'Latin1_General_100_BIN2' },
      tables: [
        {
          schema: 'dbo',
          name: 'Item',
          approxRowCount: 1,
          primaryKey: ['Id'],
          columns: [
            { name: 'Id', dataType: 'int', nullable: false },
            { name: 'Code', dataType: 'int', nullable: false },
            { name: 'CODE', dataType: 'int', nullable: false },
          ],
          foreignKeys: [],
        },
      ],
    };
    const cat = buildCatalog(
      config({ expose: [{ table: 'dbo.Item', columns: ['Id', 'CODE'] }], glossary: {} }),
      schema,
    );
    expect(accepted('SELECT CODE FROM dbo.Item', cat).columns).toEqual(['dbo.Item.CODE']);
    expect(rejected('SELECT Code FROM dbo.Item', cat).code).toBe('unknown_column');
    expect(accepted('SELECT Id FROM Shop.dbo.Item', cat).tables).toEqual(['dbo.Item']);
  });
});
