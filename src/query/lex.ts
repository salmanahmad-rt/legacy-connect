import type { GateResult, RejectCode } from './gate.js';

function reject(code: RejectCode, message: string): GateResult {
  return { ok: false, code, message };
}

function at(sql: string, i: number): string {
  return sql.charAt(i);
}

function isWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

/** Skip whitespace and line/block comments. Returns a GateResult on a comment error. */
function skipTrailingNoise(sql: string, start: number): { index: number } | GateResult {
  let i = start;
  while (i < sql.length) {
    const ch = at(sql, i);
    if (isWhitespace(ch)) {
      i += 1;
      continue;
    }
    if (ch === '-' && at(sql, i + 1) === '-') {
      i += 2;
      while (i < sql.length && at(sql, i) !== '\n' && at(sql, i) !== '\r') i += 1;
      continue;
    }
    if (ch === '/' && at(sql, i + 1) === '*') {
      if (at(sql, i + 2) === '!' || at(sql, i + 2) === '+') {
        return reject(
          'blocked_construct',
          'Conditional or hint comments (`/*!` / `/*+`) are not allowed',
        );
      }
      i += 2;
      let closed = false;
      while (i < sql.length) {
        if (at(sql, i) === '/' && at(sql, i + 1) === '*') {
          return reject('blocked_construct', 'Nested block comments are not allowed');
        }
        if (at(sql, i) === '*' && at(sql, i + 1) === '/') {
          i += 2;
          closed = true;
          break;
        }
        const c = at(sql, i);
        const cp = c.charCodeAt(0);
        if (cp > 127) {
          return reject(
            'blocked_construct',
            'Non-ASCII characters are not allowed outside string literals',
          );
        }
        if (cp < 32 && c !== '\t' && c !== '\n' && c !== '\r') {
          return reject('blocked_construct', 'Control characters are not allowed in the query');
        }
        i += 1;
      }
      if (!closed) {
        return reject('blocked_construct', 'Unterminated block comment');
      }
      continue;
    }
    break;
  }
  return { index: i };
}

function rejectIdentCharset(cp: number, ch: string): GateResult | null {
  if (cp > 127) {
    return reject(
      'blocked_construct',
      'Non-ASCII characters are not allowed outside string literals',
    );
  }
  if (cp < 32 && ch !== '\t' && ch !== '\n' && ch !== '\r') {
    return reject('blocked_construct', 'Control characters are not allowed in the query');
  }
  return null;
}

function rejectAtInIdent(): GateResult {
  return reject(
    'blocked_construct',
    'Parameters (`@name`) are not allowed inside bracketed or quoted identifiers',
  );
}

function rejectAt(): GateResult {
  return reject('blocked_construct', 'Variables and globals (`@` / `@@`) are not allowed');
}

export interface LexOptions {
  /** Declared parameter names. When set, matching `@name` tokens are allowed. */
  params?: ReadonlySet<string>;
}

/**
 * Layer A: scan raw SQL before parsing. Rejects encoding tricks, batch separators,
 * variables, nested/unterminated comments, and multiple statements.
 * Declared `@name` parameters are allowed only when listed in `options.params`.
 */
