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
});

export interface ExposeEntry {
  table: string;
  columns: string[] | '*';
  hide?: string[];
  mask?: Record<string, ColumnMask>;
}

export interface Config {
  database: { engine: 'sqlserver'; connectionStringEnv: string };
  limits: { timeoutSeconds: number; maxRows: number; maxResponseKb: number };
  expose: ExposeEntry[];
  glossary: Record<string, string>;
}

function normalizeMask(value: z.infer<typeof maskValueSchema>): ColumnMask {
  if (typeof value === 'string') return { type: value };
  return {
    type: 'pattern',
    keepFirst: value.pattern.keepFirst,
    keepLast: value.pattern.keepLast,
  };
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
