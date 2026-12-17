import { createHmac } from 'node:crypto';
import type { CatalogColumn } from '../schema/types.js';

/** Convert a cell value to the string the mask functions work on. null stays null. */
export function maskInputString(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return `0x${value.toString('hex').toUpperCase()}`;
  if (typeof value === 'object') return Object.prototype.toString.call(value);
  return Object.prototype.toString.call(value);
}

export function applyMask(value: unknown, column: CatalogColumn, hashKey: Buffer): string | null {
  const input = maskInputString(value);
  if (input === null) return null;
  const kind = column.mask;
  if (!kind) return input;

  const chars = Array.from(input);

  switch (kind) {
    case 'last4': {
      if (chars.length <= 4) return '****';
      return `****${chars.slice(-4).join('')}`;
    }
    case 'email': {
      const at = input.lastIndexOf('@');
      if (at <= 0) return '[redacted]';
      const local = Array.from(input.slice(0, at));
      const domain = input.slice(at + 1);
      const first = local[0];
      if (first === undefined) return '[redacted]';
      return `${first}***@${domain}`;
    }
    case 'redact':
      return '[redacted]';
    case 'pattern': {
      const keepFirst = column.maskKeepFirst ?? 0;
      const keepLast = column.maskKeepLast ?? 0;
      if (chars.length <= keepFirst + keepLast) return '****';
      const tail = keepLast > 0 ? chars.slice(-keepLast).join('') : '';
      return `${chars.slice(0, keepFirst).join('')}****${tail}`;
    }
    case 'hash': {
      const hex = createHmac('sha256', hashKey).update(input, 'utf8').digest('hex');
      return `h:${hex.slice(0, 16)}`;
    }
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

/** Stable key for comparing mask specs across UNION ALL branches. */
export function maskSpecKey(column: CatalogColumn): string | null {
  if (!column.mask) return null;
  if (column.mask === 'pattern') {
    return `pattern:${String(column.maskKeepFirst ?? 0)}:${String(column.maskKeepLast ?? 0)}`;
  }
  return column.mask;
}
