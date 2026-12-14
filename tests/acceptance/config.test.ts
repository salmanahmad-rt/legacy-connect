/** Phase 1a acceptance: config validation. PROTECTED. */
import { describe, expect, it } from 'vitest';
import { ConfigError, parseConfig, resolveConnectionString } from '../../src/config.js';
import { at, rawConfig } from './helpers.js';

function withChange(change: (c: Record<string, unknown>) => void): Record<string, unknown> {
  const c = structuredClone(rawConfig) as unknown as Record<string, unknown>;
  change(c);
  return c;
}

function rejection(input: unknown): string {
  try {
    parseConfig(input);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as Error).message;
  }
  throw new Error('expected parseConfig to reject the config');
}

const expose = (c: Record<string, unknown>) => c.expose as Record<string, unknown>[];

describe('parseConfig', () => {
  it('accepts the example config and fills in default limits', () => {
    const config = parseConfig(structuredClone(rawConfig));
    expect(config.limits).toEqual({ timeoutSeconds: 15, maxRows: 200, maxResponseKb: 256 });
    expect(config.database.engine).toBe('sqlserver');
  });

  it('rejects an unknown engine and names the key', () => {
    const message = rejection(
      withChange((c) => ((c.database as Record<string, unknown>).engine = 'oracle')),
    );
    expect(message).toContain('database.engine');
  });

  it('rejects unknown keys and names them', () => {
    expect(rejection(withChange((c) => (c.surprise = true)))).toContain('surprise');
  });

  it('requires schema-qualified table names', () => {
    const message = rejection(withChange((c) => (at(expose(c), 0).table = 'Customer')));
    expect(message).toContain('expose[0].table');
  });

  it('rejects the same table exposed twice, ignoring case', () => {
    const message = rejection(
      withChange((c) => expose(c).push({ table: 'saleslt.customer', columns: ['CustomerID'] })),
    );
    expect(message.toLowerCase()).toContain('saleslt.customer');
  });

  it('rejects a mask on a column that is not exposed', () => {
    const message = rejection(
      withChange((c) => (at(expose(c), 0).mask = { PasswordHash: 'hash' })),
    );
    expect(message).toContain('mask');
    expect(message).toContain('PasswordHash');
  });

  it('rejects an unknown mask type', () => {
    const message = rejection(withChange((c) => (at(expose(c), 0).mask = { Phone: 'scramble' })));
    expect(message).toContain('Phone');
  });

  it('rejects hide together with an explicit column list', () => {
    const message = rejection(withChange((c) => (at(expose(c), 0).hide = ['FirstName'])));
    expect(message).toContain('hide');
  });

  it('rejects a glossary entry for a table that is not exposed', () => {
    const message = rejection(
      withChange((c) => ((c.glossary as Record<string, string>)['SalesLT.Address'] = 'Addresses')),
    );
    expect(message).toContain('SalesLT.Address');
  });

  it('rejects a glossary entry for a column left out of an explicit list', () => {
    const message = rejection(
      withChange(
        (c) => ((c.glossary as Record<string, string>)['SalesLT.Customer.PasswordHash'] = 'Hash'),
      ),
    );
    expect(message).toContain('SalesLT.Customer.PasswordHash');
  });

  it('rejects limits outside their bounds', () => {
    const message = rejection(withChange((c) => (c.limits = { maxRows: 1_000_000 })));
    expect(message).toContain('limits.maxRows');
  });
});

describe('resolveConnectionString', () => {
  const config = parseConfig(structuredClone(rawConfig));

  it('reads the connection string from the named variable', () => {
    expect(resolveConnectionString(config, { LC_DB_URL: 'Server=x' })).toBe('Server=x');
  });

  it('names the missing variable without printing any value', () => {
    let message = '';
    try {
      resolveConnectionString(config, { OTHER: 'secret-value' });
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      message = (error as Error).message;
    }
    expect(message).toContain('LC_DB_URL');
    expect(message).not.toContain('secret-value');
  });
});
