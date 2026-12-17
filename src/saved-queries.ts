import { z } from 'zod';
import {
  ConfigError,
  type Config,
  type SavedQueryConfig,
  type SavedQueryParamSpec,
} from './config.js';
import type { QueryParam } from './query/executor.js';
import { checkQuery, type GateResult } from './query/gate.js';
import type { Catalog } from './schema/types.js';

export type ApprovedGate = Extract<GateResult, { ok: true }>;

export interface ApprovedSavedQuery {
  config: SavedQueryConfig;
  gate: ApprovedGate;
  /** Parameter names in declaration order. */
  paramNames: string[];
}

const INT_MIN = -(2 ** 31);
const INT_MAX = 2 ** 31 - 1;

/**
 * Gate every saved query at startup. Throws ConfigError naming the query on failure.
 * Keeps the approved gate result for runtime masking and shape checks.
 */
export function approveSavedQueries(
  config: Config,
  catalog: Catalog,
): Map<string, ApprovedSavedQuery> {
  const approved = new Map<string, ApprovedSavedQuery>();
  for (const query of config.savedQueries) {
    const paramNames = Object.keys(query.params);
    const gate = checkQuery(query.sql, catalog, { params: paramNames });
    if (!gate.ok) {
      throw new ConfigError(`savedQueries.${query.name}: ${gate.message}`);
    }
    const used = new Set(gate.params);
    for (const name of paramNames) {
      if (!used.has(name)) {
        throw new ConfigError(
          `savedQueries.${query.name}: declared parameter \`${name}\` is never used in the SQL`,
        );
      }
    }
    approved.set(query.name, { config: query, gate, paramNames });
  }
  return approved;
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

function paramZod(name: string, spec: SavedQueryParamSpec): z.ZodType {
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
    case 'int': {
      let schema = z
        .number({ error: `${label} must be an integer` })
        .refine((v) => Number.isInteger(v), { error: `${label} must be an integer` })
        .refine((v) => v >= INT_MIN && v <= INT_MAX, {
          error: `${label} must be between ${String(INT_MIN)} and ${String(INT_MAX)}`,
        });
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
    case 'number': {
      let schema = z
        .number({ error: `${label} must be a number` })
        .refine((v) => Number.isFinite(v), { error: `${label} must be a finite number` });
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

/** Build a strict zod object for the saved query's parameters. */
export function buildParamsSchema(query: SavedQueryConfig): z.ZodObject<Record<string, z.ZodType>> {
  const shape: Record<string, z.ZodType> = {};
  for (const [name, spec] of Object.entries(query.params)) {
    shape[name] = paramZod(name, spec);
  }
  return z.object(shape).strict();
}

export function validateSavedQueryParams(
  query: SavedQueryConfig,
  input: Record<string, unknown> | undefined,
): { ok: true; values: Record<string, unknown> } | { ok: false; message: string } {
  const raw: Record<string, unknown> = { ...(input ?? {}) };
  for (const [name, spec] of Object.entries(query.params)) {
    if (raw[name] === undefined && spec.default !== undefined) {
      raw[name] = spec.default;
    }
  }
  const schema = buildParamsSchema(query);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (!issue) return { ok: false, message: 'Invalid parameters' };
    const key = issue.path.length > 0 ? String(issue.path[0]) : null;
    const message =
      key && !issue.message.includes(`\`${key}\``) && !issue.message.includes(key)
        ? `Parameter \`${key}\`: ${issue.message}`
        : issue.message;
    return { ok: false, message };
  }
  return { ok: true, values: parsed.data };
}

/** Bind validated values into executor params in declaration order. */
export function toQueryParams(
  query: SavedQueryConfig,
  paramNames: string[],
  values: Record<string, unknown>,
): QueryParam[] {
  return paramNames.map((name) => {
    const spec = query.params[name];
    if (!spec) {
      throw new Error(`Missing param spec for ${name}`);
    }
    const value = values[name];
    const param: QueryParam = {
      name,
      type: spec.type,
      value: value as string | number | boolean | Date,
    };
    if (spec.type === 'string') {
      param.maxLength = spec.maxLength ?? 4000;
    }
    return param;
  });
}

export function listSavedQueryPayload(queries: readonly SavedQueryConfig[]): {
  queries: {
    name: string;
    description: string;
    params: Record<string, unknown>[];
  }[];
} {
  return {
    queries: queries.map((q) => ({
      name: q.name,
      description: q.description,
      params: Object.entries(q.params).map(([name, spec]) => {
        const row: Record<string, unknown> = {
          name,
          type: spec.type,
          required: spec.default === undefined,
        };
        if (spec.description !== undefined) row.description = spec.description;
        if (spec.default !== undefined) row.default = spec.default;
        if (spec.min !== undefined) row.min = spec.min;
        if (spec.max !== undefined) row.max = spec.max;
        if (spec.enum !== undefined) row.enum = spec.enum;
        if (spec.maxLength !== undefined) row.maxLength = spec.maxLength;
        return row;
      }),
    })),
  };
}
