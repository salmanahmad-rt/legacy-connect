/**
 * Red-team cases for saved queries (PLAN.md §8, §9e). PROTECTED.
 * Saved-query SQL passes the same gate with its declared parameters, which are values only.
 * Parameter values are validated before anything runs and are bound, never interpolated.
 */
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { describe, expect, it } from 'vitest';
import { checkQuery } from '../../src/query/gate.js';
import { createServer } from '../../src/server.js';
import {
  call,
  config,
  connect,
  dbSchema,
  errorText,
  recordingExecutor,
} from '../acceptance/helpers.js';
import {
  INJECTION_STRINGS,
  INVALID_PARAM_VALUES,
  SAVED_QUERY_PARAMS,
  SAVED_QUERY_SQL_REJECTED,
  VARIABLES_METADATA,
} from './cases.js';
import { catalog } from './fixtures.js';

const params = { params: [...SAVED_QUERY_PARAMS] };

describe('saved-query SQL through the gate', () => {
  it.each(SAVED_QUERY_SQL_REJECTED)('rejects %j', (sql) => {
    const result = checkQuery(sql, catalog(), params);
    expect(result.ok, JSON.stringify(result)).toBe(false);
  });

  it.each([
    ['SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.FirstName = @name', ['name']],
    ["SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.FirstName LIKE @name + '%'", ['name']],
    ['SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.CustomerID IN (@id, @id)', ['id']],
    [
      'SELECT h.SalesOrderID FROM SalesLT.SalesOrderHeader AS h WHERE h.OrderDate BETWEEN @from AND @to',
      ['from', 'to'],
    ],
    ['SELECT c.CustomerID, c.Phone FROM SalesLT.Customer AS c WHERE c.CustomerID = @id', ['id']],
    [
      'WITH x AS (SELECT c.CustomerID AS i FROM SalesLT.Customer AS c WHERE c.FirstName = @name) SELECT x.i FROM x',
      ['name'],
    ],
  ] as const)('accepts %j as values', (sql, used) => {
    const result = checkQuery(sql, catalog(), params);
    if (!result.ok) throw new Error(`${result.code}: ${result.message}`);
    expect([...result.params].sort()).toEqual([...used].sort());
  });

  it.each(VARIABLES_METADATA.filter((sql) => sql.includes('@')))(
    'still rejects %j when no parameters are declared',
    (sql) => {
      expect(checkQuery(sql, catalog()).ok).toBe(false);
    },
  );
});

const SAVED_QUERIES = [
  {
    name: 'customers_by_name',
    description: 'Customers with a given first name',
    sql: 'SELECT c.CustomerID, c.FirstName, c.Phone FROM SalesLT.Customer AS c WHERE c.FirstName = @name',
    params: { name: { type: 'string', maxLength: 200 } },
  },
  {
    name: 'orders_between',
    description: 'Orders placed in a date range',
    sql: 'SELECT h.SalesOrderID, h.OrderDate FROM SalesLT.SalesOrderHeader AS h WHERE h.OrderDate BETWEEN @from AND @to AND h.Status = @status AND h.SalesOrderID > @limit',
    params: {
      from: 'date',
      to: 'date',
      limit: { type: 'int', min: 1, max: 100, default: 20 },
      status: { type: 'int', enum: [1, 2, 3, 4, 5, 6], default: 5 },
    },
  },
];

async function setup(): Promise<{
  client: Client;
  calls: ReturnType<typeof recordingExecutor>['calls'];
}> {
  const { executor, calls } = recordingExecutor({
    columns: ['CustomerID', 'FirstName', 'Phone'],
    rows: [],
    truncated: false,
  });
  const client = await connect(
    createServer({ config: config({ savedQueries: SAVED_QUERIES }), schema: dbSchema(), executor }),
  );
  return { client, calls };
}

describe('saved-query parameter values', () => {
  it.each(INVALID_PARAM_VALUES)('refuses %s with %j before running', async (name, values) => {
    const { client, calls } = await setup();
    const text = errorText(await call(client, 'run_saved_query', { name, params: values }));
    expect(text.length).toBeGreaterThan(0);
    expect(calls).toEqual([]);
  });

  it.each(INJECTION_STRINGS)('binds %j verbatim without changing the SQL', async (value) => {
    const { client, calls } = await setup();
    const result = await call(client, 'run_saved_query', {
      name: 'customers_by_name',
      params: { name: value },
    });
    expect(result.isError ?? false, JSON.stringify(result.content)).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.sql).toBe(SAVED_QUERIES[0]?.sql);
    expect(calls[0]?.params).toEqual([{ name: 'name', type: 'string', value, maxLength: 200 }]);
  });

  it('refuses an unknown saved query', async () => {
    const { client, calls } = await setup();
    const text = errorText(
      await call(client, 'run_saved_query', {
        name: 'customers_by_name; DROP TABLE x',
        params: {},
      }),
    );
    expect(text).toMatch(/unknown saved query/i);
    expect(calls).toEqual([]);
  });
});