export function lexicalPrecheck(sql: string, options?: LexOptions): GateResult | null {
  const declared = options?.params;
  let i = 0;
  /** Last non-whitespace, non-comment character before the current position. */
  let prevSignificant = '';

  const isIdentStart = (ch: string) =>
    (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_' || ch === '#';
  const isIdentCont = (ch: string) => isIdentStart(ch) || (ch >= '0' && ch <= '9') || ch === '$';
  const isParamNameCont = (ch: string) =>
    (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch === '_';

  while (i < sql.length) {
    const ch = at(sql, i);
    const code = ch.charCodeAt(0);

    if (ch === '-' && at(sql, i + 1) === '-') {
      i += 2;
      while (i < sql.length) {
        const c = at(sql, i);
        const cp = c.charCodeAt(0);
        if (c === '\n' || c === '\r') break;
        if (cp > 127) {
          return reject(
            'blocked_construct',
            'Non-ASCII characters are not allowed outside string literals',
          );
        }
        if (cp < 32 && c !== '\t') {
          return reject('blocked_construct', 'Control characters are not allowed in the query');
        }
        i += 1;
      }
      continue;
    }

    if (ch === '/' && at(sql, i + 1) === '*') {
      if (at(sql, i + 2) === '!' || at(sql, i + 2) === '+') {
        return reject(
          'blocked_construct',
          'Conditional or hint comments (`/*!` / `/*+`) are not allowed',
        );
      }
      i += 2;
      let closed = false;
      while (i < sql.length) {
        if (at(sql, i) === '/' && at(sql, i + 1) === '*') {
          return reject('blocked_construct', 'Nested block comments are not allowed');
        }
        if (at(sql, i) === '*' && at(sql, i + 1) === '/') {
          i += 2;
          closed = true;
          break;
        }
        const c = at(sql, i);
        const cp = c.charCodeAt(0);
        if (cp > 127) {
          return reject(
            'blocked_construct',
            'Non-ASCII characters are not allowed outside string literals',
          );
        }
        if (cp < 32 && c !== '\t' && c !== '\n' && c !== '\r') {
          return reject('blocked_construct', 'Control characters are not allowed in the query');
        }
        i += 1;
      }
      if (!closed) {
        return reject('blocked_construct', 'Unterminated block comment');
      }
      continue;
    }

    if (
      ch === "'" ||
      (ch === 'N' && at(sql, i + 1) === "'") ||
      (ch === 'n' && at(sql, i + 1) === "'")
    ) {
      if (ch === 'N' || ch === 'n') i += 1;
      i += 1;
      let closed = false;
      while (i < sql.length) {
        if (at(sql, i) === "'" && at(sql, i + 1) === "'") {
          i += 2;
          continue;
        }
        if (at(sql, i) === "'") {
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        return reject('blocked_construct', 'Unterminated string literal');
      }
      prevSignificant = "'";
      continue;
    }

    if (ch === '[') {
      i += 1;
      let closed = false;
      while (i < sql.length) {
        if (at(sql, i) === ']' && at(sql, i + 1) === ']') {
          i += 2;
          continue;
        }
        if (at(sql, i) === ']') {
          i += 1;
          closed = true;
          break;
        }
        if (at(sql, i) === '@') return rejectAtInIdent();
        const c = at(sql, i);
        const charset = rejectIdentCharset(c.charCodeAt(0), c);
        if (charset) return charset;
        i += 1;
      }
      if (!closed) {
        return reject('blocked_construct', 'Unterminated bracket identifier');
      }
      prevSignificant = ']';
      continue;
    }

    if (ch === '"') {
      i += 1;
      let closed = false;
      while (i < sql.length) {
        if (at(sql, i) === '"' && at(sql, i + 1) === '"') {
          i += 2;
          continue;
        }
        if (at(sql, i) === '"') {
          i += 1;
          closed = true;
          break;
        }
        if (at(sql, i) === '@') return rejectAtInIdent();
        const c = at(sql, i);
        const charset = rejectIdentCharset(c.charCodeAt(0), c);
        if (charset) return charset;
        i += 1;
      }
      if (!closed) {
        return reject('blocked_construct', 'Unterminated quoted identifier');
      }
      prevSignificant = '"';
      continue;
    }

    if (ch === '@') {
      if (
        prevSignificant === '.' ||
        prevSignificant === '[' ||
        prevSignificant === '"' ||
        prevSignificant === '@'
      ) {
        return rejectAt();
      }
      if (at(sql, i + 1) === '@') {
        return rejectAt();
      }
      if (!declared || declared.size === 0) {
        return rejectAt();
      }
      const nameStart = i + 1;
      let j = nameStart;
      const first = j < sql.length ? at(sql, j) : '';
      if (!((first >= 'A' && first <= 'Z') || (first >= 'a' && first <= 'z') || first === '_')) {
        return rejectAt();
      }
      j += 1;
      while (j < sql.length && isParamNameCont(at(sql, j))) j += 1;
      const name = sql.slice(nameStart, j);
      if (!declared.has(name)) {
        return rejectAt();
      }
      i = j;
      prevSignificant = '@';
      continue;
    }

    if (ch === ';') {
      const after = skipTrailingNoise(sql, i + 1);
      if (!('index' in after)) return after;
      if (after.index < sql.length) {
        return reject('multiple_statements', 'Only one statement is allowed');
      }
      i = sql.length;
      continue;
    }

    if (code > 127) {
      return reject(
        'blocked_construct',
        'Non-ASCII characters are not allowed outside string literals',
      );
    }
    if (code < 32 && ch !== '\t' && ch !== '\n' && ch !== '\r') {
      return reject('blocked_construct', 'Control characters are not allowed in the query');
    }

    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < sql.length && isIdentCont(at(sql, i))) i += 1;
      const word = sql.slice(start, i);
      if (word.toUpperCase() === 'GO') {
        const before = start === 0 ? '' : at(sql, start - 1);
        const after = i >= sql.length ? '' : at(sql, i);
        const boundaryBefore =
          start === 0 || before === '\n' || before === '\r' || /\s/.test(before);
        const boundaryAfter =
          i >= sql.length || after === '\n' || after === '\r' || /\s/.test(after);
        if (boundaryBefore && boundaryAfter) {
          return reject(
            'multiple_statements',
            'Only one statement is allowed; the GO batch separator is not permitted',
          );
        }
      }
      prevSignificant = word.slice(-1) || ch;
      continue;
    }

    if (!isWhitespace(ch)) {
      prevSignificant = ch;
    }
    i += 1;
  }

  return null;
}
