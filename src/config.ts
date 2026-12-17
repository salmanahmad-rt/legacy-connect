import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

const SIMPLE_MASKS = ['last4', 'email', 'hash', 'redact'] as const;
export type SimpleMaskType = (typeof SIMPLE_MASKS)[number];
export type MaskType = SimpleMaskType | 'pattern';

export type ColumnMask =
  { type: SimpleMaskType } | { type: 'pattern'; keepFirst: number; keepLast: number };

const DEFAULT_LIMITS = {
  timeoutSeconds: 15,
  maxRows: 200,
  maxResponseKb: 256,
} as const;

function issuePath(path: PropertyKey[]): string {
  let out = '';
  for (const part of path) {
    if (typeof part === 'number') out += `[${String(part)}]`;
    else if (out.length === 0) out = String(part);
    else out += `.${String(part)}`;
  }
  return out || '(root)';
}

function fromZod(error: z.ZodError): ConfigError {
  const issue = error.issues[0];
  if (!issue) return new ConfigError('Invalid config');
  const path = issuePath(issue.path);
  if (issue.code === 'unrecognized_keys') {
    const keys = (issue as { keys: string[] }).keys;
    const key = keys[0] ?? 'unknown';
    const full = path === '(root)' ? key : `${path}.${key}`;
    return new ConfigError(`Unknown config key \`${full}\`. Remove it or check the spelling.`);
  }
  return new ConfigError(`${path}: ${issue.message}`);
}

const tableNameSchema = z
  .string()
  .refine((value) => value.split('.').length === 2 && value.split('.').every((p) => p.length > 0), {
    error: 'must be Schema.Table (exactly two parts)',
  });

const patternMaskSchema = z.strictObject({
  pattern: z.strictObject({
    keepFirst: z.number().int().min(0).max(8),
    keepLast: z.number().int().min(0).max(8),
  }),
});

const maskValueSchema = z.union([z.enum(SIMPLE_MASKS), patternMaskSchema]);

const maskSchema = z.record(z.string(), maskValueSchema);

const exposeEntrySchema = z
  .strictObject({
    table: tableNameSchema,
    columns: z.union([z.literal('*'), z.array(z.string()).min(1)]),
    hide: z.array(z.string()).optional(),
    mask: maskSchema.optional(),
  })
  .superRefine((entry, ctx) => {
    if (entry.hide !== undefined && entry.columns !== '*') {
      ctx.addIssue({
        code: 'custom',
        path: ['hide'],
        message: 'hide is only allowed when columns is "*"',
      });
    }
    if (entry.mask && entry.columns !== '*') {
      const listed = new Set(entry.columns.map((c) => c.toLowerCase()));
      for (const key of Object.keys(entry.mask)) {
        if (!listed.has(key.toLowerCase())) {
          ctx.addIssue({
            code: 'custom',
            path: ['mask', key],
            message: `column \`${key}\` is not in the exposed column list`,
          });
        }
      }
    }
  });

const limitsSchema = z
  .strictObject({
    timeoutSeconds: z.number().int().min(1).max(300).optional(),
    maxRows: z.number().int().min(1).max(10_000).optional(),
    maxResponseKb: z.number().int().min(1).max(10_240).optional(),
  })
  .optional();

export const PARAM_TYPES = ['string', 'int', 'number', 'date', 'datetime', 'boolean'] as const;
export type ParamTypeName = (typeof PARAM_TYPES)[number];

const QUERY_NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;
const PARAM_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

const INT_MIN = -(2 ** 31);
const INT_MAX = 2 ** 31 - 1;

function defaultMatchesType(type: ParamTypeName, value: unknown): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'int':
      return (
        typeof value === 'number' && Number.isInteger(value) && value >= INT_MIN && value <= INT_MAX
      );
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'date':
      return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && isRealDate(value);
    case 'datetime':
      return typeof value === 'string' && isIsoDateTime(value);
    default:
      return false;
  }
}

function isRealDate(ymd: string): boolean {
  const [y, m, d] = ymd.split('-').map(Number);
  if (y === undefined || m === undefined || d === undefined) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function isIsoDateTime(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value)) return false;
  if (!(value.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(value))) return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms);
}

