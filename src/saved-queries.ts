import { z } from 'zod';
import { ConfigError, type Config, type SavedQueryConfig } from './config.js';
import { paramZod } from './params.js';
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
