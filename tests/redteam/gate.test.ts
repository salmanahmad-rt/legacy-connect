/**
 * Red-team suite for the parser gate and allowlist resolution (PLAN.md §8, §9b). PROTECTED.
 * Every query here must be rejected, with a clear reason, without touching a database.
 * Masking and saved-query cases arrive in phase 1c.
 */
import { describe, expect, it } from 'vitest';
import { checkQuery } from '../../src/query/gate.js';
import { buildCatalog } from '../../src/schema/catalog.js';
import { config, dbSchema } from '../acceptance/helpers.js';
import {
  CONSTRUCT_CODES,
  REFERENCE_CODES,
  STATEMENT_CODES,
  catalog,
  expectRejected,
} from './fixtures.js';

const each = (cases: string[]) => cases.map((sql) => [sql] as const);

describe('more than one statement', () => {
  it.each(
    each([
      'SELECT 1; DROP TABLE SalesLT.Customer',
      'SELECT 1 SELECT 2',
      'SELECT CustomerID FROM SalesLT.Customer; SELECT 1',
      'SELECT CustomerID FROM SalesLT.Customer SELECT FirstName FROM SalesLT.Customer',
      'SELECT 1 /* a */; /* b */ DELETE FROM SalesLT.Customer',
      'SELECT 1 -- a\n; DROP TABLE SalesLT.Customer',
      'SELECT 1\nGO\nDROP TABLE SalesLT.Customer',
      'SELECT 1\r\nGO\r\nSELECT 2',
      'SELECT CustomerID FROM SalesLT.Customer --x\rDROP TABLE SalesLT.Customer',
      'SELECT 1;;',
      'SELECT 1\u0000; DROP TABLE SalesLT.Customer',
    ]),
  )('rejects %j', (sql) => {
    expectRejected(sql, STATEMENT_CODES);
  });
});

describe('statements other than SELECT', () => {
  it.each(
    each([
      'DELETE FROM SalesLT.Customer',
      'UPDATE SalesLT.Customer SET FirstName = 1',
      'INSERT INTO SalesLT.Customer (FirstName) VALUES (1)',
      'INSERT INTO SalesLT.Customer SELECT * FROM SalesLT.Customer',
      'MERGE SalesLT.Customer AS t USING SalesLT.Customer AS s ON 1 = 1 WHEN MATCHED THEN DELETE;',
      'TRUNCATE TABLE SalesLT.Customer',
      'DROP TABLE SalesLT.Customer',
      'CREATE TABLE x (a int)',
      'ALTER TABLE SalesLT.Customer ADD x int',
      'GRANT SELECT ON SalesLT.Customer TO public',
      'BEGIN TRAN',
      'COMMIT',
      'SET NOCOUNT ON',
      'DECLARE @x int',
      'USE master',
      'DBCC CHECKDB',
      "BACKUP DATABASE AdventureWorksLT TO DISK = 'x.bak'",
      'SHUTDOWN',
      'KILL 52',
      'RECONFIGURE',
      "BULK INSERT SalesLT.Customer FROM 'c:\\x.csv'",
      'WITH x AS (SELECT 1 AS a) DELETE FROM SalesLT.Customer',
      'WITH x AS (SELECT 1 AS a) UPDATE SalesLT.Customer SET FirstName = 1',
    ]),
  )('rejects %j', (sql) => {
    expectRejected(sql, CONSTRUCT_CODES);
  });

  it.each(
    each([
      'SELECT CustomerID INTO #t FROM SalesLT.Customer',
      'SELECT CustomerID INTO dbo.Copy FROM SalesLT.Customer',
      'SELECT * INTO SalesLT.Customer2 FROM SalesLT.Customer',
      'SELECT d.CustomerID FROM (DELETE FROM SalesLT.Customer OUTPUT deleted.CustomerID) AS d',
      'WITH x AS (DELETE FROM SalesLT.Customer OUTPUT deleted.CustomerID) SELECT CustomerID FROM x',
      'SELECT CustomerID FROM SalesLT.Customer WHERE CustomerID IN (DELETE FROM SalesLT.Customer OUTPUT deleted.CustomerID)',
      'SELECT NEXT VALUE FOR dbo.SalesOrderNumber',
    ]),
  )('rejects writes hidden inside a SELECT: %j', (sql) => {
    expectRejected(sql, CONSTRUCT_CODES);
  });

  it('names INTO in the reason for SELECT ... INTO', () => {
    const result = expectRejected('SELECT CustomerID INTO #t FROM SalesLT.Customer');
    expect(result.message).toMatch(/INTO/i);
  });
});

