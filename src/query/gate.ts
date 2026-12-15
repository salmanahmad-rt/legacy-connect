import ParserModule from 'node-sql-parser';
import { namesEqual } from '../schema/names.js';
import type { Catalog } from '../schema/types.js';
import {
  ALLOWED_FUNCTIONS,
  BLOCKED_TABLE_FUNCTIONS,
  DATEPART_FUNCTIONS,
  TYPE_FIRST_ARG_FUNCTIONS,
} from './functions.js';
import { lexicalPrecheck } from './lex.js';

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
  | 'ambiguous_column';

export type GateResult =
  | { ok: true; tables: string[]; columns: string[] }
  | { ok: false; code: RejectCode; message: string };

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
}

function parseError(): GateResult {
  return {
    ok: false,
    code: 'parse_error',
    message: 'Could not parse the SQL as a single SELECT statement',
  };
}

export function checkQuery(sql: string, catalog: Catalog): GateResult {
  try {
    const lex = lexicalPrecheck(sql);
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
    };

    checkSelect(stmt, ctx, []);

    return {
      ok: true,
      tables: [...ctx.tables].sort(),
      columns: [...ctx.columns].sort(),
    };
  } catch (error) {
    if (error instanceof GateReject) {
      return { ok: false, code: error.code, message: error.message };
    }
    return parseError();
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
          const base = projected[i] ?? { name: n, bases: [] };
          return { name: n, bases: base.bases };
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
      const bases = walkExpr(expr, ctx, scope);
      const name = alias ?? (expr ? defaultOutputName(expr) : 'col');
      const proj = { name, bases };
      projected.push(proj);
      if (alias) {
        selectAliases.set(nameKey(alias, ctx.catalog.caseSensitive), proj);
      }
    }
  }

  walkExpr(node.where, ctx, scope);
  walkGroupBy(node.groupby, ctx, scope);
  walkExpr(node.having, ctx, scope);
  walkOrderBy(node.orderby, ctx, scope, selectAliases);
  walkExpr(node.limit, ctx, scope);
  walkExpr(node.top, ctx, scope);

  // UNION / set ops
  if (node._next && typeof node._next === 'object') {
    if (!node.set_op) {
      throw new GateReject('multiple_statements', 'Only one statement is allowed');
    }
    checkSelect(node._next as Record<string, unknown>, ctx, enclosing);
  }

  return projected;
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
        const src: Source = { qualifier: as, extraQualifiers: [], columns: [] };
        if (f.on) walkExpr(f.on, ctx, [...enclosing, ...sources, src]);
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
        const src: Source = { qualifier: as, extraQualifiers: [], columns: projected };
        if (f.on) walkExpr(f.on, ctx, [...enclosing, ...sources, src]);
        sources.push(src);
        continue;
      }
      throw new GateReject('blocked_construct', 'Unsupported FROM item');
    }
    const src = resolveTableRef(f, ctx);
    if (f.on) walkExpr(f.on, ctx, [...enclosing, ...sources, src]);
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
  const columns: ProjectedColumn[] = catalogTable.columns.map((c) => ({
    name: c.name,
    bases: [`${catalogTable.name}.${c.name}`],
  }));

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
    for (const g of groupby) walkExpr(g, ctx, scope);
    return;
  }
  if (typeof groupby === 'object') {
    const g = groupby as Record<string, unknown>;
    if (Array.isArray(g.columns)) {
      for (const c of g.columns) walkExpr(c, ctx, scope);
    } else {
      walkExpr(g, ctx, scope);
    }
  }
}

/**
 * Select-list aliases apply only when the ORDER BY item is itself a bare
 * unqualified column / double-quoted identifier. Deeper uses resolve as columns.
 */
