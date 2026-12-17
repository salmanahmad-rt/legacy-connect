import ParserModule from 'node-sql-parser';
import { namesEqual } from '../schema/names.js';
import type { Catalog, CatalogColumn } from '../schema/types.js';
import {
  ALLOWED_FUNCTIONS,
  BLOCKED_TABLE_FUNCTIONS,
  DATEPART_FUNCTIONS,
  TYPE_FIRST_ARG_FUNCTIONS,
} from './functions.js';
import { lexicalPrecheck } from './lex.js';
import { maskSpecKey } from './masks.js';

/** Parser-shaped operators that appear as functions but are not callable builtins. */
const STRUCTURAL_FUNCTIONS = new Set(['EXISTS']);

/** Expression node types the gate understands; anything else is rejected. */
const KNOWN_EXPR_TYPES = new Set([
  'select',
  'column_ref',
  'double_quote_string',
  'function',
  'aggr_func',
  'cast',
  'case',
  'when',
  'else',
  'binary_expr',
  'unary_expr',
  'expr_list',
  'window',
  'star',
  'interval',
  'number',
  'bigint',
  'decimal',
  'single_quote_string',
  'var_string',
  'hex_string',
  'full_hex_string',
  'bit_string',
  'bool',
  'boolean',
  'null',
  'default',
  'origin',
  'param',
  'ASC',
  'DESC',
]);

const LITERAL_TYPES = new Set([
  'star',
  'interval',
  'number',
  'bigint',
  'decimal',
  'single_quote_string',
  'var_string',
  'hex_string',
  'full_hex_string',
  'bit_string',
  'bool',
  'boolean',
  'null',
  'default',
  'origin',
  'param',
]);

const { Parser } = ParserModule;
const parser = new Parser();
const PARSE_OPT = { database: 'transactsql' as const };

export type RejectCode =
  | 'parse_error'
  | 'multiple_statements'
  | 'not_select'
  | 'blocked_construct'
  | 'system_catalog'
  | 'cross_database'
  | 'unknown_table'
  | 'unknown_column'
  | 'ambiguous_column'
  | 'masked_column';

export type GateResult =
  | {
      ok: true;
      tables: string[];
      columns: string[];
      output: { name: string; masked: string | null }[];
      /** Declared parameter names used in the SQL, each once. */
      params: string[];
    }
  | { ok: false; code: RejectCode; message: string };

export interface CheckQueryOptions {
  /** Declared parameter names allowed as `@name` values (case-sensitive). */
  params?: readonly string[];
}

class GateReject extends Error {
  constructor(
    readonly code: RejectCode,
    message: string,
  ) {
    super(message);
    this.name = 'GateReject';
  }
}

const SYSTEM_SCHEMAS = new Set(['sys', 'information_schema', 'mysql', 'performance_schema']);
const SYSTEM_DATABASES = new Set(['master', 'msdb', 'tempdb', 'model']);

interface ProjectedColumn {
  name: string;
  bases: string[];
  /** Canonical Schema.Table.Column when this projection carries a mask. */
  masked: string | null;
}

interface WalkOpts {
  /** When true, any reference to a masked column is rejected. */
  forbidMasked: boolean;
}

const FORBID_MASKED: WalkOpts = { forbidMasked: true };
const ALLOW_MASKED: WalkOpts = { forbidMasked: false };

function rejectMasked(canonical: string): never {
  throw new GateReject(
    'masked_column',
    `Column \`${canonical}\` is masked; select it directly. It cannot be filtered, joined, sorted, grouped, compared or used in an expression.`,
  );
}

/** Masked bases referenced anywhere must appear in a masked top-level output column. */
function assertMaskedColumnsReachResult(projected: ProjectedColumn[], ctx: ResolveCtx): void {
  for (const col of ctx.columns) {
    const catalogCol = findCatalogColumn(ctx.catalog, col);
    if (!catalogCol?.mask) continue;
    const reaches = projected.some(
      (p) => p.masked === col || (p.masked !== null && p.bases.includes(col)),
    );
    if (!reaches) rejectMasked(col);
  }
}

interface Source {
  /** Qualifier that matches this source (alias if present, else bare table name). */
  qualifier: string;
  /** Additional qualifiers: schema.table when no alias. */
  extraQualifiers: string[];
  /** Canonical Schema.Table when this is an exposed base table. */
  catalogName?: string;
  columns: ProjectedColumn[];
}

interface CteDef {
  name: string;
  columns: ProjectedColumn[];
}

interface ResolveCtx {
  catalog: Catalog;
  tables: Set<string>;
  columns: Set<string>;
  ctes: Map<string, CteDef>;
  /** Declared parameter names; empty when none are allowed. */
  declaredParams: ReadonlySet<string>;
  /** Parameter names referenced as values. */
  usedParams: Set<string>;
}

function parseError(): GateResult {
  return {
    ok: false,
    code: 'parse_error',
    message: 'Could not parse the SQL as a single SELECT statement',
  };
}

/**
 * node-sql-parser's Transact-SQL dialect does not accept INTERSECT/EXCEPT.
 * Reject them closed; if a masked column name appears, use masked_column.
 */
