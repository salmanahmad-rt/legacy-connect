/**
 * Phase 1c-ii acceptance: saved queries (PLAN.md §5, §6, §9d, §9e). PROTECTED.
 */
import { describe, expect, it } from 'vitest';
import { ConfigError } from '../../src/config.js';
import { QueryFailedError, type QueryRows } from '../../src/query/executor.js';
import { createServer } from '../../src/server.js';
import { call, config, connect, dbSchema, errorText, recordingExecutor } from './helpers.js';

const BY_NAME = {
  name: 'customers_by_name',
  description: 'Customers with a given first name',
  sql: 'SELECT c.CustomerID, c.FirstName, c.EmailAddress, c.Phone FROM SalesLT.Customer AS c WHERE c.FirstName = @name',
  params: { name: { type: 'string', maxLength: 50, description: 'First name, exact match' } },
};

const ORDERS = {
  name: 'orders_between',
  description: 'Orders placed in a date range',
  sql: 'SELECT h.SalesOrderID, h.OrderDate, h.TotalDue FROM SalesLT.SalesOrderHeader AS h WHERE h.OrderDate BETWEEN @from AND @to AND h.TotalDue > @minTotal AND h.Status = @status',
  params: {
    from: 'date',
    to: { type: 'datetime' },
    minTotal: { type: 'number', min: 0, default: 0 },
    status: { type: 'int', enum: [1, 2, 3, 4, 5, 6], default: 5 },
  },
};

const FLAGS = {
  name: 'by_flag',
  description: 'Customers by a flag',
  sql: 'SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.CustomerID > @min AND @flag = @flag AND c.CompanyName = @company',
  params: {
    min: { type: 'int', min: -5, max: 10 },
    flag: 'boolean',
    company: { type: 'string', enum: ['A Bike Store', 'Progressive Sports'] },
  },
};

function server(savedQueries: unknown[], answer?: QueryRows | (() => Promise<QueryRows>)) {
  const recorded = recordingExecutor(answer);
  return {
    ...recorded,
    create: () =>
      createServer({
        config: config({ savedQueries }),
        schema: dbSchema(),
        executor: recorded.executor,
      }),
  };
}

describe('startup checks', () => {
  it.each([
    [
      'a hidden column',
      'SELECT c.PasswordHash FROM SalesLT.Customer AS c WHERE c.CustomerID = @id',
    ],
    [
      'a masked column in WHERE',
      'SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.Phone = @id',
    ],
    [
      'an undeclared parameter',
      'SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.CustomerID = @other',
    ],
    [
      'two statements',
      'SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.CustomerID = @id; SELECT 1',
    ],
    ['a global', 'SELECT @@VERSION AS v FROM SalesLT.Customer AS c WHERE c.CustomerID = @id'],
    ['a star', 'SELECT * FROM SalesLT.Customer AS c WHERE c.CustomerID = @id'],
    ['a table parameter', 'SELECT c.CustomerID FROM @id AS c'],
  ])('refuses to start with %s and names the query', (_, sql) => {
    const { create } = server([
      { name: 'bad_query', description: 'x', sql, params: { id: 'int' } },
    ]);
    expect(create).toThrow(ConfigError);
    expect(create).toThrow(/bad_query/);
  });

  it('refuses a declared parameter the SQL never uses', () => {
    const { create } = server([
      {
        name: 'unused_param',
        description: 'x',
        sql: 'SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.CustomerID = @id',
        params: { id: 'int', spare: 'string' },
      },
    ]);
    expect(create).toThrow(ConfigError);
    expect(create).toThrow(/spare/);
  });

  it.each([
    ['a duplicate name', [BY_NAME, BY_NAME]],
    ['a bad query name', [{ ...BY_NAME, name: 'Customers By Name' }]],
    ['a bad parameter name', [{ ...BY_NAME, params: { 'na-me': 'string' } }]],
    [
      'parameter names that differ only by case',
      [{ ...BY_NAME, params: { name: 'string', Name: 'string' } }],
    ],
    ['an unknown type', [{ ...BY_NAME, params: { name: 'varchar' } }]],
    ['min above max', [{ ...BY_NAME, params: { name: { type: 'int', min: 5, max: 1 } } }]],
    [
      'a default out of range',
      [{ ...BY_NAME, params: { name: { type: 'int', max: 10, default: 11 } } }],
    ],
    [
      'a default not in the enum',
      [{ ...BY_NAME, params: { name: { type: 'int', enum: [1, 2], default: 3 } } }],
    ],
    [
      'a default of the wrong type',
      [{ ...BY_NAME, params: { name: { type: 'int', default: 'x' } } }],
    ],
    ['min on a string', [{ ...BY_NAME, params: { name: { type: 'string', min: 1 } } }]],
    [
      'maxLength over 4000',
      [{ ...BY_NAME, params: { name: { type: 'string', maxLength: 4001 } } }],
    ],
    ['an empty SQL', [{ ...BY_NAME, sql: '' }]],
  ])('rejects %s in the config', (_, savedQueries) => {
    expect(() => config({ savedQueries })).toThrow(ConfigError);
    expect(() => config({ savedQueries })).toThrow(/savedQueries/);
  });
});

