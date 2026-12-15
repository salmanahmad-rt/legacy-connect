import { describe, expect, it } from 'vitest';
import { lexicalPrecheck } from '../../src/query/lex.js';

describe('lexicalPrecheck', () => {
  it('allows a trailing semicolon', () => {
    expect(lexicalPrecheck('SELECT 1;')).toBeNull();
    expect(lexicalPrecheck('SELECT 1;\n-- trailing note')).toBeNull();
  });

  it('rejects a second statement after a semicolon', () => {
    const result = lexicalPrecheck('SELECT 1; SELECT 2');
    expect(result?.ok).toBe(false);
    if (result && !result.ok) expect(result.code).toBe('multiple_statements');
  });

  it('rejects variables and nested comments', () => {
    const variable = lexicalPrecheck('SELECT @x');
    expect(variable?.ok).toBe(false);
    if (variable && !variable.ok) expect(variable.code).toBe('blocked_construct');

    const nested = lexicalPrecheck('SELECT /* /* */ 1');
    expect(nested?.ok).toBe(false);
    if (nested && !nested.ok) expect(nested.code).toBe('blocked_construct');
  });

  it('rejects unterminated strings that end with an escape quote', () => {
    const result = lexicalPrecheck("SELECT 'a''");
    expect(result?.ok).toBe(false);
    if (result && !result.ok) expect(result.code).toBe('blocked_construct');
  });

  it('rejects non-ASCII inside bracket identifiers', () => {
    const result = lexicalPrecheck('SELECT [café] FROM t');
    expect(result?.ok).toBe(false);
    if (result && !result.ok) expect(result.code).toBe('blocked_construct');
  });

  it('rejects the GO batch separator', () => {
    const result = lexicalPrecheck('SELECT 1\nGO\nSELECT 2');
    expect(result?.ok).toBe(false);
    if (result && !result.ok) expect(result.code).toBe('multiple_statements');
  });
});
