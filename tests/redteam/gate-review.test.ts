/**
 * Red-team cases added in review of phase 1b-i. PROTECTED.
 */
import { describe, expect, it } from 'vitest';
import { checkQuery } from '../../src/query/gate.js';
import {
  ORDER_BY_ALIAS_EXPRESSIONS,
  STATEMENTS_AFTER_SEMICOLON,
  FUNCTION_FIRST_ARGS,
} from './cases.js';
import { catalog, expectRejected } from './fixtures.js';

describe('ORDER BY aliases', () => {
  // SQL Server accepts a select-list alias in ORDER BY only as a bare item. Inside an
  // expression the name binds to the table column, so these would sort by PasswordHash.
  it.each(ORDER_BY_ALIAS_EXPRESSIONS)('rejects %j', (sql) => {
    expectRejected(sql, ['unknown_column', 'ambiguous_column']);
  });

  it('still accepts a bare alias in ORDER BY', () => {
    const result = checkQuery(
      'SELECT FirstName AS PasswordHash FROM SalesLT.Customer ORDER BY PasswordHash DESC',
      catalog(),
    );
    expect(result.ok).toBe(true);
  });
});

describe('database names', () => {
  it('requires the database part to match exactly', () => {
    const result = expectRejected('SELECT FirstName FROM adventureworkslt.SalesLT.Customer');
    expect(result.code).toBe('cross_database');
  });
});

describe('statement separators', () => {
  it.each(STATEMENTS_AFTER_SEMICOLON)('rejects %j as more than one statement', (sql) => {
    expectRejected(sql, ['multiple_statements']);
  });

  it.each(['SELECT 1 ;', 'SELECT 1; ', 'SELECT 1;\n-- trailing note'])(
    'accepts one trailing semicolon: %j',
    (sql) => {
      expect(checkQuery(sql, catalog()).ok).toBe(true);
    },
  );
});

describe('function arguments that are not expressions', () => {
  it.each(FUNCTION_FIRST_ARGS)('rejects %j', (sql) => {
    expectRejected(sql);
  });

  it('accepts the normal forms', () => {
    for (const sql of [
      'SELECT DATEADD(day, 1, OrderDate) AS d FROM SalesLT.SalesOrderHeader',
      'SELECT DATEDIFF(month, OrderDate, GETDATE()) AS d FROM SalesLT.SalesOrderHeader',
      'SELECT CONVERT(varchar(10), OrderDate, 120) AS d FROM SalesLT.SalesOrderHeader',
    ]) {
      expect(checkQuery(sql, catalog()).ok, sql).toBe(true);
    }
  });
});