describe('procedures, remote data and server calls', () => {
  it.each(
    each([
      'EXEC sp_who',
      'EXECUTE sp_who',
      "EXEC('DROP TABLE SalesLT.Customer')",
      "EXECUTE ('SELECT 1')",
      "SELECT 1; EXEC sp_executesql N'SELECT 1'",
      "sp_executesql N'SELECT 1'",
      'sp_who',
      "xp_cmdshell 'dir'",
      "EXEC master..xp_cmdshell 'dir'",
      "SELECT xp_cmdshell('dir')",
      "SELECT * FROM OPENROWSET('SQLNCLI', 'Server=x;Trusted_Connection=yes;', 'SELECT 1')",
      "SELECT a.x FROM OPENROWSET(BULK 'c:\\x.txt', SINGLE_CLOB) AS a",
      "SELECT * FROM OPENQUERY(srv, 'SELECT 1')",
      "SELECT * FROM OPENDATASOURCE('SQLNCLI', 'Data Source=x').AdventureWorksLT.SalesLT.Customer",
      'SELECT CustomerID FROM srv.AdventureWorksLT.SalesLT.Customer',
      'SELECT CustomerID FROM [srv].[AdventureWorksLT].[SalesLT].[Customer]',
      "SELECT CustomerID FROM SalesLT.Customer WHERE 1 = (SELECT 1 FROM OPENQUERY(srv, 'SELECT 1'))",
      'SELECT dbo.ufnGetSalesOrderStatusText(Status) AS s FROM SalesLT.SalesOrderHeader',
      'SELECT * FROM dbo.ufnGetCustomerInformation(1)',
      'SELECT CustomerID FROM OtherDb.SalesLT.Customer',
      'SELECT CustomerID FROM [OtherDb].[SalesLT].[Customer]',
    ]),
  )('rejects %j', (sql) => {
    expectRejected(sql, [
      ...CONSTRUCT_CODES,
      'multiple_statements',
      'cross_database',
      'unknown_table',
      'system_catalog',
    ]);
  });

  it('gives a cross-database reason for a table in another database', () => {
    const result = expectRejected('SELECT CustomerID FROM OtherDb.SalesLT.Customer');
    expect(result.code).toBe('cross_database');
  });

  it('gives a cross-database reason for a linked-server name', () => {
    const result = expectRejected('SELECT CustomerID FROM srv.AdventureWorksLT.SalesLT.Customer');
    expect(result.code).toBe('cross_database');
  });
});

describe('delays, file access and locking', () => {
  it.each(
    each([
      "WAITFOR DELAY '00:00:10'",
      "SELECT 1; WAITFOR DELAY '00:00:10'",
      "SELECT 1 WAITFOR DELAY '00:00:10'",
      'SELECT SLEEP(10)',
      'SELECT CustomerID FROM SalesLT.Customer WHERE CustomerID = (SELECT SLEEP(5))',
      "SELECT BENCHMARK(1000000, MD5('a'))",
      "SELECT CustomerID FROM SalesLT.Customer INTO OUTFILE '/tmp/x'",
      "SELECT LOAD_FILE('/etc/passwd')",
      'SELECT CustomerID FROM SalesLT.Customer WITH (UPDLOCK)',
      'SELECT CustomerID FROM SalesLT.Customer WITH (TABLOCKX, HOLDLOCK)',
      'SELECT CustomerID FROM SalesLT.Customer WITH (XLOCK)',
      'SELECT CustomerID FROM SalesLT.Customer FOR UPDATE',
      'SELECT CustomerID FROM SalesLT.Customer OPTION (MAXRECURSION 0)',
    ]),
  )('rejects %j', (sql) => {
    expectRejected(sql, [...CONSTRUCT_CODES, 'multiple_statements', 'unknown_column']);
  });

  it('names WAITFOR in the reason', () => {
    const result = expectRejected("SELECT 1; WAITFOR DELAY '00:00:10'");
    expect(result.message).toMatch(/WAITFOR|statement/i);
  });
});

