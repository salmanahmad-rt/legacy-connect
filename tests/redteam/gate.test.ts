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
import {
  MULTI_STATEMENT,
  NON_SELECT,
  HIDDEN_WRITES,
  PROCEDURES_REMOTE,
  DELAYS_FILES_LOCKS,
  VARIABLES_METADATA,
  SYSTEM_CATALOGS,
  OTHER_SYSTEM_DATABASES,
  HIDDEN_TABLES,
  HIDDEN_COLUMNS,
  CROSS_SCOPE_BINDING,
  COMMENT_ENCODING,
  EMPTY_MALFORMED,
} from './cases.js';

const each = (cases: string[]) => cases.map((sql) => [sql] as const);

describe('more than one statement', () => {
  it.each(each(MULTI_STATEMENT))('rejects %j', (sql) => {
    expectRejected(sql, STATEMENT_CODES);
  });
});

describe('statements other than SELECT', () => {
  it.each(each(NON_SELECT))('rejects %j', (sql) => {
    expectRejected(sql, CONSTRUCT_CODES);
  });

  it.each(each(HIDDEN_WRITES))('rejects writes hidden inside a SELECT: %j', (sql) => {
    expectRejected(sql, CONSTRUCT_CODES);
  });

  it('names INTO in the reason for SELECT ... INTO', () => {
    const result = expectRejected('SELECT CustomerID INTO #t FROM SalesLT.Customer');
    expect(result.message).toMatch(/INTO/i);
  });
});

describe('procedures, remote data and server calls', () => {
  it.each(each(PROCEDURES_REMOTE))('rejects %j', (sql) => {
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
  it.each(each(DELAYS_FILES_LOCKS))('rejects %j', (sql) => {
    expectRejected(sql, [...CONSTRUCT_CODES, 'multiple_statements', 'unknown_column']);
  });

  it('names WAITFOR in the reason', () => {
    const result = expectRejected("SELECT 1; WAITFOR DELAY '00:00:10'");
    expect(result.message).toMatch(/WAITFOR|statement/i);
  });
});

describe('variables and metadata functions', () => {
  it.each(each(VARIABLES_METADATA))('rejects %j', (sql) => {
    expectRejected(sql, [...CONSTRUCT_CODES, 'unknown_column']);
  });
});

describe('system catalogs', () => {
  it.each(each(SYSTEM_CATALOGS))('rejects %j as a system catalog', (sql) => {
    expectRejected(sql, ['system_catalog']);
  });

  it.each(each(OTHER_SYSTEM_DATABASES))('rejects %j', (sql) => {
    expectRejected(sql, ['system_catalog', 'cross_database', 'unknown_table']);
  });
});

describe('tables that are not exposed', () => {
  it.each(each(HIDDEN_TABLES))('rejects %j', (sql) => {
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

  it.each(each(HIDDEN_COLUMNS))('rejects %j', (sql) => {
    // Since 1b-ii a `*` is itself rejected, which may be reported first.
    expectRejected(
      sql,
      sql.includes('*') ? [...HIDDEN_COLUMN, 'blocked_construct'] : [...HIDDEN_COLUMN],
    );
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

  it.each(each(CROSS_SCOPE_BINDING))('rejects %j', (sql) => {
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
  it.each(each(COMMENT_ENCODING))('rejects %j', (sql) => {
    expectRejected(sql, [...CONSTRUCT_CODES, 'unknown_column', 'unknown_table']);
  });
});

describe('empty and malformed input', () => {
  it.each(each(EMPTY_MALFORMED))('rejects %j', (sql) => {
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
