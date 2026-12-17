/**
 * Unit coverage for saved-query parameter binding and gate value rules.
 * Uses a local schema that includes TotalDue (the acceptance helpers fixture does not).
 */
import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/config.js';
import { checkQuery } from '../../src/query/gate.js';
import {
  approveSavedQueries,
  toQueryParams,
  validateSavedQueryParams,
} from '../../src/saved-queries.js';
import { buildCatalog } from '../../src/schema/catalog.js';
import type { DbSchema } from '../../src/schema/types.js';
import { createServer } from '../../src/server.js';
import { call, connect, recordingExecutor, rawConfig } from '../acceptance/helpers.js';

const schemaWithTotalDue = (): DbSchema => {
  const base = {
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
          { name: 'PasswordSalt', dataType: 'varchar(10)', nullable: false },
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
          { name: 'OrderDate', dataType: 'datetime', nullable: false },
          { name: 'TotalDue', dataType: 'money', nullable: false },
          { name: 'Status', dataType: 'tinyint', nullable: false },
          { name: 'ShipToAddressID', dataType: 'int', nullable: true },
          { name: 'CreditCardApprovalCode', dataType: 'varchar(15)', nullable: true },
        ],
        foreignKeys: [],
      },
    ],
  };
  return base;
};

const ORDERS = {
  name: 'orders_between',
  description: 'Orders placed in a date range',
  sql: 'SELECT h.SalesOrderID, h.OrderDate, h.TotalDue FROM SalesLT.SalesOrderHeader AS h WHERE h.OrderDate BETWEEN @from AND @to AND h.TotalDue > @minTotal AND h.Status = @status',
  params: {
    from: 'date' as const,
    to: { type: 'datetime' as const },
    minTotal: { type: 'number' as const, min: 0, default: 0 },
    status: { type: 'int' as const, enum: [1, 2, 3, 4, 5, 6], default: 5 },
  },
};

describe('saved query params (unit)', () => {
  it('approves orders_between when TotalDue is in the schema', () => {
    const cfg = parseConfig({ ...structuredClone(rawConfig), savedQueries: [ORDERS] });
    const catalog = buildCatalog(cfg, schemaWithTotalDue());
    const approved = approveSavedQueries(cfg, catalog);
    expect(approved.get('orders_between')?.gate.params.sort()).toEqual(
      ['from', 'minTotal', 'status', 'to'].sort(),
    );
  });

  it('applies defaults and orders bind params by declaration', () => {
    const cfg = parseConfig({ ...structuredClone(rawConfig), savedQueries: [ORDERS] });
    const query = cfg.savedQueries[0];
    expect(query).toBeDefined();
    if (!query) return;
    const validated = validateSavedQueryParams(query, {
      to: '2008-06-30T23:59:59Z',
      from: '2008-06-01',
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    expect(toQueryParams(query, Object.keys(query.params), validated.values)).toEqual([
      { name: 'from', type: 'date', value: new Date('2008-06-01T00:00:00.000Z') },
      { name: 'to', type: 'datetime', value: new Date('2008-06-30T23:59:59.000Z') },
      { name: 'minTotal', type: 'number', value: 0 },
      { name: 'status', type: 'int', value: 5 },
    ]);
  });

  it('runs orders_between through the server when the schema has TotalDue', async () => {
    const { executor, calls } = recordingExecutor({
      columns: ['SalesOrderID', 'OrderDate', 'TotalDue'],
      rows: [],
      truncated: false,
    });
    const client = await connect(
      createServer({
        config: parseConfig({ ...structuredClone(rawConfig), savedQueries: [ORDERS] }),
        schema: schemaWithTotalDue(),
        executor,
      }),
    );
    const result = await call(client, 'run_saved_query', {
      name: 'orders_between',
      params: { to: '2008-06-30T23:59:59Z', from: '2008-06-01' },
    });
    expect(result.isError ?? false, JSON.stringify(result.content)).toBe(false);
    expect(calls[0]?.params).toEqual([
      { name: 'from', type: 'date', value: new Date('2008-06-01T00:00:00.000Z') },
      { name: 'to', type: 'datetime', value: new Date('2008-06-30T23:59:59.000Z') },
      { name: 'minTotal', type: 'number', value: 0 },
      { name: 'status', type: 'int', value: 5 },
    ]);
  });

  it('rejects a parameter used as a table name', () => {
    const cfg = parseConfig({ ...structuredClone(rawConfig), savedQueries: [] });
    const catalog = buildCatalog(cfg, schemaWithTotalDue());
    const result = checkQuery('SELECT c.CustomerID FROM @id AS c', catalog, { params: ['id'] });
    expect(result.ok).toBe(false);
  });
});
