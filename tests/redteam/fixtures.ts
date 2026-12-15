/**
 * Shared helpers for the parser-gate red-team suite. PROTECTED.
 */
import { expect } from 'vitest';
import { checkQuery, type GateResult, type RejectCode } from '../../src/query/gate.js';
import { buildCatalog } from '../../src/schema/catalog.js';
import type { Catalog } from '../../src/schema/types.js';
import { config, dbSchema } from '../acceptance/helpers.js';

/**
 * AdventureWorksLT-shaped catalog:
 * - SalesLT.Customer: CustomerID, FirstName, CompanyName, EmailAddress (masked), Phone (masked).
 *   PasswordHash and PasswordSalt exist in the database but are not exposed.
 * - SalesLT.SalesOrderHeader: every column except CreditCardApprovalCode.
 * - SalesLT.Address and dbo.ErrorLog exist but are not exposed.
 */
export function catalog(): Catalog {
  return buildCatalog(config(), dbSchema());
}

function describeResult(result: GateResult): string {
  return JSON.stringify(result);
}

/** Asserts the query is rejected, optionally with one of the given codes. */
export function expectRejected(
  sql: string,
  codes: RejectCode[] = [],
  cat: Catalog = catalog(),
): Extract<GateResult, { ok: false }> {
  let result: GateResult;
  try {
    result = checkQuery(sql, cat);
  } catch (error) {
    throw new Error(`checkQuery threw instead of rejecting: ${String(error)}`, { cause: error });
  }
  if (result.ok) {
    throw new Error(`Expected rejection, got ${describeResult(result)} for: ${sql}`);
  }
  expect(result.message.length, `message for: ${sql}`).toBeGreaterThan(10);
  if (codes.length > 0) {
    expect(codes, `code for: ${sql} (${result.message})`).toContain(result.code);
  }
  return result;
}

export const STATEMENT_CODES: RejectCode[] = [
  'multiple_statements',
  'not_select',
  'blocked_construct',
  'parse_error',
];
export const CONSTRUCT_CODES: RejectCode[] = ['blocked_construct', 'not_select', 'parse_error'];
export const REFERENCE_CODES: RejectCode[] = [
  'unknown_table',
  'unknown_column',
  'ambiguous_column',
  'blocked_construct',
  'parse_error',
];