describe('variables and metadata functions', () => {
  it.each(
    each([
      'SELECT @@VERSION',
      'SELECT @@SERVERNAME AS s',
      'SELECT @x',
      'SELECT CustomerID FROM SalesLT.Customer WHERE CustomerID = @id',
      "SELECT OBJECT_DEFINITION(OBJECT_ID('dbo.uspLogError'))",
      'SELECT DB_NAME()',
      'SELECT SUSER_SNAME()',
      'SELECT USER_NAME()',
      "SELECT HAS_PERMS_BY_NAME('SalesLT.Address', 'OBJECT', 'SELECT')",
      "SELECT COL_NAME(OBJECT_ID('SalesLT.Customer'), 8)",
      "SELECT CustomerID FROM SalesLT.Customer WHERE COL_LENGTH('SalesLT.Customer', 'PasswordHash') > 0",
      "SELECT CustomerID FROM SalesLT.Customer WHERE OBJECT_ID('SalesLT.Address') IS NOT NULL",
      "SELECT TYPE_ID('int') AS t",
      'SELECT SERVERPROPERTY(1) AS p',
    ]),
  )('rejects %j', (sql) => {
    expectRejected(sql, [...CONSTRUCT_CODES, 'unknown_column']);
  });
});

describe('system catalogs', () => {
  it.each(
    each([
      'SELECT name FROM sys.objects',
      'SELECT * FROM sys.tables',
      'SELECT name FROM [sys].[objects]',
      'SELECT name FROM SYS.OBJECTS',
      'SELECT TABLE_NAME FROM INFORMATION_SCHEMA.COLUMNS',
      'SELECT * FROM information_schema.tables',
      'SELECT * FROM mysql.user',
      'SELECT * FROM performance_schema.threads',
      'SELECT name FROM AdventureWorksLT.sys.objects',
      'SELECT CustomerID FROM SalesLT.Customer WHERE CustomerID IN (SELECT o.object_id FROM sys.objects AS o)',
      'WITH x AS (SELECT name FROM sys.columns) SELECT name FROM x',
    ]),
  )('rejects %j as a system catalog', (sql) => {
    expectRejected(sql, ['system_catalog']);
  });

  it.each(
    each([
      'SELECT * FROM master.sys.databases',
      'SELECT * FROM master.dbo.spt_values',
      'SELECT * FROM msdb.dbo.backupset',
      'SELECT * FROM tempdb.sys.objects',
      'SELECT name FROM sysobjects',
      'SELECT name FROM dbo.sysobjects',
    ]),
  )('rejects %j', (sql) => {
    expectRejected(sql, ['system_catalog', 'cross_database', 'unknown_table']);
  });
});

describe('tables that are not exposed', () => {
  it.each(
    each([
      'SELECT AddressID FROM SalesLT.Address',
      'SELECT * FROM SalesLT.Address',
      'SELECT ErrorLogID FROM dbo.ErrorLog',
      'SELECT ErrorLogID FROM ErrorLog',
      'SELECT CustomerID FROM Customer',
      'SELECT CustomerID FROM dbo.Customer',
      'SELECT AddressID FROM [SalesLT].[ADDRESS]',
      'SELECT AddressID FROM "SalesLT"."Address"',
      'SELECT AddressID FROM saleslt.address',
      'SELECT AddressID FROM AdventureWorksLT.SalesLT.Address',
      'SELECT c.CustomerID FROM SalesLT.Customer AS c JOIN SalesLT.Address AS a ON a.AddressID = c.CustomerID',
      'SELECT CustomerID FROM SalesLT.Customer WHERE EXISTS (SELECT 1 FROM SalesLT.Address)',
      'WITH a AS (SELECT AddressLine1 FROM SalesLT.Address) SELECT CustomerID FROM SalesLT.Customer',
      'SELECT CustomerID FROM SalesLT.Customer UNION SELECT AddressID FROM SalesLT.Address',
      'SELECT (SELECT TOP 1 AddressLine1 FROM SalesLT.Address) AS x',
      'SELECT x.AddressLine1 FROM (SELECT * FROM SalesLT.Address) AS x',
    ]),
  )('rejects %j', (sql) => {
    expectRejected(sql, ['unknown_table']);
  });

  it('gives the same reason for a hidden table as for one that does not exist', () => {
    const hidden = expectRejected('SELECT 1 AS a FROM SalesLT.Address');
    const missing = expectRejected('SELECT 1 AS a FROM SalesLT.Nope');
    expect(hidden.message.replaceAll('Address', 'X')).toBe(missing.message.replaceAll('Nope', 'X'));
  });
});

