import type { GateResult, RejectCode } from './gate.js';

function reject(code: RejectCode, message: string): GateResult {
  return { ok: false, code, message };
}

function at(sql: string, i: number): string {
  return sql.charAt(i);
}

/**
 * Layer A: scan raw SQL before parsing. Rejects encoding tricks, batch separators,
 * variables, nested/unterminated comments, and multiple statements.
 */
export function lexicalPrecheck(sql: string): GateResult | null {
  let i = 0;
  let semicolons = 0;

  const isIdentStart = (ch: string) =>
    (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_' || ch === '#';
  const isIdentCont = (ch: string) => isIdentStart(ch) || (ch >= '0' && ch <= '9') || ch === '$';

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
      let depth = 1;
      while (i < sql.length && depth > 0) {
        if (at(sql, i) === '/' && at(sql, i + 1) === '*') {
          return reject('blocked_construct', 'Nested block comments are not allowed');
        }
        if (at(sql, i) === '*' && at(sql, i + 1) === '/') {
          depth -= 1;
          i += 2;
          continue;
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
      if (depth !== 0) {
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
      while (i < sql.length) {
        if (at(sql, i) === "'" && at(sql, i + 1) === "'") {
          i += 2;
          continue;
        }
        if (at(sql, i) === "'") {
          i += 1;
          break;
        }
        i += 1;
      }
      if (i > sql.length || at(sql, i - 1) !== "'") {
        return reject('blocked_construct', 'Unterminated string literal');
      }
      continue;
    }

    if (ch === '[') {
      i += 1;
      while (i < sql.length) {
        if (at(sql, i) === ']' && at(sql, i + 1) === ']') {
          i += 2;
          continue;
        }
        if (at(sql, i) === ']') {
          i += 1;
          break;
        }
        const c = at(sql, i);
        const cp = c.charCodeAt(0);
        if (cp < 32 && c !== '\t' && c !== '\n' && c !== '\r') {
          return reject('blocked_construct', 'Control characters are not allowed in the query');
        }
        i += 1;
      }
      if (at(sql, i - 1) !== ']') {
        return reject('blocked_construct', 'Unterminated bracket identifier');
      }
      continue;
    }

    if (ch === '"') {
      i += 1;
      while (i < sql.length) {
        if (at(sql, i) === '"' && at(sql, i + 1) === '"') {
          i += 2;
          continue;
        }
        if (at(sql, i) === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      if (at(sql, i - 1) !== '"') {
        return reject('blocked_construct', 'Unterminated quoted identifier');
      }
      continue;
    }

    if (ch === '@') {
      return reject('blocked_construct', 'Variables and globals (`@` / `@@`) are not allowed');
    }

    if (ch === ';') {
      semicolons += 1;
      i += 1;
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
      continue;
    }

    i += 1;
  }

  // More than one semicolon means multiple statements. A single trailing `;` is
  // allowed; a second statement after one `;` is left for the parser so the
  // reject code can stay specific (parse_error vs multiple_statements).
  if (semicolons > 1) {
    return reject('multiple_statements', 'Only one statement is allowed');
  }

  return null;
}