const paramSpecObjectSchema = z
  .strictObject({
    type: z.enum(PARAM_TYPES),
    description: z.string().min(1).optional(),
    default: z.unknown().optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    enum: z.array(z.unknown()).optional(),
    maxLength: z.number().int().min(1).max(4000).optional(),
  })
  .superRefine((spec, ctx) => {
    const { type } = spec;
    if (spec.min !== undefined || spec.max !== undefined) {
      if (type !== 'int' && type !== 'number') {
        ctx.addIssue({
          code: 'custom',
          path: spec.min !== undefined ? ['min'] : ['max'],
          message: `min and max are only allowed on int and number`,
        });
      } else if (spec.min !== undefined && spec.max !== undefined && spec.min > spec.max) {
        ctx.addIssue({
          code: 'custom',
          path: ['min'],
          message: `min must be <= max`,
        });
      }
    }
    if (spec.maxLength !== undefined && type !== 'string') {
      ctx.addIssue({
        code: 'custom',
        path: ['maxLength'],
        message: `maxLength is only allowed on string`,
      });
    }
    if (spec.enum !== undefined) {
      if (type !== 'string' && type !== 'int' && type !== 'number') {
        ctx.addIssue({
          code: 'custom',
          path: ['enum'],
          message: `enum is only allowed on string, int and number`,
        });
      } else if (spec.enum.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['enum'],
          message: `enum must be non-empty`,
        });
      } else {
        for (let i = 0; i < spec.enum.length; i++) {
          const member = spec.enum[i];
          const ok =
            type === 'string'
              ? typeof member === 'string'
              : type === 'int'
                ? typeof member === 'number' && Number.isInteger(member)
                : typeof member === 'number' && Number.isFinite(member);
          if (!ok) {
            ctx.addIssue({
              code: 'custom',
              path: ['enum', i],
              message: `enum member must be a ${type}`,
            });
          }
        }
      }
    }
    if (spec.default !== undefined) {
      if (!defaultMatchesType(type, spec.default)) {
        ctx.addIssue({
          code: 'custom',
          path: ['default'],
          message: `default does not match type ${type}`,
        });
      } else {
        if (typeof spec.default === 'number') {
          if (spec.min !== undefined && spec.default < spec.min) {
            ctx.addIssue({
              code: 'custom',
              path: ['default'],
              message: `default is below min`,
            });
          }
          if (spec.max !== undefined && spec.default > spec.max) {
            ctx.addIssue({
              code: 'custom',
              path: ['default'],
              message: `default is above max`,
            });
          }
        }
        if (spec.enum !== undefined && !spec.enum.includes(spec.default)) {
          ctx.addIssue({
            code: 'custom',
            path: ['default'],
            message: `default is not in enum`,
          });
        }
        if (
          type === 'string' &&
          typeof spec.default === 'string' &&
          spec.default.length > (spec.maxLength ?? 4000)
        ) {
          ctx.addIssue({
            code: 'custom',
            path: ['default'],
            message: `default exceeds maxLength`,
          });
        }
      }
    }
  });

const paramSpecSchema = z.union([z.enum(PARAM_TYPES), paramSpecObjectSchema]);

const savedQuerySchema = z
  .strictObject({
    name: z.string().regex(QUERY_NAME_RE, {
      error: 'must match ^[a-z][a-z0-9_]{0,63}$',
    }),
    description: z.string().min(1),
    sql: z.string().min(1).max(20_000),
    params: z.record(z.string(), paramSpecSchema).optional(),
  })
  .superRefine((query, ctx) => {
    if (!query.params) return;
    const seenLower = new Map<string, string>();
    for (const key of Object.keys(query.params)) {
      if (!PARAM_NAME_RE.test(key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['params', key],
          message: `parameter name must match ^[A-Za-z_][A-Za-z0-9_]{0,63}$`,
        });
        continue;
      }
      const lower = key.toLowerCase();
      const prior = seenLower.get(lower);
      if (prior !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['params', key],
          message: `parameter name \`${key}\` differs only by case from \`${prior}\``,
        });
      } else {
        seenLower.set(lower, key);
      }
    }
  });

const configSchema = z.strictObject({
  database: z.strictObject({
    engine: z.literal('sqlserver', {
      error: 'only `sqlserver` is supported',
    }),
    connectionStringEnv: z.string().min(1),
  }),
  limits: limitsSchema,
  expose: z.array(exposeEntrySchema).min(1),
  glossary: z.record(z.string(), z.string()).default({}),
  savedQueries: z.array(savedQuerySchema).optional(),
});

export interface ExposeEntry {
  table: string;
  columns: string[] | '*';
  hide?: string[];
  mask?: Record<string, ColumnMask>;
}

export interface SavedQueryParamSpec {
  type: ParamTypeName;
  description?: string;
  default?: string | number | boolean;
  min?: number;
  max?: number;
  enum?: (string | number)[];
  /** Present only when set in config (string params). Runtime default is 4000. */
  maxLength?: number;
}

export interface SavedQueryConfig {
  name: string;
  description: string;
  sql: string;
  params: Record<string, SavedQueryParamSpec>;
}

export interface Config {
  database: { engine: 'sqlserver'; connectionStringEnv: string };
  limits: { timeoutSeconds: number; maxRows: number; maxResponseKb: number };
  expose: ExposeEntry[];
  glossary: Record<string, string>;
  savedQueries: SavedQueryConfig[];
}

function normalizeMask(value: z.infer<typeof maskValueSchema>): ColumnMask {
  if (typeof value === 'string') return { type: value };
  return {
    type: 'pattern',
    keepFirst: value.pattern.keepFirst,
    keepLast: value.pattern.keepLast,
  };
}

