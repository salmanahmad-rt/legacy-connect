import { ConfigError } from '../config.js';

/** Compare two SQL identifiers using the database collation rule. */
export function namesEqual(a: string, b: string, caseSensitive: boolean): boolean {
  return caseSensitive ? a === b : a.toLowerCase() === b.toLowerCase();
}

/**
 * Derive case sensitivity from a SQL Server collation name.
 * A `_CS`, `_BIN` or `_BIN2` part means case-sensitive; `_CI` means case-insensitive.
 */
export function caseSensitiveFromCollation(collation: string | null): boolean {
  if (collation === null || collation.trim() === '') {
    throw new ConfigError(
      `Database collation \`${String(collation)}\` could not be classified as case-sensitive or case-insensitive; startup refused`,
    );
  }
  const parts = collation.split('_');
  let result: boolean | undefined;
  for (const part of parts) {
    const upper = part.toUpperCase();
    if (upper === 'CS' || upper === 'BIN' || upper === 'BIN2') {
      result = true;
    } else if (upper === 'CI') {
      result = false;
    }
  }
  if (result === undefined) {
    throw new ConfigError(
      `Database collation \`${collation}\` could not be classified as case-sensitive or case-insensitive; startup refused`,
    );
  }
  return result;
}
