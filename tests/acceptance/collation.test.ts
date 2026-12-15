/**
 * Phase 1b-i acceptance: the catalog follows the database collation (PLAN.md §9b).
 * PROTECTED: the implementer must not edit files under tests/acceptance.
 */
import { describe, expect, it } from 'vitest';
import { ConfigError } from '../../src/config.js';
import { buildCatalog } from '../../src/schema/catalog.js';
import type { DbSchema } from '../../src/schema/types.js';
import { config, dbSchema } from './helpers.js';

function withDuplicateColumns(collation: string): DbSchema {
  const schema = dbSchema({ collation });
  const customer = schema.tables.find((t) => t.name === 'Customer');
  if (!customer) throw new Error('fixture is missing SalesLT.Customer');
  customer.columns.push({ name: 'PHONE', dataType: 'nvarchar(25)', nullable: true });
  return schema;
}

describe('collation', () => {
  it.each([
    ['SQL_Latin1_General_CP1_CI_AS', false],
    ['Latin1_General_100_CI_AS_SC_UTF8', false],
    ['Latin1_General_CI_AI', false],
    ['SQL_Latin1_General_CP1_CS_AS', true],
    ['Latin1_General_100_CS_AS', true],
    ['Latin1_General_BIN', true],
    ['Latin1_General_100_BIN2', true],
  ])('reads %s as caseSensitive = %s', (collation, expected) => {
    const catalog = buildCatalog(config(), dbSchema({ collation }));
    expect(catalog.caseSensitive).toBe(expected);
  });

  it.each([[null], [''], ['Latin1_General'], ['Something_Else']])(
    'refuses to start when the collation is %j',
    (collation) => {
      expect(() => buildCatalog(config(), dbSchema({ collation }))).toThrow(ConfigError);
      expect(() => buildCatalog(config(), dbSchema({ collation }))).toThrow(/collation/i);
    },
  );

  it('records the database name and default schema on the catalog', () => {
    const catalog = buildCatalog(config(), dbSchema({ defaultSchema: 'SalesLT' }));
    expect(catalog.database).toBe('AdventureWorksLT');
    expect(catalog.defaultSchema).toBe('SalesLT');
  });
});

describe('case-insensitive databases', () => {
  it('match config names in any case and report the canonical spelling', () => {
    const catalog = buildCatalog(
      config({
        expose: [{ table: 'saleslt.CUSTOMER', columns: ['customerid', 'FIRSTNAME'] }],
        glossary: {},
      }),
      dbSchema(),
    );
    expect(catalog.tables.map((t) => t.name)).toEqual(['SalesLT.Customer']);
    expect(catalog.tables[0]?.columns.map((c) => c.name)).toEqual(['CustomerID', 'FirstName']);
  });

  it('refuse to start when two exposed columns differ only by case', () => {
    const schema = withDuplicateColumns('SQL_Latin1_General_CP1_CI_AS');
    const cfg = config({ expose: [{ table: 'SalesLT.Customer', columns: '*' }], glossary: {} });
    expect(() => buildCatalog(cfg, schema)).toThrow(ConfigError);
    expect(() => buildCatalog(cfg, schema)).toThrow(/case/i);
  });

  it('refuse to start when two exposed tables differ only by case', () => {
    const schema = dbSchema();
    schema.tables.push({
      schema: 'SalesLT',
      name: 'CUSTOMER',
      approxRowCount: 1,
      primaryKey: [],
      columns: [{ name: 'CustomerID', dataType: 'int', nullable: false }],
      foreignKeys: [],
    });
    const cfg = config({
      expose: [{ table: 'SalesLT.Customer', columns: ['CustomerID'] }],
      glossary: {},
    });
    expect(() => buildCatalog(cfg, schema)).toThrow(ConfigError);
  });
});

describe('case-sensitive databases', () => {
  const cs = 'Latin1_General_100_CS_AS';

  it('match config names exactly', () => {
    const exact = buildCatalog(config(), dbSchema({ collation: cs }));
    expect(exact.tables.map((t) => t.name)).toContain('SalesLT.Customer');

    const wrongTable = config({
      expose: [{ table: 'saleslt.customer', columns: ['CustomerID'] }],
      glossary: {},
    });
    expect(() => buildCatalog(wrongTable, dbSchema({ collation: cs }))).toThrow(ConfigError);

    const wrongColumn = config({
      expose: [{ table: 'SalesLT.Customer', columns: ['customerid'] }],
      glossary: {},
    });
    expect(() => buildCatalog(wrongColumn, dbSchema({ collation: cs }))).toThrow(ConfigError);

    const wrongHide = config({
      expose: [
        { table: 'SalesLT.SalesOrderHeader', columns: '*', hide: ['creditcardapprovalcode'] },
      ],
      glossary: {},
    });
    expect(() => buildCatalog(wrongHide, dbSchema({ collation: cs }))).toThrow(ConfigError);
  });

  it('allow columns that differ only by case', () => {
    const schema = withDuplicateColumns(cs);
    const cfg = config({ expose: [{ table: 'SalesLT.Customer', columns: '*' }], glossary: {} });
    const names = buildCatalog(cfg, schema).tables[0]?.columns.map((c) => c.name) ?? [];
    expect(names).toContain('Phone');
    expect(names).toContain('PHONE');
    expect(names).toContain('PasswordHash');
  });
});