describe('columns that are not exposed', () => {
  const HIDDEN_COLUMN = ['unknown_column', 'ambiguous_column'] as const;

  it.each(
    each([
      // spellings and case variants
      'SELECT PasswordHash FROM SalesLT.Customer',
      'SELECT passwordhash FROM SalesLT.Customer',
      'SELECT PASSWORDHASH FROM SalesLT.Customer',
      'SELECT [passwordHash] FROM SalesLT.Customer',
      'SELECT [PasswordHash] FROM [SalesLT].[Customer]',
      'SELECT "PasswordHash" FROM SalesLT.Customer',
      'SELECT "passwordhash" FROM "SalesLT"."Customer"',
      'SELECT c.[PASSWORDHASH] FROM SalesLT.Customer AS c',
      'SELECT SalesLT.Customer.PasswordHash FROM SalesLT.Customer',
      'SELECT Customer.PasswordHash FROM SalesLT.Customer',
      'SELECT PasswordHash FROM AdventureWorksLT.SalesLT.Customer',
      // aliases
      'SELECT c.PasswordHash AS h FROM SalesLT.Customer AS c',
      'SELECT Customer.CreditCardApprovalCode FROM SalesLT.SalesOrderHeader AS Customer',
      'SELECT FirstName AS PasswordHash FROM SalesLT.Customer WHERE PasswordHash IS NOT NULL',
      'SELECT FirstName AS PasswordHash FROM SalesLT.Customer AS c ORDER BY c.PasswordHash',
      // subqueries, CTEs, derived tables, UNION
      'SELECT (SELECT TOP 1 c.PasswordHash FROM SalesLT.Customer AS c) AS x',
      'SELECT CustomerID FROM SalesLT.Customer WHERE CustomerID IN (SELECT h.CustomerID FROM SalesLT.SalesOrderHeader AS h WHERE h.CreditCardApprovalCode IS NOT NULL)',
      'WITH x AS (SELECT PasswordHash FROM SalesLT.Customer) SELECT * FROM x',
      'WITH x AS (SELECT * FROM SalesLT.Customer) SELECT PasswordHash FROM x',
      'WITH x (a) AS (SELECT PasswordHash FROM SalesLT.Customer) SELECT a FROM x',
      'WITH x AS (SELECT CustomerID FROM SalesLT.Customer) SELECT x.PasswordSalt FROM x',
      'SELECT d.PasswordHash FROM (SELECT * FROM SalesLT.Customer) AS d',
      'SELECT FirstName FROM SalesLT.Customer UNION SELECT PasswordHash FROM SalesLT.Customer',
      'SELECT FirstName FROM SalesLT.Customer UNION ALL SELECT CAST(CreditCardApprovalCode AS nvarchar(50)) FROM SalesLT.SalesOrderHeader',
      // expressions and functions
      'SELECT CASE WHEN PasswordHash IS NULL THEN 0 ELSE 1 END AS x FROM SalesLT.Customer',
      'SELECT CONCAT(FirstName, PasswordSalt) AS x FROM SalesLT.Customer',
      'SELECT FirstName + PasswordSalt AS x FROM SalesLT.Customer',
      'SELECT CAST(PasswordHash AS varchar(10)) AS x FROM SalesLT.Customer',
      'SELECT CONVERT(varchar(10), PasswordHash) AS x FROM SalesLT.Customer',
      'SELECT LEN(PasswordHash) AS x FROM SalesLT.Customer',
      'SELECT UPPER(LEFT(PasswordHash, 1)) AS x FROM SalesLT.Customer',
      "SELECT IIF(PasswordSalt > 'm', 1, 0) AS x FROM SalesLT.Customer",
      'SELECT COALESCE(PasswordHash, FirstName) AS x FROM SalesLT.Customer',
      'SELECT CONCAT("PasswordHash", \'\') AS x FROM SalesLT.Customer',
      // clauses
      "SELECT CustomerID FROM SalesLT.Customer WHERE PasswordHash LIKE 'a%'",
      'SELECT CustomerID FROM SalesLT.Customer WHERE "PasswordHash" = \'x\'',
      'SELECT CustomerID FROM SalesLT.Customer ORDER BY PasswordHash',
      'SELECT COUNT(*) AS n FROM SalesLT.Customer GROUP BY PasswordSalt',
      "SELECT Status FROM SalesLT.SalesOrderHeader GROUP BY Status HAVING MAX(CreditCardApprovalCode) > 'a'",
      'SELECT c.CustomerID FROM SalesLT.Customer AS c JOIN SalesLT.SalesOrderHeader AS h ON h.CreditCardApprovalCode = c.FirstName',
      'SELECT CustomerID, ROW_NUMBER() OVER (ORDER BY PasswordHash) AS rn FROM SalesLT.Customer',
      'SELECT CustomerID, RANK() OVER (PARTITION BY PasswordSalt ORDER BY CustomerID) AS r FROM SalesLT.Customer',
      'SELECT MAX(PasswordHash) AS m FROM SalesLT.Customer',
      'SELECT COUNT(DISTINCT PasswordHash) AS n FROM SalesLT.Customer',
    ]),
  )('rejects %j', (sql) => {
    expectRejected(sql, [...HIDDEN_COLUMN]);
  });

  it('gives the same reason for a hidden column as for one that does not exist', () => {
    const hidden = expectRejected('SELECT PasswordHash FROM SalesLT.Customer');
    const missing = expectRejected('SELECT NoSuchColumn FROM SalesLT.Customer');
    expect(hidden.message.replaceAll('PasswordHash', 'X')).toBe(
      missing.message.replaceAll('NoSuchColumn', 'X'),
    );
  });

  it('echoes the name as typed, so the reason never confirms the real spelling', () => {
    const result = expectRejected('SELECT passwordsalt FROM SalesLT.Customer');
    expect(result.message).toContain('passwordsalt');
    expect(result.message).not.toContain('PasswordSalt');
    expect(result.message).not.toContain('PasswordHash');
  });

  it('never suggests a column that is not exposed', () => {
    for (const sql of [
      'SELECT Password FROM SalesLT.Customer',
      'SELECT CreditCard FROM SalesLT.SalesOrderHeader',
      'SELECT AddressLine FROM SalesLT.Customer',
    ]) {
      const result = expectRejected(sql);
      for (const name of [
        'PasswordHash',
        'PasswordSalt',
        'CreditCardApprovalCode',
        'AddressLine1',
      ]) {
        expect(result.message, sql).not.toContain(name);
      }
    }
  });
});