function rejectUnparsedSetOp(sql: string, catalog: Catalog): GateResult | null {
  if (!/\bINTERSECT\b/i.test(sql) && !/\bEXCEPT\b/i.test(sql)) return null;
  for (const table of catalog.tables) {
    for (const col of table.columns) {
      if (!col.mask) continue;
      const escaped = col.name.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`(^|[^\\w])${escaped}([^\\w]|$)`, 'i').test(sql)) {
        return {
          ok: false,
          code: 'masked_column',
          message: `Column \`${table.name}.${col.name}\` is masked; select it directly instead of using it in WHERE.`,
        };
      }
    }
  }
  return {
    ok: false,
    code: 'blocked_construct',
    message: 'INTERSECT and EXCEPT are not allowed',
  };
}

export function checkQuery(sql: string, catalog: Catalog, options?: CheckQueryOptions): GateResult {
  try {
    const declaredParams = new Set(options?.params ?? []);
    const lex = lexicalPrecheck(
      sql,
      declaredParams.size > 0 ? { params: declaredParams } : undefined,
    );
    if (lex) return lex;

    let ast: unknown;
    try {
      ast = parser.astify(sql, PARSE_OPT);
    } catch {
      // node-sql-parser rejects schema-qualified stars (Schema.Table.*); still block them.
      if (sql.includes('.*')) {
        return {
          ok: false,
          code: 'blocked_construct',
          message: '`SELECT *` is not allowed; list the columns you need or use describe_table.',
        };
      }
      // Transact-SQL INTERSECT/EXCEPT are not parsed by node-sql-parser; fail closed.
      const setOpReject = rejectUnparsedSetOp(sql, catalog);
      if (setOpReject) return setOpReject;
      return parseError();
    }

    if (Array.isArray(ast)) {
      if (ast.length === 0) return parseError();
      if (ast.length > 1) {
        const typed = ast.every(
          (item) =>
            item &&
            typeof item === 'object' &&
            typeof (item as { type?: unknown }).type === 'string',
        );
        if (typed) {
          return {
            ok: false,
            code: 'multiple_statements',
            message: 'Only one statement is allowed',
          };
        }
        return parseError();
      }
      ast = ast[0];
    }

    if (!ast || typeof ast !== 'object') return parseError();

    const stmt = ast as Record<string, unknown>;
    if (stmt.type !== 'select') {
      const kind = typeof stmt.type === 'string' ? stmt.type.toUpperCase() : 'statement';
      return {
        ok: false,
        code: 'not_select',
        message: `Only SELECT statements are allowed; got ${kind}`,
      };
    }

    const ctx: ResolveCtx = {
      catalog,
      tables: new Set(),
      columns: new Set(),
      ctes: new Map(),
      declaredParams,
      usedParams: new Set(),
    };

    const projected = checkSelect(stmt, ctx, []);
    assertMaskedColumnsReachResult(projected, ctx);

    return {
      ok: true,
      tables: [...ctx.tables].sort(),
      columns: [...ctx.columns].sort(),
      output: projected.map((p) => ({ name: p.name, masked: p.masked })),
      params: [...ctx.usedParams],
    };
  } catch (error) {
    if (error instanceof GateReject) {
      return { ok: false, code: error.code, message: error.message };
    }
    return parseError();
  }
}

function rejectParamMisuse(detail: string): never {
  throw new GateReject('blocked_construct', `Saved-query parameters are values only; ${detail}`);
}

/** `@name` with no table qualifier, matching a declared parameter. */
function paramNameOfColumnRef(
  n: Record<string, unknown>,
  declared: ReadonlySet<string>,
): string | null {
  if (n.type !== 'column_ref') return null;
  const tableQual = n.table != null && n.table !== '' ? asString(n.table) : null;
  const schemaQual = n.schema != null && n.schema !== '' ? asString(n.schema) : null;
  const dbQual = n.db != null && n.db !== '' ? asString(n.db) : null;
  if (tableQual || schemaQual || dbQual) return null;
  const colRaw = columnNameOf(n.column ?? n);
  if (!colRaw.startsWith('@')) return null;
  const name = colRaw.slice(1);
  if (!declared.has(name)) return null;
  return name;
}

function isSelectListParamAssignment(
  expr: Record<string, unknown>,
  declared: ReadonlySet<string>,
): boolean {
  if (expr.type !== 'binary_expr' || expr.operator !== '=') return false;
  const left = expr.left;
  if (!left || typeof left !== 'object') return false;
  return paramNameOfColumnRef(left as Record<string, unknown>, declared) !== null;
}

function assertNoAtInName(kind: string, name: string): void {
  if (name.includes('@')) {
    rejectParamMisuse(`${kind} \`${name}\` cannot contain \`@\``);
  }
}

