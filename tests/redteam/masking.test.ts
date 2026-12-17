/**
 * Red-team cases for masked columns (PLAN.md §4.4, §8, §9d). PROTECTED.
 * A masked column may only be selected directly, and only where the value reaches the result,
 * so it can be masked on output. Every other use could leak the value or its distribution.
 */
import { describe, expect, it } from 'vitest';
import { MASKED_MISUSE } from './cases.js';
import { expectRejected } from './fixtures.js';

describe('masked columns used outside a plain projection', () => {
  it.each(MASKED_MISUSE)('rejects %j', (sql) => {
    const result = expectRejected(sql, ['masked_column']);
    expect(result.message).toMatch(/EmailAddress|Phone/i);
    expect(result.message).toMatch(/masked/i);
  });

  it('says how to use the column instead', () => {
    const result = expectRejected(
      "SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.Phone LIKE '245%'",
      ['masked_column'],
    );
    expect(result.message).toContain('SalesLT.Customer.Phone');
    expect(result.message).toMatch(/select it directly/i);
  });
});