function walkOrderBy(
  orderby: unknown,
  ctx: ResolveCtx,
  scope: Source[],
  aliases: Map<string, ProjectedColumn>,
): void {
  if (!Array.isArray(orderby)) return;
  for (const item of orderby) {
    if (!item || typeof item !== 'object') continue;
    const expr = (item as Record<string, unknown>).expr;
    if (isBareOrderByAliasExpr(expr)) {
      const colRaw =
        (expr as Record<string, unknown>).type === 'double_quote_string'
          ? asString((expr as Record<string, unknown>).value)
          : columnNameOf((expr as Record<string, unknown>).column);
      const hit = aliases.get(nameKey(colRaw, ctx.catalog.caseSensitive));
      if (hit) {
        for (const b of hit.bases) ctx.columns.add(b);
        continue;
      }
    }
    walkExpr(expr, ctx, scope);
  }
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

function walkExpr(node: unknown, ctx: ResolveCtx, scope: Source[]): string[] {
  if (node == null) return [];
  if (Array.isArray(node)) {
    const all: string[] = [];
    for (const n of node) all.push(...walkExpr(n, ctx, scope));
    return all;
  }
  if (typeof node !== 'object') return [];
  const n = node as Record<string, unknown>;
  const type = typeof n.type === 'string' ? n.type : null;

  // Subquery wrapper from node-sql-parser: { tableList, columnList, ast }
  if (n.ast && typeof n.ast === 'object' && type !== 'select') {
    const inner = n.ast as Record<string, unknown>;
    if (inner.type === 'select') {
      return flattenBases(checkSelect(inner, ctx, scope));
    }
    const innerType = typeof inner.type === 'string' ? inner.type : 'unknown';
    throw new GateReject('blocked_construct', `Unsupported construct \`${innerType}\``);
  }

  if (type === null) {
    // Untyped containers (TOP, partition wrappers): walk children only.
    return walkUntypedContainer(n, ctx, scope);
  }

  if (!KNOWN_EXPR_TYPES.has(type)) {
    throw new GateReject('blocked_construct', `Unsupported construct \`${type}\``);
  }

  if (type === 'select') {
    return flattenBases(checkSelect(n, ctx, scope));
  }

  if (LITERAL_TYPES.has(type)) {
    return [];
  }

  if (type === 'column_ref') {
    return resolveColumnRef(n, ctx, scope);
  }

  if (type === 'double_quote_string') {
    // QUOTED_IDENTIFIER ON: double-quoted strings are identifiers.
    return resolveColumnRef(
      { type: 'column_ref', table: null, column: asString(n.value) },
      ctx,
      scope,
    );
  }

  if (type === 'function' || type === 'aggr_func') {
    return walkFunction(n, ctx, scope);
  }

  if (type === 'cast') {
    return walkExpr(n.expr, ctx, scope);
  }

  if (type === 'case' || type === 'when' || type === 'else') {
    const bases: string[] = [];
    bases.push(...walkExpr(n.expr, ctx, scope));
    bases.push(...walkExpr(n.cond, ctx, scope));
    bases.push(...walkExpr(n.result, ctx, scope));
    if (Array.isArray(n.args)) {
      for (const arm of n.args) {
        bases.push(...walkExpr(arm, ctx, scope));
      }
    }
    return bases;
  }

  if (type === 'binary_expr' || type === 'unary_expr') {
    return [
      ...walkExpr(n.left, ctx, scope),
      ...walkExpr(n.right, ctx, scope),
      ...walkExpr(n.expr, ctx, scope),
    ];
  }

  if (type === 'expr_list') {
    return walkExpr(n.value, ctx, scope);
  }

  if (type === 'window') {
    return [
      ...walkExpr(n.as_window_specification, ctx, scope),
      ...walkExpr(n.window_specification, ctx, scope),
      ...walkExpr(n.partitionby, ctx, scope),
      ...walkExpr(n.orderby, ctx, scope),
    ];
  }

  // ORDER BY direction nodes inside OVER (…)
  if (type === 'ASC' || type === 'DESC') {
    return walkExpr(n.expr, ctx, scope);
  }

  throw new GateReject('blocked_construct', `Unsupported construct \`${type}\``);
}

function walkUntypedContainer(
  n: Record<string, unknown>,
  ctx: ResolveCtx,
  scope: Source[],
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
    bases.push(...walkExpr(value, ctx, scope));
  }
  return bases;
}

function walkFunction(n: Record<string, unknown>, ctx: ResolveCtx, scope: Source[]): string[] {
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
      bases.push(...walkExpr(arg, ctx, scope));
    });
  }
  if (n.over) walkExpr(n.over, ctx, scope);
  if (n.within_group) walkExpr(n.within_group, ctx, scope);
  return bases;
}

function isBareUnqualifiedIdent(arg: unknown): boolean {
  if (!arg || typeof arg !== 'object') return false;
  const n = arg as Record<string, unknown>;
  if (n.type !== 'column_ref') return false;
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

function resolveColumnRef(n: Record<string, unknown>, ctx: ResolveCtx, scope: Source[]): string[] {
  const colRaw = columnNameOf(n.column ?? n);
  if (colRaw === '*') {
    // Should be handled by select list; COUNT(*) uses type star
    return [];
  }

  const tableQual = n.table != null && n.table !== '' ? asString(n.table) : null;
  const schemaQual = n.schema != null && n.schema !== '' ? asString(n.schema) : null;
  const dbQual = n.db != null && n.db !== '' ? asString(n.db) : null;

  if (tableQual || schemaQual) {
    const qualifier = schemaQual ? `${schemaQual}.${tableQual ?? ''}` : (tableQual ?? '');
    const matches = scope.filter((s) => sourceMatchesQualifier(s, qualifier, ctx.catalog));
    if (matches.length === 0) {
      throw new GateReject(
        'unknown_column',
        `Column \`${formatUserColumn(dbQual, schemaQual, tableQual, colRaw)}\` is not available`,
      );
    }
    return pickColumnFromSources(matches, colRaw, ctx, schemaQual, tableQual);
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
  return pickColumnFromSources(scope, colRaw, ctx, null, null);
}

function pickColumnFromSources(
  sources: Source[],
  colRaw: string,
  ctx: ResolveCtx,
  schemaQual: string | null,
  tableQual: string | null,
): string[] {
  for (const src of sources) {
    const col = src.columns.find((c) => namesEqual(c.name, colRaw, ctx.catalog.caseSensitive));
    if (col) {
      for (const b of col.bases) ctx.columns.add(b);
      return col.bases;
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
  if (expr.type === 'column_ref') return columnNameOf(expr.column);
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