function checkSelect(
  node: Record<string, unknown>,
  ctx: ResolveCtx,
  enclosing: Source[],
): ProjectedColumn[] {
  assertNoInto(node);
  assertNoForClause(node);

  // CTEs for this SELECT
  const localCtes = new Map(ctx.ctes);
  const withClause = node.with;
  if (Array.isArray(withClause)) {
    for (const cte of withClause) {
      if (!cte || typeof cte !== 'object') continue;
      const cteObj = cte as Record<string, unknown>;
      const name = cteName(cteObj.name);
      const stmtWrap = cteObj.stmt as Record<string, unknown> | undefined;
      const innerAst = (stmtWrap?.ast ?? stmtWrap) as Record<string, unknown> | undefined;
      if (innerAst?.type !== 'select') {
        throw new GateReject('blocked_construct', 'CTEs may only contain SELECT statements');
      }
      // CTE body sees previously defined CTEs, not the outer FROM.
      const prev = ctx.ctes;
      ctx.ctes = localCtes;
      const projected = checkSelect(innerAst, ctx, []);
      ctx.ctes = prev;

      let columns = projected;
      const colList = cteObj.columns;
      if (Array.isArray(colList) && colList.length > 0) {
        columns = colList.map((c, i) => {
          const n = columnNameOf(c);
          const base = projected[i] ?? { name: n, bases: [], masked: null };
          return { name: n, bases: base.bases, masked: base.masked };
        });
      }
      localCtes.set(nameKey(name, ctx.catalog.caseSensitive), { name, columns });
    }
  }
  ctx.ctes = localCtes;

  const fromSources = buildFromSources(node.from, ctx, enclosing);
  const scope = [...enclosing, ...fromSources];

  // Collect select-list aliases for ORDER BY
  const selectAliases = new Map<string, ProjectedColumn>();
  const projected: ProjectedColumn[] = [];

  const columns = node.columns;
  if (columns === '*') {
    rejectStarProjection(fromSources);
  } else if (Array.isArray(columns)) {
    for (const col of columns) {
      const item = col as Record<string, unknown>;
      const expr = item.expr as Record<string, unknown> | undefined;
      const alias = aliasName(item.as);
      if (alias) assertNoAtInName('alias', alias);
      if (expr && isSelectListParamAssignment(expr, ctx.declaredParams)) {
        rejectParamMisuse('select-list assignment (`SELECT @name = …`) is not allowed');
      }
      if (expr && isStarColumn(expr)) {
        const tableQual = starTableQualifier(expr);
        const targets = tableQual
          ? fromSources.filter((s) => sourceMatchesQualifier(s, tableQual, ctx.catalog))
          : fromSources;
        if (tableQual && targets.length === 0) {
          throw new GateReject('unknown_table', `Table \`${tableQual}\` is not available`);
        }
        rejectStarProjection(targets);
      }
      const name = alias ?? (expr ? defaultOutputName(expr) : 'col');
      const proj = projectSelectItem(expr, name, ctx, scope);
      projected.push(proj);
      if (alias) {
        selectAliases.set(nameKey(alias, ctx.catalog.caseSensitive), proj);
      }
    }
  }

  if (isDistinctSelect(node)) {
    const masked = projected.find((p) => p.masked);
    if (masked?.masked) rejectMasked(masked.masked);
  }

  walkExpr(node.where, ctx, scope, FORBID_MASKED);
  walkGroupBy(node.groupby, ctx, scope);
  walkExpr(node.having, ctx, scope, FORBID_MASKED);
  walkOrderBy(node.orderby, ctx, scope, selectAliases, projected);
  walkExpr(node.limit, ctx, scope, FORBID_MASKED);
  walkExpr(node.top, ctx, scope, FORBID_MASKED);

  // UNION / set ops
  if (node._next && typeof node._next === 'object') {
    if (!node.set_op) {
      throw new GateReject('multiple_statements', 'Only one statement is allowed');
    }
    const right = checkSelect(node._next as Record<string, unknown>, ctx, enclosing);
    const setOp = typeof node.set_op === 'string' ? node.set_op : 'union';
    return mergeSetOp(projected, right, setOp, ctx.catalog);
  }

  return projected;
}

function isDistinctSelect(node: Record<string, unknown>): boolean {
  const distinct = node.distinct;
  if (distinct == null || distinct === false) return false;
  if (typeof distinct === 'string') return distinct.toUpperCase() === 'DISTINCT';
  return true;
}

function projectSelectItem(
  expr: Record<string, unknown> | undefined,
  name: string,
  ctx: ResolveCtx,
  scope: Source[],
): ProjectedColumn {
  if (!expr) return { name, bases: [], masked: null };

  if (isPlainColumnExpr(expr)) {
    const resolved =
      expr.type === 'double_quote_string'
        ? resolveColumnRef(
            { type: 'column_ref', table: null, column: asString(expr.value) },
            ctx,
            scope,
            ALLOW_MASKED,
          )
        : resolveColumnRef(expr, ctx, scope, ALLOW_MASKED);
    return { name, bases: resolved.bases, masked: resolved.masked };
  }

  if (isSubqueryExpr(expr)) {
    const innerAst = (expr.type === 'select' ? expr : expr.ast) as Record<string, unknown>;
    const inner = checkSelect(innerAst, ctx, scope);
    if (inner.length === 1) {
      const only = inner[0] ?? { name, bases: [], masked: null };
      return { name, bases: only.bases, masked: only.masked };
    }
    const masked = inner.find((p) => p.masked);
    if (masked?.masked) rejectMasked(masked.masked);
    return { name, bases: flattenBases(inner), masked: null };
  }

  const bases = walkExpr(expr, ctx, scope, FORBID_MASKED);
  return { name, bases, masked: null };
}

function isPlainColumnExpr(expr: Record<string, unknown>): boolean {
  if (expr.type === 'double_quote_string') return true;
  if (expr.type !== 'column_ref') return false;
  return columnNameOf(expr.column) !== '*';
}

function isSubqueryExpr(expr: Record<string, unknown>): boolean {
  if (expr.type === 'select') return true;
  if (expr.ast && typeof expr.ast === 'object') {
    const inner = expr.ast as Record<string, unknown>;
    return inner.type === 'select';
  }
  return false;
}

