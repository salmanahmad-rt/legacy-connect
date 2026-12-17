/**
 * Red-team cases for phase 1b-ii gate rules (PLAN.md §9c). PROTECTED.
 */
import { describe, expect, it } from 'vitest';
import { PACKED_RESULTS, STAR_PROJECTIONS } from './cases.js';
import { expectRejected } from './fixtures.js';

describe('star projections', () => {
  it.each(STAR_PROJECTIONS)('rejects %j', (sql) => {
    const result = expectRejected(sql, ['blocked_construct']);
    expect(result.message).toContain('describe_table');
    expect(result.message).not.toMatch(/PasswordHash|PasswordSalt|CreditCardApprovalCode/);
  });
});

describe('results packed into one value', () => {
  it.each(PACKED_RESULTS)('rejects %j', (sql) => {
    const result = expectRejected(sql, ['blocked_construct', 'parse_error']);
    if (result.code === 'blocked_construct') expect(result.message).toMatch(/JSON|XML/);
  });
});