function normalizeParamSpec(value: z.infer<typeof paramSpecSchema>): SavedQueryParamSpec {
  if (typeof value === 'string') return { type: value };
  const spec: SavedQueryParamSpec = { type: value.type };
  if (value.description !== undefined) spec.description = value.description;
  if (value.default !== undefined) {
    spec.default = value.default as string | number | boolean;
  }
  if (value.min !== undefined) spec.min = value.min;
  if (value.max !== undefined) spec.max = value.max;
  if (value.enum !== undefined) {
    spec.enum = value.enum as (string | number)[];
  }
  if (value.maxLength !== undefined) spec.maxLength = value.maxLength;
  return spec;
}

function validateCrossRules(raw: z.infer<typeof configSchema>): void {
  const seen = new Map<string, number>();
  for (let i = 0; i < raw.expose.length; i++) {
    const entry = raw.expose[i];
    if (!entry) continue;
    const key = entry.table.toLowerCase();
    const prior = seen.get(key);
    if (prior !== undefined) {
      throw new ConfigError(
        `expose[${String(i)}].table: table \`${entry.table}\` is already listed at expose[${String(prior)}] (names are compared case-insensitively)`,
      );
    }
    seen.set(key, i);
  }

  const exposedByLower = new Map(raw.expose.map((e) => [e.table.toLowerCase(), e] as const));

  for (const key of Object.keys(raw.glossary)) {
    const parts = key.split('.');
    if (parts.length === 2) {
      if (!exposedByLower.has(key.toLowerCase())) {
        throw new ConfigError(
          `glossary.${key}: table \`${key}\` is not in expose; add it to expose or remove the glossary entry`,
        );
      }
      continue;
    }
    if (parts.length === 3) {
      const tableKey = `${parts[0] ?? ''}.${parts[1] ?? ''}`.toLowerCase();
      const column = parts[2] ?? '';
      const entry = exposedByLower.get(tableKey);
      if (!entry) {
        throw new ConfigError(
          `glossary.${key}: table \`${parts[0] ?? ''}.${parts[1] ?? ''}\` is not in expose; add it to expose or remove the glossary entry`,
        );
      }
      if (entry.columns !== '*') {
        const listed = entry.columns.some((c) => c.toLowerCase() === column.toLowerCase());
        if (!listed) {
          throw new ConfigError(
            `glossary.${key}: column \`${column}\` is not in the exposed column list for \`${entry.table}\``,
          );
        }
      }
      continue;
    }
    throw new ConfigError(`glossary.${key}: keys must be Schema.Table or Schema.Table.Column`);
  }

  if (raw.savedQueries) {
    const queryNames = new Map<string, number>();
    for (let i = 0; i < raw.savedQueries.length; i++) {
      const q = raw.savedQueries[i];
      if (!q) continue;
      const prior = queryNames.get(q.name);
      if (prior !== undefined) {
        throw new ConfigError(
          `savedQueries[${String(i)}].name: query name \`${q.name}\` is already used at savedQueries[${String(prior)}]`,
        );
      }
      queryNames.set(q.name, i);
    }
  }
}

export function parseConfig(raw: unknown): Config {
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) throw fromZod(parsed.error);
  validateCrossRules(parsed.data);

  const limits = {
    timeoutSeconds: parsed.data.limits?.timeoutSeconds ?? DEFAULT_LIMITS.timeoutSeconds,
    maxRows: parsed.data.limits?.maxRows ?? DEFAULT_LIMITS.maxRows,
    maxResponseKb: parsed.data.limits?.maxResponseKb ?? DEFAULT_LIMITS.maxResponseKb,
  };

  return {
    database: parsed.data.database,
    limits,
    expose: parsed.data.expose.map((e) => {
      const entry: ExposeEntry = {
        table: e.table,
        columns: e.columns,
      };
      if (e.hide) entry.hide = e.hide;
      if (e.mask) {
        const mask: Record<string, ColumnMask> = {};
        for (const [col, value] of Object.entries(e.mask)) {
          mask[col] = normalizeMask(value);
        }
        entry.mask = mask;
      }
      return entry;
    }),
    glossary: parsed.data.glossary,
    savedQueries: (parsed.data.savedQueries ?? []).map((q) => {
      const params: Record<string, SavedQueryParamSpec> = {};
      if (q.params) {
        for (const [name, spec] of Object.entries(q.params)) {
          params[name] = normalizeParamSpec(spec);
        }
      }
      return {
        name: q.name,
        description: q.description,
        sql: q.sql,
        params,
      };
    }),
  };
}

export function loadConfig(path: string): Config {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new ConfigError(`Could not read config file \`${path}\``);
  }
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`Could not parse YAML in \`${path}\`: ${detail}`);
  }
  return parseConfig(raw);
}

export function resolveConnectionString(
  config: Config,
  env: Record<string, string | undefined>,
): string {
  const name = config.database.connectionStringEnv;
  const value = env[name];
  if (value === undefined || value.trim() === '') {
    throw new ConfigError(
      `Environment variable \`${name}\` is missing or empty. Set it to a SQL Server connection string.`,
    );
  }
  return value;
}