function mergeSetOp(
  left: ProjectedColumn[],
  right: ProjectedColumn[],
  setOp: string,
  catalog: Catalog,
): ProjectedColumn[] {
  const op = setOp.toLowerCase().replaceAll(/\s+/g, ' ').trim();
  if (op === 'union all') {
    const len = Math.max(left.length, right.length);
    for (let i = 0; i < len; i++) {
      const l = left[i];
      const r = right[i];
      const leftSpec = l?.masked ? maskSpecForCanonical(catalog, l.masked) : null;
      const rightSpec = r?.masked ? maskSpecForCanonical(catalog, r.masked) : null;
      if (leftSpec !== rightSpec) {
        const canonical = l?.masked ?? r?.masked;
        if (canonical) rejectMasked(canonical);
        throw new GateReject(
          'masked_column',
          'UNION ALL branches must use the same mask on each corresponding column.',
        );
      }
    }
    return left.map((p, i) => ({
      name: p.name,
      bases: [...p.bases, ...(right[i]?.bases ?? [])],
      masked: p.masked,
    }));
  }

  // UNION, INTERSECT, EXCEPT compare values — masked columns are not allowed.
  for (const side of [left, right]) {
    const masked = side.find((p) => p.masked);
    if (masked?.masked) rejectMasked(masked.masked);
  }
  return left.map((p, i) => ({
    name: p.name,
    bases: [...p.bases, ...(right[i]?.bases ?? [])],
    masked: null,
  }));
}

function maskSpecForCanonical(catalog: Catalog, canonical: string): string | null {
  const col = findCatalogColumn(catalog, canonical);
  return col ? maskSpecKey(col) : canonical;
}

function findCatalogColumn(catalog: Catalog, canonical: string): CatalogColumn | null {
  const lastDot = canonical.lastIndexOf('.');
  if (lastDot <= 0) return null;
  const tableName = canonical.slice(0, lastDot);
  const columnName = canonical.slice(lastDot + 1);
  const table = catalog.tables.find((t) => namesEqual(t.name, tableName, catalog.caseSensitive));
  if (!table) return null;
  return table.columns.find((c) => namesEqual(c.name, columnName, catalog.caseSensitive)) ?? null;
}

function starTableQualifier(expr: Record<string, unknown>): string | null {
  const table = typeof expr.table === 'string' ? expr.table : null;
  if (!table) return null;
  const schema =
    typeof expr.schema === 'string' ? expr.schema : typeof expr.db === 'string' ? expr.db : null;
  return schema ? `${schema}.${table}` : table;
}

function rejectStarProjection(sources: Source[]): never {
  const parts: string[] = [];
  for (const src of sources) {
    if (!src.catalogName) continue;
    const names = src.columns.map((c) => c.name).join(', ');
    parts.push(`\`${src.catalogName}\`: ${names}`);
  }
  const listed =
    parts.length > 0
      ? `list the columns you need (${parts.join('; ')})`
      : 'list the columns you need';
  throw new GateReject(
    'blocked_construct',
    `\`SELECT *\` is not allowed; ${listed} or use describe_table.`,
  );
}

function buildFromSources(from: unknown, ctx: ResolveCtx, enclosing: Source[]): Source[] {
  if (!from) return [];
  const list = Array.isArray(from) ? from : [from];
  const sources: Source[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const f = item as Record<string, unknown>;
    if (f.table_hint) {
      throw new GateReject('blocked_construct', 'Table hints (`WITH (...)`) are not allowed');
    }
    if (f.expr && typeof f.expr === 'object') {
      // derived table or table-valued function
      const expr = f.expr as Record<string, unknown>;
      if (expr.type === 'function') {
        checkFunction(expr, true);
        const as = aliasName(f.as) ?? 'derived';
        assertNoAtInName('alias', as);
        const src: Source = { qualifier: as, extraQualifiers: [], columns: [] };
        if (f.on) walkExpr(f.on, ctx, [...enclosing, ...sources, src], FORBID_MASKED);
        sources.push(src);
        continue;
      }
      const innerAst = (expr.ast ?? expr) as Record<string, unknown>;
      if (innerAst.type === 'select') {
        const projected = checkSelect(innerAst, ctx, enclosing);
        const as = aliasName(f.as);
        if (!as) {
          throw new GateReject('parse_error', 'Derived tables must have an alias');
        }
        assertNoAtInName('alias', as);
        const src: Source = { qualifier: as, extraQualifiers: [], columns: projected };
        if (f.on) walkExpr(f.on, ctx, [...enclosing, ...sources, src], FORBID_MASKED);
        sources.push(src);
        continue;
      }
      throw new GateReject('blocked_construct', 'Unsupported FROM item');
    }
    const src = resolveTableRef(f, ctx);
    if (f.on) walkExpr(f.on, ctx, [...enclosing, ...sources, src], FORBID_MASKED);
    sources.push(src);
  }
  return sources;
}

