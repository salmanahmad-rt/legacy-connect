import { createHmac, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { applyMask, maskInputString } from '../../src/query/masks.js';
import type { CatalogColumn } from '../../src/schema/types.js';

const key = randomBytes(32);

function col(
  mask: NonNullable<CatalogColumn['mask']>,
  extra: Pick<CatalogColumn, 'maskKeepFirst' | 'maskKeepLast'> = {},
): CatalogColumn {
  const out: CatalogColumn = {
    name: 'Phone',
    dataType: 'nvarchar(25)',
    nullable: true,
    primaryKey: false,
    mask,
  };
  if (extra.maskKeepFirst !== undefined) out.maskKeepFirst = extra.maskKeepFirst;
  if (extra.maskKeepLast !== undefined) out.maskKeepLast = extra.maskKeepLast;
  return out;
}

describe('maskInputString', () => {
  it('keeps null and strings, formats dates and buffers', () => {
    expect(maskInputString(null)).toBeNull();
    expect(maskInputString('abc')).toBe('abc');
    expect(maskInputString(new Date('2008-06-01T00:00:00.000Z'))).toBe('2008-06-01T00:00:00.000Z');
    expect(maskInputString(Buffer.from([0x0a, 0xff]))).toBe('0x0AFF');
    expect(maskInputString(1234567)).toBe('1234567');
  });
});

describe('applyMask', () => {
  it('leaves null as null for every mask', () => {
    for (const mask of ['last4', 'email', 'hash', 'redact', 'pattern'] as const) {
      expect(applyMask(null, col(mask, { maskKeepFirst: 1, maskKeepLast: 1 }), key)).toBeNull();
    }
  });

  it('applies last4, email, redact and pattern on code points', () => {
    expect(applyMask('245-555-0173', col('last4'), key)).toBe('****0173');
    expect(applyMask('0173', col('last4'), key)).toBe('****');
    expect(applyMask('orlando0@adventure-works.com', col('email'), key)).toBe(
      'o***@adventure-works.com',
    );
    expect(applyMask('not-an-email', col('email'), key)).toBe('[redacted]');
    expect(applyMask('secret', col('redact'), key)).toBe('[redacted]');
    expect(
      applyMask('245-555-0173', col('pattern', { maskKeepFirst: 3, maskKeepLast: 2 }), key),
    ).toBe('245****73');
    expect(
      applyMask('Hé😀llo-wörld', col('pattern', { maskKeepFirst: 3, maskKeepLast: 2 }), key),
    ).toBe('Hé😀****ld');
  });

  it('keeps nothing from the end when keepLast is 0', () => {
    expect(applyMask('abcdef', col('pattern', { maskKeepFirst: 2, maskKeepLast: 0 }), key)).toBe(
      'ab****',
    );
    expect(applyMask('abcdef', col('pattern', { maskKeepFirst: 0, maskKeepLast: 0 }), key)).toBe(
      '****',
    );
  });

  it('hashes with the instance key', () => {
    const out = applyMask('orlando0@adventure-works.com', col('hash'), key);
    expect(out).toMatch(/^h:[0-9a-f]{16}$/);
    const expected = createHmac('sha256', key)
      .update('orlando0@adventure-works.com', 'utf8')
      .digest('hex')
      .slice(0, 16);
    expect(out).toBe(`h:${expected}`);
    expect(applyMask('orlando0@adventure-works.com', col('hash'), key)).toBe(out);
  });
});
