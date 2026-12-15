import { describe, expect, it } from 'vitest';
import { lexicalPrecheck } from '../../src/query/lex.js';

describe('lexicalPrecheck', () => {
  it('allows a trailing semicolon', () => {
    expect(lexicalPrecheck('SELECT 1;')).toBeNull();
  });

  it('rejects variables and nested comments', () => {
    const variable = lexicalPrecheck('SELECT @x');
    expect(variable?.ok).toBe(false);
    if (variable && !variable.ok) expect(variable.code).toBe('blocked_construct');

    const nested = lexicalPrecheck('SELECT /* /* */ 1');
    expect(nested?.ok).toBe(false);
    if (nested && !nested.ok) expect(nested.code).toBe('blocked_construct');
  });

  it('rejects the GO batch separator', () => {
    const result = lexicalPrecheck('SELECT 1\nGO\nSELECT 2');
    expect(result?.ok).toBe(false);
    if (result && !result.ok) expect(result.code).toBe('multiple_statements');
  });
});