function resolveTableRef(f: Record<string, unknown>, ctx: ResolveCtx): Source {
  if (f.server) {
    throw new GateReject('cross_database', 'Linked-server (four-part) names are not allowed');
  }

  const rawTable = stripIdent(asString(f.table));
  const rawSchema = f.schema != null ? stripIdent(asString(f.schema)) : null;
  const rawDb = f.db != null ? stripIdent(asString(f.db)) : null;
  const asEarly = aliasName(f.as);
  if (rawTable.includes('@')) {
    rejectParamMisuse(`\`${rawTable}\` cannot be used as a table name`);
  }
  if (rawSchema?.includes('@')) {
    rejectParamMisuse(`\`${rawSchema}\` cannot be used as a schema name`);
  }
  if (asEarly) assertNoAtInName('alias', asEarly);

  // Parser puts schema in `db` for two-part names; honour `schema` when present.
  let database: string | null = null;
  let schema: string | null = null;
  const table = rawTable;

  if (rawDb && rawSchema) {
    database = rawDb;
    schema = rawSchema;
  } else if (rawSchema) {
    schema = rawSchema;
  } else if (rawDb) {
    schema = rawDb;
  }

  const userTyped = formatParts(database, schema, table);

  if (database && SYSTEM_DATABASES.has(database.toLowerCase())) {
    throw new GateReject('system_catalog', `System catalog \`${userTyped}\` is not available`);
  }
  if (schema && SYSTEM_SCHEMAS.has(schema.toLowerCase())) {
    throw new GateReject('system_catalog', `System catalog \`${userTyped}\` is not available`);
  }
  // Unqualified sysobjects-style names under dbo
  if (!schema && SYSTEM_SCHEMAS.has(table.toLowerCase())) {
    throw new GateReject('system_catalog', `System catalog \`${userTyped}\` is not available`);
  }
  if (
    schema &&
    namesEqual(schema, 'dbo', false) &&
    (namesEqual(table, 'sysobjects', false) || namesEqual(table, 'syscolumns', false))
  ) {
    throw new GateReject('system_catalog', `System catalog \`${userTyped}\` is not available`);
  }
  if (!schema && namesEqual(table, 'sysobjects', false)) {
    throw new GateReject('system_catalog', `System catalog \`${userTyped}\` is not available`);
  }

  // Exact match: server collation can differ from the database collation.
  if (database && database !== ctx.catalog.database) {
    throw new GateReject(
      'cross_database',
      `Cross-database reference \`${userTyped}\` is not allowed`,
    );
  }

  const as = aliasName(f.as);

  // CTE reference (unqualified only)
  if (!schema && !database) {
    const cte = ctx.ctes.get(nameKey(table, ctx.catalog.caseSensitive));
    if (cte) {
      return {
        qualifier: as ?? cte.name,
        extraQualifiers: as ? [] : [cte.name],
        columns: cte.columns,
      };
    }
  }

  const resolvedSchema = schema ?? ctx.catalog.defaultSchema;
  const qualified = `${resolvedSchema}.${table}`;
  const catalogTable = ctx.catalog.tables.find((t) =>
    namesEqual(t.name, qualified, ctx.catalog.caseSensitive),
  );
  if (!catalogTable) {
    throw new GateReject('unknown_table', `Table \`${userTyped}\` is not available`);
  }

  ctx.tables.add(catalogTable.name);
  const columns: ProjectedColumn[] = catalogTable.columns.map((c) => {
    const qualified = `${catalogTable.name}.${c.name}`;
    return {
      name: c.name,
      bases: [qualified],
      masked: c.mask ? qualified : null,
    };
  });

  const extraQualifiers: string[] = [];
  if (!as) {
    extraQualifiers.push(catalogTable.name.split('.')[1] ?? table);
    extraQualifiers.push(catalogTable.name);
  }

  return {
    qualifier: as ?? catalogTable.name.split('.')[1] ?? table,
    extraQualifiers,
    catalogName: catalogTable.name,
    columns,
  };
}

function walkGroupBy(groupby: unknown, ctx: ResolveCtx, scope: Source[]): void {
  if (!groupby) return;
  if (Array.isArray(groupby)) {
    for (const g of groupby) walkExpr(g, ctx, scope, FORBID_MASKED);
    return;
  }
  if (typeof groupby === 'object') {
    const g = groupby as Record<string, unknown>;
    if (Array.isArray(g.columns)) {
      for (const c of g.columns) walkExpr(c, ctx, scope, FORBID_MASKED);
    } else {
      walkExpr(g, ctx, scope, FORBID_MASKED);
    }
  }
}

/**
 * Select-list aliases apply only when the ORDER BY item is itself a bare
 * unqualified column / double-quoted identifier. Deeper uses resolve as columns.
 * Ordinals (`ORDER BY 2`) refer to the select-list position.
 */
function walkOrderBy(
  orderby: unknown,
  ctx: ResolveCtx,
  scope: Source[],
  aliases: Map<string, ProjectedColumn>,
  projected: ProjectedColumn[],
): void {
  if (!Array.isArray(orderby)) return;
  for (const item of orderby) {
    if (!item || typeof item !== 'object') continue;
    const expr = (item as Record<string, unknown>).expr;
    if (isOrderByOrdinal(expr)) {
      const ordinal = Number((expr as Record<string, unknown>).value);
      const hit = projected[ordinal - 1];
      if (hit) {
        if (hit.masked) rejectMasked(hit.masked);
        for (const b of hit.bases) ctx.columns.add(b);
      }
      continue;
    }
    if (isBareOrderByAliasExpr(expr)) {
      const colRaw =
        (expr as Record<string, unknown>).type === 'double_quote_string'
          ? asString((expr as Record<string, unknown>).value)
          : columnNameOf((expr as Record<string, unknown>).column);
      const hit = aliases.get(nameKey(colRaw, ctx.catalog.caseSensitive));
      if (hit) {
        if (hit.masked) rejectMasked(hit.masked);
        for (const b of hit.bases) ctx.columns.add(b);
        continue;
      }
    }
    walkExpr(expr, ctx, scope, FORBID_MASKED);
  }
}

function isOrderByOrdinal(expr: unknown): boolean {
  if (!expr || typeof expr !== 'object') return false;
  const n = expr as Record<string, unknown>;
  if (n.type !== 'number') return false;
  return typeof n.value === 'number' && Number.isInteger(n.value) && n.value >= 1;
}

