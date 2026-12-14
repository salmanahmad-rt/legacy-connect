/** Phase 1a acceptance: startup permission check. PROTECTED. */
import { describe, expect, it } from 'vitest';
import { assertReadOnly, WritePermissionError } from '../../src/permissions.js';

function refusal(permissions: string[]): string {
  try {
    assertReadOnly(permissions, { allowWrite: false });
  } catch (error) {
    expect(error).toBeInstanceOf(WritePermissionError);
    return (error as Error).message;
  }
  throw new Error('expected assertReadOnly to refuse');
}

describe('assertReadOnly', () => {
  it('accepts a login with only read permissions', () => {
    expect(() => {
      assertReadOnly(
        ['CONNECT SQL', 'VIEW ANY DATABASE', 'CONNECT', 'SELECT', 'SHOWPLAN', 'VIEW DEFINITION'],
        {
          allowWrite: false,
        },
      );
    }).not.toThrow();
  });

  it.each([
    'INSERT',
    'UPDATE',
    'DELETE',
    'ALTER',
    'CONTROL',
    'EXECUTE',
    'CREATE TABLE',
    'CONTROL SERVER',
    'TAKE OWNERSHIP',
    'IMPERSONATE',
  ])('refuses %s, names it and names the override flag', (permission) => {
    const message = refusal(['CONNECT', 'SELECT', permission]);
    expect(message).toContain(permission);
    expect(message).toContain('--i-understand-write-risk');
  });

  it('refuses a permission it does not recognise (fails closed)', () => {
    expect(refusal(['CONNECT', 'SELECT', 'SOME FUTURE PERMISSION'])).toContain(
      'SOME FUTURE PERMISSION',
    );
  });

  it('is case-insensitive and ignores duplicates', () => {
    expect(() => {
      assertReadOnly(['select', 'SELECT', 'connect'], { allowWrite: false });
    }).not.toThrow();
    expect(refusal(['select', 'insert'])).toMatch(/insert/i);
  });

  it('allows write permissions only with the explicit override', () => {
    expect(() => {
      assertReadOnly(['SELECT', 'INSERT'], { allowWrite: true });
    }).not.toThrow();
  });
});
