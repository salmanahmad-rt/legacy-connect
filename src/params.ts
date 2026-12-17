import { z } from 'zod';

const INT_MIN = -(2 ** 31);
const INT_MAX = 2 ** 31 - 1;

/** Spec fields used to build a parameter value schema. */
export interface ParamZodSpec {
  type: 'string' | 'int' | 'number' | 'date' | 'datetime' | 'boolean';
  min?: number | undefined;
  max?: number | undefined;
  enum?: readonly (string | number)[] | undefined;
  maxLength?: number | undefined;
}

function isRealCalendarDate(ymd: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function isIsoDateTime(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value)) return false;
  if (!(value.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(value))) return false;
  return Number.isFinite(Date.parse(value));
}

/** Shared builder for `int` and `number`; `integer` adds Int32 range checks. */
function numberParamZod(name: string, spec: ParamZodSpec, integer: boolean): z.ZodType {
  const label = `Parameter \`${name}\``;
  let schema = z
    .number({ error: integer ? `${label} must be an integer` : `${label} must be a number` })
    .refine((v) => (integer ? Number.isInteger(v) : Number.isFinite(v)), {
      error: integer ? `${label} must be an integer` : `${label} must be a finite number`,
    });
  if (integer) {
    schema = schema.refine((v) => v >= INT_MIN && v <= INT_MAX, {
      error: `${label} must be between ${String(INT_MIN)} and ${String(INT_MAX)}`,
    });
  }
  if (spec.min !== undefined) {
    const min = spec.min;
    schema = schema.refine((v) => v >= min, {
      error: `${label} must be >= ${String(min)}`,
    });
  }
  if (spec.max !== undefined) {
    const max = spec.max;
    schema = schema.refine((v) => v <= max, {
      error: `${label} must be <= ${String(max)}`,
    });
  }
  if (spec.enum) {
    const allowed = new Set(spec.enum.filter((v): v is number => typeof v === 'number'));
    schema = schema.refine((v) => allowed.has(v), {
      error: `${label} must be one of: ${[...allowed].join(', ')}`,
    });
  }
  return schema;
}

/** Zod schema for one saved-query parameter value (and for config `default` checks). */
export function paramZod(name: string, spec: ParamZodSpec): z.ZodType {
  const label = `Parameter \`${name}\``;
  switch (spec.type) {
    case 'string': {
      const maxLength = spec.maxLength ?? 4000;
      let schema: z.ZodType = z
        .string({ error: `${label} must be a string` })
        .max(maxLength, { error: `${label} must be at most ${String(maxLength)} characters` });
      if (spec.enum) {
        const allowed = new Set(spec.enum.map(String));
        schema = (schema as z.ZodString).refine((v: string) => allowed.has(v), {
          error: `${label} must be one of: ${[...allowed].join(', ')}`,
        });
      }
      return schema;
    }
    case 'int':
      return numberParamZod(name, spec, true);
    case 'number':
      return numberParamZod(name, spec, false);
    case 'boolean':
      return z.boolean({ error: `${label} must be true or false` });
    case 'date':
      return z
        .string({ error: `${label} must be a date string YYYY-MM-DD` })
        .refine((v) => isRealCalendarDate(v), {
          error: `${label} must be a real calendar date as YYYY-MM-DD`,
        })
        .transform((v) => new Date(`${v}T00:00:00.000Z`));
    case 'datetime':
      return z
        .string({ error: `${label} must be an ISO 8601 datetime with Z or an offset` })
        .refine((v) => isIsoDateTime(v), {
          error: `${label} must be an ISO 8601 datetime with Z or an offset`,
        })
        .transform((v) => new Date(v));
  }
}