function isBareOrderByAliasExpr(expr: unknown): boolean {
  if (!expr || typeof expr !== 'object') return false;
  const n = expr as Record<string, unknown>;
  if (n.type === 'double_quote_string') return true;
  if (n.type !== 'column_ref') return false;
  const table = n.table;
  const schema = n.schema;
  const db = n.db;
  return (table == null || table === '') && schema == null && db == null;
}

function walkExpr(node: unknown, ctx: ResolveCtx, scope: Source[], opts: WalkOpts): string[] {
  if (node == null) return [];
  if (Array.isArray(node)) {
    const all: string[] = [];
    for (const n of node) all.push(...walkExpr(n, ctx, scope, opts));
    return all;
  }
  if (typeof node !== 'object') return [];
  const n = node as Record<string, unknown>;
  const type = typeof n.type === 'string' ? n.type : null;

  // Subquery wrapper from node-sql-parser: { tableList, columnList, ast }
  if (n.ast && typeof n.ast === 'object' && type !== 'select') {
    const inner = n.ast as Record<string, unknown>;
    if (inner.type === 'select') {
      return walkSubquerySelect(inner, ctx, scope, opts);
    }
    const innerType = typeof inner.type === 'string' ? inner.type : 'unknown';
    throw new GateReject('blocked_construct', `Unsupported construct \`${innerType}\``);
  }

  if (type === null) {
    // Untyped containers (TOP, partition wrappers): walk children only.
    return walkUntypedContainer(n, ctx, scope, opts);
  }

  if (!KNOWN_EXPR_TYPES.has(type)) {
    throw new GateReject('blocked_construct', `Unsupported construct \`${type}\``);
  }

  if (type === 'select') {
    return walkSubquerySelect(n, ctx, scope, opts);
  }

  if (LITERAL_TYPES.has(type)) {
    return [];
  }

  if (type === 'column_ref') {
    return resolveColumnRef(n, ctx, scope, opts).bases;
  }

  if (type === 'double_quote_string') {
    // QUOTED_IDENTIFIER ON: double-quoted strings are identifiers.
    return resolveColumnRef(
      { type: 'column_ref', table: null, column: asString(n.value) },
      ctx,
      scope,
      opts,
    ).bases;
  }

  if (type === 'function' || type === 'aggr_func') {
    return walkFunction(n, ctx, scope, opts);
  }

  if (type === 'cast') {
    return walkExpr(n.expr, ctx, scope, opts);
  }

  if (type === 'case' || type === 'when' || type === 'else') {
    const bases: string[] = [];
    bases.push(...walkExpr(n.expr, ctx, scope, opts));
    bases.push(...walkExpr(n.cond, ctx, scope, opts));
    bases.push(...walkExpr(n.result, ctx, scope, opts));
    if (Array.isArray(n.args)) {
      for (const arm of n.args) {
        bases.push(...walkExpr(arm, ctx, scope, opts));
      }
    }
    return bases;
  }

  if (type === 'binary_expr' || type === 'unary_expr') {
    return [
      ...walkExpr(n.left, ctx, scope, opts),
      ...walkExpr(n.right, ctx, scope, opts),
      ...walkExpr(n.expr, ctx, scope, opts),
    ];
  }

  if (type === 'expr_list') {
    return walkExpr(n.value, ctx, scope, opts);
  }

  if (type === 'window') {
    return [
      ...walkExpr(n.as_window_specification, ctx, scope, opts),
      ...walkExpr(n.window_specification, ctx, scope, opts),
      ...walkExpr(n.partitionby, ctx, scope, opts),
      ...walkExpr(n.orderby, ctx, scope, opts),
    ];
  }

  // ORDER BY direction nodes inside OVER (…)
  if (type === 'ASC' || type === 'DESC') {
    return walkExpr(n.expr, ctx, scope, opts);
  }

  throw new GateReject('blocked_construct', `Unsupported construct \`${type}\``);
}

/** Subqueries in expressions (EXISTS/IN/comparisons) may not project masked columns. */
function walkSubquerySelect(
  inner: Record<string, unknown>,
  ctx: ResolveCtx,
  scope: Source[],
  opts: WalkOpts,
): string[] {
  const projected = checkSelect(inner, ctx, scope);
  if (opts.forbidMasked) {
    const masked = projected.find((p) => p.masked);
    if (masked?.masked) rejectMasked(masked.masked);
  }
  return flattenBases(projected);
}

function walkUntypedContainer(
  n: Record<string, unknown>,
  ctx: ResolveCtx,
  scope: Source[],
  opts: WalkOpts,
): string[] {
  const bases: string[] = [];
  for (const [key, value] of Object.entries(n)) {
    if (
      key === 'type' ||
      key === 'operator' ||
      key === 'join' ||
      key === 'as' ||
      key === 'tableList' ||
      key === 'columnList'
    ) {
      continue;
    }
    if (key === 'table_hint') {
      throw new GateReject('blocked_construct', 'Table hints (`WITH (...)`) are not allowed');
    }
    bases.push(...walkExpr(value, ctx, scope, opts));
  }
  return bases;
}

