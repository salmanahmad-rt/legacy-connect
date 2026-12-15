import { describe, expect, it } from 'vitest';
import { ConfigError } from '../../src/config.js';
import { caseSensitiveFromCollation, namesEqual } from '../../src/schema/names.js';

describe('namesEqual', () => {
  it('compares exactly when case-sensitive', () => {
    expect(namesEqual('Customer', 'Customer', true)).toBe(true);
    expect(namesEqual('Customer', 'customer', true)).toBe(false);
  });

  it('ignores case when case-insensitive', () => {
    expect(namesEqual('Customer', 'customer', false)).toBe(true);
  });
});

describe('caseSensitiveFromCollation', () => {
  it('reads CI and CS/BIN markers', () => {
    expect(caseSensitiveFromCollation('SQL_Latin1_General_CP1_CI_AS')).toBe(false);
    expect(caseSensitiveFromCollation('Latin1_General_100_CS_AS')).toBe(true);
    expect(caseSensitiveFromCollation('Latin1_General_100_BIN2')).toBe(true);
  });

  it('refuses unknown collations', () => {
    expect(() => caseSensitiveFromCollation(null)).toThrow(ConfigError);
    expect(() => caseSensitiveFromCollation('Latin1_General')).toThrow(/collation/i);
  });

  it('refuses collations that mark both CS and CI', () => {
    expect(() => caseSensitiveFromCollation('Latin1_General_CI_CS')).toThrow(/collation/i);
  });
});