describe('list_saved_queries', () => {
  it('lists each query with its parameter specs and no SQL', async () => {
    const client = await connect(server([BY_NAME, ORDERS]).create());
    const result = await call(client, 'list_saved_queries');
    expect(result.structuredContent).toEqual({
      queries: [
        {
          name: 'customers_by_name',
          description: 'Customers with a given first name',
          params: [
            {
              name: 'name',
              type: 'string',
              required: true,
              maxLength: 50,
              description: 'First name, exact match',
            },
          ],
        },
        {
          name: 'orders_between',
          description: 'Orders placed in a date range',
          params: [
            { name: 'from', type: 'date', required: true },
            { name: 'to', type: 'datetime', required: true },
            { name: 'minTotal', type: 'number', required: false, min: 0, default: 0 },
            { name: 'status', type: 'int', required: false, enum: [1, 2, 3, 4, 5, 6], default: 5 },
          ],
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('SELECT');
    const [text = ''] = result.content.map((c) => c.text ?? '');
    expect(JSON.parse(text)).toEqual(result.structuredContent);
  });

  it('returns an empty list when none are configured', async () => {
    const client = await connect(server([]).create());
    expect((await call(client, 'list_saved_queries')).structuredContent).toEqual({ queries: [] });
  });
});

describe('run_saved_query', () => {
  const ROWS: QueryRows = {
    columns: ['CustomerID', 'FirstName', 'EmailAddress', 'Phone'],
    rows: [[1, 'Orlando', 'orlando0@adventure-works.com', '245-555-0173']],
    truncated: false,
  };

  it('runs the configured SQL with typed parameters and masks the output', async () => {
    const s = server([BY_NAME], ROWS);
    const client = await connect(s.create());
    const result = await call(client, 'run_saved_query', {
      name: 'customers_by_name',
      params: { name: 'Orlando' },
    });
    expect(result.isError ?? false, JSON.stringify(result.content)).toBe(false);
    expect(s.calls).toEqual([
      {
        sql: BY_NAME.sql,
        limits: { timeoutMs: 15_000, maxRows: 200 },
        params: [{ name: 'name', type: 'string', value: 'Orlando', maxLength: 50 }],
      },
    ]);
    expect(result.structuredContent).toEqual({
      columns: ['CustomerID', 'FirstName', 'EmailAddress', 'Phone'],
      rows: [[1, 'Orlando', 'o***@adventure-works.com', '****0173']],
      rowCount: 1,
      truncated: false,
      truncatedReasons: [],
    });
    const [text = ''] = result.content.map((c) => c.text ?? '');
    expect(JSON.parse(text)).toEqual(result.structuredContent);
    expect(text).not.toContain('orlando0');
  });

  it('converts dates, applies defaults and orders parameters by declaration', async () => {
    const s = server([ORDERS], {
      columns: ['SalesOrderID', 'OrderDate', 'TotalDue'],
      rows: [],
      truncated: false,
    });
    const client = await connect(s.create());
    const result = await call(client, 'run_saved_query', {
      name: 'orders_between',
      params: { to: '2008-06-30T23:59:59Z', from: '2008-06-01' },
    });
    expect(result.isError ?? false, JSON.stringify(result.content)).toBe(false);
    expect(s.calls[0]?.params).toEqual([
      { name: 'from', type: 'date', value: new Date('2008-06-01T00:00:00.000Z') },
      { name: 'to', type: 'datetime', value: new Date('2008-06-30T23:59:59.000Z') },
      { name: 'minTotal', type: 'number', value: 0 },
      { name: 'status', type: 'int', value: 5 },
    ]);
  });

  it('accepts booleans, negative ints in range and enum strings', async () => {
    const s = server([FLAGS], { columns: ['CustomerID'], rows: [], truncated: false });
    const client = await connect(s.create());
    const result = await call(client, 'run_saved_query', {
      name: 'by_flag',
      params: { min: -5, flag: false, company: 'A Bike Store' },
    });
    expect(result.isError ?? false, JSON.stringify(result.content)).toBe(false);
    expect(s.calls[0]?.params).toEqual([
      { name: 'min', type: 'int', value: -5 },
      { name: 'flag', type: 'boolean', value: false },
      { name: 'company', type: 'string', value: 'A Bike Store', maxLength: 4000 },
    ]);
  });

  it.each([
    [{ min: -6, flag: true, company: 'A Bike Store' }, /min/],
    [{ min: 1, flag: 'yes', company: 'A Bike Store' }, /flag/],
    [{ min: 1, flag: true, company: 'Other' }, /company/],
  ])('names the parameter that failed: %j', async (values, pattern) => {
    const s = server([FLAGS]);
    const client = await connect(s.create());
    const text = errorText(
      await call(client, 'run_saved_query', { name: 'by_flag', params: values }),
    );
    expect(text).toMatch(pattern);
    expect(s.calls).toEqual([]);
  });

  it('hides database error text because the query reads masked columns', async () => {
    const s = server([BY_NAME], () =>
      Promise.reject(new QueryFailedError("Conversion failed for '245-555-0173'", 245)),
    );
    const client = await connect(s.create());
    const text = errorText(
      await call(client, 'run_saved_query', { name: 'customers_by_name', params: { name: 'x' } }),
    );
    expect(text).toContain('SQL Server error 245');
    expect(text).not.toContain('245-555');
  });

  it('refuses a result that does not match the approved query', async () => {
    const s = server([BY_NAME], { columns: ['CustomerID'], rows: [[1]], truncated: false });
    const client = await connect(s.create());
    const result = await call(client, 'run_saved_query', {
      name: 'customers_by_name',
      params: { name: 'Orlando' },
    });
    expect(result.isError).toBe(true);
  });

  it('describes both tools as read-only with titles', async () => {
    const client = await connect(server([BY_NAME]).create());
    const { tools } = await client.listTools();
    for (const name of ['list_saved_queries', 'run_saved_query']) {
      const tool = tools.find((t) => t.name === name);
      expect(tool?.title).toBeTruthy();
      expect(tool?.annotations?.readOnlyHint).toBe(true);
    }
  });
});