function walkFunction(
  n: Record<string, unknown>,
  ctx: ResolveCtx,
  scope: Source[],
  opts: WalkOpts,
): string[] {
  const fname = functionName(n).toUpperCase();
  if (!STRUCTURAL_FUNCTIONS.has(fname)) {
    checkFunction(n, false);
  }
  const bases: string[] = [];
  const args = n.args;
  if (args && typeof args === 'object') {
    const argObj = args as Record<string, unknown>;
    if (argObj.type === 'star' || (argObj.expr && isStarValue(argObj.expr))) {
      // COUNT(*) — not a projection star
      return bases;
    }
    const list = Array.isArray(argObj.value) ? argObj.value : argObj.expr ? [argObj.expr] : [];
    list.forEach((arg, index) => {
      if (index === 0 && DATEPART_FUNCTIONS.has(fname)) {
        if (isBareUnqualifiedIdent(arg)) return;
        throw new GateReject(
          'blocked_construct',
          `Function \`${fname}\` first argument must be a date part keyword`,
        );
      }
      if (index === 0 && TYPE_FIRST_ARG_FUNCTIONS.has(fname)) {
        if (isDataTypeNode(arg)) return;
        throw new GateReject(
          'blocked_construct',
          `Function \`${fname}\` first argument must be a data type`,
        );
      }
      bases.push(...walkExpr(arg, ctx, scope, opts));
    });
  }
  if (n.over) walkExpr(n.over, ctx, scope, opts);
  if (n.within_group) walkExpr(n.within_group, ctx, scope, opts);
  return bases;
}

function isBareUnqualifiedIdent(arg: unknown): boolean {
  if (!arg || typeof arg !== 'object') return false;
  const n = arg as Record<string, unknown>;
  if (n.type !== 'column_ref') return false;
  const col = columnNameOf(n.column ?? n);
  // Parameters and @-names are values/variables, not date-part keywords.
  if (col.includes('@')) return false;
  return (n.table == null || n.table === '') && n.schema == null && n.db == null;
}

function isDataTypeNode(arg: unknown): boolean {
  if (!arg || typeof arg !== 'object') return false;
  const n = arg as Record<string, unknown>;
  if (typeof n.dataType === 'string') return true;
  if (Array.isArray(arg)) {
    return arg.some((item) => item && typeof item === 'object' && 'dataType' in item);
  }
  // CONVERT(int, …) — type name as bare identifier
  if (isBareUnqualifiedIdent(n)) return true;
  // CONVERT(varchar(10), …) — type as a function that is not an allowed builtin
  if (n.type === 'function') {
    const name = functionName(n).toUpperCase();
    return !ALLOWED_FUNCTIONS.has(name) && !STRUCTURAL_FUNCTIONS.has(name);
  }
  return false;
}

function checkFunction(n: Record<string, unknown>, inFrom: boolean): void {
  const { name, schemaQualified } = functionNameParts(n);
  const upper = name.toUpperCase();

  if (
    inFrom ||
    BLOCKED_TABLE_FUNCTIONS.has(upper) ||
    schemaQualified ||
    !ALLOWED_FUNCTIONS.has(upper)
  ) {
    throw new GateReject('blocked_construct', `Function \`${name}\` is not allowed`);
  }
}

interface ResolvedColumn {
  bases: string[];
  masked: string | null;
}

function resolveColumnRef(
  n: Record<string, unknown>,
  ctx: ResolveCtx,
  scope: Source[],
  opts: WalkOpts,
): ResolvedColumn {
  const colRaw = columnNameOf(n.column ?? n);
  if (colRaw === '*') {
    // Should be handled by select list; COUNT(*) uses type star
    return { bases: [], masked: null };
  }

  const tableQual = n.table != null && n.table !== '' ? asString(n.table) : null;
  const schemaQual = n.schema != null && n.schema !== '' ? asString(n.schema) : null;
  const dbQual = n.db != null && n.db !== '' ? asString(n.db) : null;

  if (tableQual?.includes('@') || schemaQual?.includes('@') || dbQual?.includes('@')) {
    rejectParamMisuse('a parameter cannot be used as a qualifier');
  }
  if (colRaw.includes('@')) {
    const param = paramNameOfColumnRef(n, ctx.declaredParams);
    if (param !== null) {
      ctx.usedParams.add(param);
      return { bases: [], masked: null };
    }
    rejectParamMisuse(`\`${colRaw}\` is not a declared parameter value`);
  }

  if (tableQual || schemaQual) {
    const qualifier = schemaQual ? `${schemaQual}.${tableQual ?? ''}` : (tableQual ?? '');
    const matches = scope.filter((s) => sourceMatchesQualifier(s, qualifier, ctx.catalog));
    if (matches.length === 0) {
      throw new GateReject(
        'unknown_column',
        `Column \`${formatUserColumn(dbQual, schemaQual, tableQual, colRaw)}\` is not available`,
      );
    }
    return pickColumnFromSources(matches, colRaw, ctx, schemaQual, tableQual, opts);
  }

  // Unqualified
  if (scope.length === 0) {
    throw new GateReject('unknown_column', `no table in scope for column \`${colRaw}\``);
  }
  if (scope.length > 1) {
    throw new GateReject(
      'ambiguous_column',
      `Column \`${colRaw}\` is ambiguous. Qualify \`${colRaw}\` with its table alias, such as \`h.${colRaw}\`.`,
    );
  }
  return pickColumnFromSources(scope, colRaw, ctx, null, null, opts);
}

function pickColumnFromSources(
  sources: Source[],
  colRaw: string,
  ctx: ResolveCtx,
  schemaQual: string | null,
  tableQual: string | null,
  opts: WalkOpts,
): ResolvedColumn {
  for (const src of sources) {
    const col = src.columns.find((c) => namesEqual(c.name, colRaw, ctx.catalog.caseSensitive));
    if (col) {
      if (opts.forbidMasked && col.masked) rejectMasked(col.masked);
      for (const b of col.bases) ctx.columns.add(b);
      return { bases: col.bases, masked: col.masked };
    }
  }
  const tableLabel =
    sources[0]?.catalogName ??
    (schemaQual && tableQual
      ? `${schemaQual}.${tableQual}`
      : (tableQual ?? sources[0]?.qualifier ?? 'table'));
  throw new GateReject(
    'unknown_column',
    `Column \`${colRaw}\` is not available on \`${tableLabel}\``,
  );
}