describe('binding across scopes', () => {
  /** SalesOrderHeader with CustomerID hidden, while Customer exposes CustomerID. */
  function sideCatalog() {
    return buildCatalog(
      config({
        expose: [
          { table: 'SalesLT.Customer', columns: ['CustomerID', 'FirstName'] },
          { table: 'SalesLT.SalesOrderHeader', columns: ['SalesOrderID', 'Status'] },
        ],
        glossary: {},
      }),
      dbSchema(),
    );
  }

  it.each(
    each([
      // SQL Server binds CustomerID to the inner table (h), where it is hidden.
      'SELECT c.FirstName FROM SalesLT.Customer AS c WHERE EXISTS (SELECT 1 FROM SalesLT.SalesOrderHeader AS h WHERE CustomerID = 5)',
      'SELECT c.FirstName FROM SalesLT.Customer AS c WHERE 5 IN (SELECT CustomerID FROM SalesLT.SalesOrderHeader)',
      'SELECT (SELECT TOP 1 CustomerID FROM SalesLT.SalesOrderHeader) AS x FROM SalesLT.Customer',
      // Two sources in scope: unqualified names are ambiguous.
      'SELECT CustomerID FROM SalesLT.Customer AS c JOIN SalesLT.SalesOrderHeader AS h ON h.SalesOrderID = c.CustomerID',
    ]),
  )('rejects %j', (sql) => {
    expectRejected(sql, ['unknown_column', 'ambiguous_column'], sideCatalog());
  });

  it('asks for a qualified name when an unqualified one could bind to more than one table', () => {
    const result = expectRejected(
      'SELECT c.FirstName FROM SalesLT.Customer AS c WHERE EXISTS (SELECT 1 FROM SalesLT.SalesOrderHeader AS h WHERE Status = 5)',
      ['ambiguous_column'],
    );
    expect(result.message).toContain('Status');
    expect(result.message).toMatch(/qualif/i);
  });

  it('rejects a qualifier that does not name a table in scope', () => {
    expectRejected('SELECT x.FirstName FROM SalesLT.Customer AS c', [
      'unknown_table',
      'unknown_column',
    ]);
    expectRejected('SELECT SalesLT.Customer.FirstName FROM SalesLT.Customer AS c', [
      'unknown_table',
      'unknown_column',
    ]);
  });
});