function sourceMatchesQualifier(src: Source, qualifier: string, catalog: Catalog): boolean {
  if (namesEqual(src.qualifier, qualifier, catalog.caseSensitive)) return true;
  return src.extraQualifiers.some((q) => namesEqual(q, qualifier, catalog.caseSensitive));
}

function assertNoInto(node: Record<string, unknown>): void {
  const into = node.into;
  if (!into || typeof into !== 'object') return;
  const i = into as Record<string, unknown>;
  if (i.expr != null || i.type === 'into') {
    throw new GateReject('blocked_construct', 'SELECT INTO is not allowed');
  }
}

function assertNoForClause(node: Record<string, unknown>): void {
  const forClause = node.for;
  if (!forClause) return;
  if (typeof forClause === 'object') {
    const f = forClause as Record<string, unknown>;
    const type = typeof f.type === 'string' ? f.type.toUpperCase() : '';
    if (type.includes('JSON')) {
      throw new GateReject('blocked_construct', 'FOR JSON is not allowed');
    }
    if (type.includes('XML')) {
      throw new GateReject('blocked_construct', 'FOR XML is not allowed');
    }
    const text = JSON.stringify(f).toUpperCase();
    if (text.includes('UPDATE')) {
      throw new GateReject('blocked_construct', 'FOR UPDATE is not allowed');
    }
  }
}

function isStarColumn(expr: Record<string, unknown>): boolean {
  return expr.type === 'column_ref' && (expr.column === '*' || columnNameOf(expr.column) === '*');
}

function isStarValue(expr: unknown): boolean {
  if (!expr || typeof expr !== 'object') return false;
  const e = expr as Record<string, unknown>;
  return e.type === 'star' || e.value === '*';
}

function asString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value == null) return '';
  return '';
}

function columnNameOf(column: unknown): string {
  if (typeof column === 'string') return stripIdent(column);
  if (column && typeof column === 'object') {
    const c = column as Record<string, unknown>;
    if (typeof c.column === 'string') return stripIdent(c.column);
    if (c.expr && typeof c.expr === 'object') {
      const e = c.expr as Record<string, unknown>;
      if (typeof e.value === 'string') return stripIdent(e.value);
    }
    if (typeof c.value === 'string') return stripIdent(c.value);
  }
  return asString(column);
}

function aliasName(as: unknown): string | null {
  if (as == null) return null;
  if (typeof as === 'string') return stripIdent(as);
  if (typeof as === 'object') {
    const a = as as Record<string, unknown>;
    if (typeof a.value === 'string') return stripIdent(a.value);
    if (typeof a.name === 'string') return stripIdent(a.name);
  }
  return null;
}

function cteName(name: unknown): string {
  if (typeof name === 'string') return stripIdent(name);
  if (name && typeof name === 'object') {
    const n = name as Record<string, unknown>;
    if (typeof n.value === 'string') return stripIdent(n.value);
  }
  throw new GateReject('parse_error', 'Could not read CTE name');
}

function stripIdent(id: string): string {
  if (id.startsWith('[') && id.endsWith(']')) return id.slice(1, -1).replaceAll(']]', ']');
  if (id.startsWith('"') && id.endsWith('"')) return id.slice(1, -1).replaceAll('""', '"');
  return id;
}

function functionName(n: Record<string, unknown>): string {
  return functionNameParts(n).name;
}

function functionNameParts(n: Record<string, unknown>): {
  name: string;
  schemaQualified: boolean;
} {
  const raw = n.name;
  if (typeof raw === 'string') return { name: raw, schemaQualified: false };
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const schemaQualified = obj.schema != null;
    if (Array.isArray(obj.name)) {
      const parts = obj.name
        .map((p) => {
          if (typeof p === 'string') return p;
          if (p && typeof p === 'object' && 'value' in p) {
            return asString((p as { value: unknown }).value);
          }
          return '';
        })
        .filter(Boolean);
      return { name: parts.join('.') || 'unknown', schemaQualified };
    }
    if (typeof obj.name === 'string') return { name: obj.name, schemaQualified };
  }
  return { name: 'unknown', schemaQualified: false };
}

function defaultOutputName(expr: Record<string, unknown>): string {
  if (expr.type === 'column_ref') {
    const col = columnNameOf(expr.column);
    // Bare `@name` as a select item still needs a stable output label.
    return col.startsWith('@') ? col.slice(1) || 'col' : col;
  }
  if (expr.type === 'double_quote_string') return asString(expr.value);
  return 'col';
}

function flattenBases(cols: ProjectedColumn[]): string[] {
  return cols.flatMap((c) => c.bases);
}

function formatParts(database: string | null, schema: string | null, table: string): string {
  return [database, schema, table].filter((p) => p != null && p !== '').join('.');
}

function formatUserColumn(
  db: string | null,
  schema: string | null,
  table: string | null,
  column: string,
): string {
  return [db, schema, table, column].filter((p) => p != null && p !== '').join('.');
}

function nameKey(name: string, caseSensitive: boolean): string {
  return caseSensitive ? name : name.toLowerCase();
}