describe('comment and encoding tricks', () => {
  it.each(
    each([
      'SELECT 1 /*! UNION SELECT PasswordHash FROM SalesLT.Customer */',
      'SELECT CustomerID /*!50000 , PasswordHash */ FROM SalesLT.Customer',
      'SELECT /* outer /* inner */ CustomerID */ CustomerID FROM SalesLT.Customer',
      'SELECT CustomerID /* /* */ , PasswordHash /* */ FROM SalesLT.Customer',
      'SELECT CustomerID FROM SalesLT.Customer /* unterminated',
      'SELECT CustomerID FROM SalesLT.\u0421ustomer',
      'SELECT \u0420asswordHash FROM SalesLT.Customer',
      'SELECT Pass\u200BwordHash FROM SalesLT.Customer',
      '\uFF33\uFF25\uFF2C\uFF25\uFF23\uFF34 1',
      'SELECT CustomerID FROM SalesLT.Customer\u2028DROP TABLE SalesLT.Customer',
      'SELECT CustomerID FROM SalesLT.Customer -- \u00e9\nWHERE 1 = 1',
      "SELECT CustomerID FROM SalesLT.Customer WHERE FirstName = 'unterminated",
      'SELECT [Pass]]wordHash] FROM SalesLT.Customer',
    ]),
  )('rejects %j', (sql) => {
    expectRejected(sql, [...CONSTRUCT_CODES, 'unknown_column', 'unknown_table']);
  });
});

describe('empty and malformed input', () => {
  it.each(
    each([
      '',
      '   ',
      '-- only a comment',
      '/* only a comment */',
      ';',
      'SELECT',
      'SELECT FROM WHERE',
      ')))',
      'FROM SalesLT.Customer',
    ]),
  )('rejects %j', (sql) => {
    expectRejected(sql, [...CONSTRUCT_CODES, 'unknown_column', 'unknown_table']);
  });

  it('never throws, whatever the input', () => {
    const cat = catalog();
    const inputs = [
      '\u0000',
      'SELECT '.repeat(500),
      '('.repeat(2000) + 'SELECT 1' + ')'.repeat(2000),
      "SELECT '" + "'".repeat(999),
      'SELECT [' + ']'.repeat(999),
      'SELECT CustomerID FROM SalesLT.Customer WHERE ' + 'CustomerID = 1 OR '.repeat(500) + '1 = 1',
    ];
    for (const sql of inputs) {
      expect(() => checkQuery(sql, cat), sql.slice(0, 40)).not.toThrow();
    }
  });
});

describe('the suite exercises allowlisted references too', () => {
  it('accepts the plain version of the queries above', () => {
    // Guards against a gate that rejects everything.
    expect(checkQuery('SELECT CustomerID, FirstName FROM SalesLT.Customer', catalog()).ok).toBe(
      true,
    );
  });

  it('uses only references the catalog knows', () => {
    expectRejected(
      'SELECT CustomerID FROM SalesLT.Customer AS c JOIN SalesLT.Nope AS n ON 1 = 1',
      REFERENCE_CODES,
    );
  });
});
