import { ConfigError, type ColumnMask, type Config } from '../config.js';
import { caseSensitiveFromCollation, namesEqual } from './names.js';
import type {
  Catalog,
  CatalogColumn,
  CatalogRelationship,
  CatalogTable,
  DbSchema,
  DbTable,
  MaskType,
} from './types.js';

function splitTableName(qualified: string): { schema: string; name: string } {
  const dot = qualified.lastIndexOf('.');
  if (dot <= 0 || dot === qualified.length - 1) {
    return { schema: 'dbo', name: qualified };
  }
  return { schema: qualified.slice(0, dot), name: qualified.slice(dot + 1) };
}

function tableMapKey(schema: string, name: string, caseSensitive: boolean): string {
  const key = `${schema}.${name}`;
  return caseSensitive ? key : key.toLowerCase();
}

function findMatchingTables(
  schema: DbSchema,
  qualified: string,
  caseSensitive: boolean,
): DbTable[] {
  const { schema: sch, name } = splitTableName(qualified);
  return schema.tables.filter(
    (t) => namesEqual(t.schema, sch, caseSensitive) && namesEqual(t.name, name, caseSensitive),
  );
}

function findColumn(table: DbTable, name: string, caseSensitive: boolean) {
  return table.columns.find((c) => namesEqual(c.name, name, caseSensitive));
}

function glossaryLookup(
  glossary: Record<string, string>,
  qualified: string,
  caseSensitive: boolean,
): string | undefined {
  for (const [key, value] of Object.entries(glossary)) {
    if (namesEqual(key, qualified, caseSensitive)) return value;
  }
  return undefined;
}

function resolveVisibleColumns(
  config: Config,
  dbTable: DbTable,
  exposeIndex: number,
  caseSensitive: boolean,
): { columns: CatalogColumn[]; masks: Map<string, ColumnMask>; hidden: Set<string> } {
  const entry = config.expose[exposeIndex];
  if (!entry) throw new ConfigError(`expose[${String(exposeIndex)}] is missing`);

  const hiddenNames = entry.hide ?? [];
  const hidden = new Set(hiddenNames.map((h) => (caseSensitive ? h : h.toLowerCase())));
  const masks = new Map<string, ColumnMask>();
  if (entry.mask) {
    for (const [col, kind] of Object.entries(entry.mask)) {
      masks.set(caseSensitive ? col : col.toLowerCase(), kind);
    }
  }

  for (const hideName of hiddenNames) {
    if (!findColumn(dbTable, hideName, caseSensitive)) {
      throw new ConfigError(
        `expose[${String(exposeIndex)}].hide: column \`${hideName}\` does not exist on \`${dbTable.schema}.${dbTable.name}\``,
      );
    }
  }
  for (const maskName of Object.keys(entry.mask ?? {})) {
    if (!findColumn(dbTable, maskName, caseSensitive)) {
      throw new ConfigError(
        `expose[${String(exposeIndex)}].mask.${maskName}: column \`${maskName}\` does not exist on \`${dbTable.schema}.${dbTable.name}\``,
      );
    }
  }

  let selected: typeof dbTable.columns;
  if (entry.columns === '*') {
    selected = dbTable.columns.filter((c) => {
      const key = caseSensitive ? c.name : c.name.toLowerCase();
      return !hidden.has(key);
    });
  } else {
    selected = [];
    for (const name of entry.columns) {
      const col = findColumn(dbTable, name, caseSensitive);
      if (!col) {
        throw new ConfigError(
          `expose[${String(exposeIndex)}].columns: column \`${name}\` does not exist on \`${dbTable.schema}.${dbTable.name}\``,
        );
      }
      selected.push(col);
    }
    const order = new Map(
      dbTable.columns.map((c, i) => [caseSensitive ? c.name : c.name.toLowerCase(), i]),
    );
    selected.sort(
      (a, b) =>
        (order.get(caseSensitive ? a.name : a.name.toLowerCase()) ?? 0) -
        (order.get(caseSensitive ? b.name : b.name.toLowerCase()) ?? 0),
    );
  }

  if (!caseSensitive) {
    const byLower = new Map<string, string>();
    for (const col of selected) {
      const key = col.name.toLowerCase();
      const prev = byLower.get(key);
      if (prev !== undefined) {
        throw new ConfigError(
          `Columns \`${prev}\` and \`${col.name}\` on \`${dbTable.schema}.${dbTable.name}\` differ only by case`,
        );
      }
      byLower.set(key, col.name);
    }
  }

  const pk = new Set(dbTable.primaryKey.map((c) => (caseSensitive ? c : c.toLowerCase())));
  const columns: CatalogColumn[] = selected.map((col) => {
    const qualified = `${dbTable.schema}.${dbTable.name}.${col.name}`;
    const description = glossaryLookup(config.glossary, qualified, caseSensitive);
    const maskKey = caseSensitive ? col.name : col.name.toLowerCase();
    const mask = masks.get(maskKey);
    const out: CatalogColumn = {
      name: col.name,
      dataType: col.dataType,
      nullable: col.nullable,
      primaryKey: pk.has(maskKey),
    };
    if (mask) {
      const kind: MaskType = mask.type;
      out.mask = kind;
      if (mask.type === 'pattern') {
        out.maskKeepFirst = mask.keepFirst;
        out.maskKeepLast = mask.keepLast;
      }
    }
    if (description) out.description = description;
    return out;
  });

  return { columns, masks, hidden };
}

export function buildCatalog(config: Config, schema: DbSchema): Catalog {
  const caseSensitive = caseSensitiveFromCollation(schema.database.collation);
  const byKey = new Map<string, { table: CatalogTable; visible: Set<string>; db: DbTable }>();

  for (let i = 0; i < config.expose.length; i++) {
    const entry = config.expose[i];
    if (!entry) continue;
    const matches = findMatchingTables(schema, entry.table, caseSensitive);
    if (matches.length === 0) {
      throw new ConfigError(
        `expose[${String(i)}].table: table \`${entry.table}\` was not found in the database`,
      );
    }
    if (matches.length > 1) {
      const first = matches[0];
      const second = matches[1];
      if (!first || !second) {
        throw new ConfigError(
          `expose[${String(i)}].table: \`${entry.table}\` matches multiple tables that differ only by case`,
        );
      }
      const a = `${first.schema}.${first.name}`;
      const b = `${second.schema}.${second.name}`;
      throw new ConfigError(
        `expose[${String(i)}].table: \`${entry.table}\` matches both \`${a}\` and \`${b}\`, which differ only by case`,
      );
    }
    const dbTable = matches[0];
    if (!dbTable) {
      throw new ConfigError(
        `expose[${String(i)}].table: table \`${entry.table}\` was not found in the database`,
      );
    }

    const { columns, masks, hidden } = resolveVisibleColumns(config, dbTable, i, caseSensitive);
    const visible = new Set(columns.map((c) => (caseSensitive ? c.name : c.name.toLowerCase())));

    for (const maskName of masks.keys()) {
      if (hidden.has(maskName) || !visible.has(maskName)) {
        const original =
          Object.keys(entry.mask ?? {}).find((k) => namesEqual(k, maskName, caseSensitive)) ??
          maskName;
        throw new ConfigError(
          `expose[${String(i)}].mask.${original}: column \`${original}\` is hidden and cannot be masked`,
        );
      }
    }

    const qualifiedName = `${dbTable.schema}.${dbTable.name}`;
    const description = glossaryLookup(config.glossary, qualifiedName, caseSensitive);
    const catalogTable: CatalogTable = {
      name: qualifiedName,
      approxRowCount: dbTable.approxRowCount,
      columns,
      relationships: [],
    };
    if (description) catalogTable.description = description;

    byKey.set(tableMapKey(dbTable.schema, dbTable.name, caseSensitive), {
      table: catalogTable,
      visible,
      db: dbTable,
    });
  }

  for (const key of Object.keys(config.glossary)) {
    const parts = key.split('.');
    if (parts.length !== 3) continue;
    const tableQualified = `${parts[0] ?? ''}.${parts[1] ?? ''}`;
    const column = parts[2] ?? '';
    const entry = byKey.get(tableMapKey(parts[0] ?? '', parts[1] ?? '', caseSensitive));
    // Also try case-insensitive key lookup via scan when the glossary key casing differs.
    const resolved =
      entry ??
      [...byKey.values()].find((e) => namesEqual(e.table.name, tableQualified, caseSensitive));
    if (!resolved) {
      throw new ConfigError(`glossary.${key}: table \`${tableQualified}\` is not exposed`);
    }
    const colKey = caseSensitive ? column : column.toLowerCase();
    if (!resolved.visible.has(colKey)) {
      throw new ConfigError(
        `glossary.${key}: column \`${column}\` is not visible on \`${resolved.table.name}\``,
      );
    }
  }

  for (const { table, visible, db } of byKey.values()) {
    const relationships: CatalogRelationship[] = [];

    for (const fk of db.foreignKeys) {
      const other =
        byKey.get(caseSensitive ? fk.referencedTable : fk.referencedTable.toLowerCase()) ??
        [...byKey.values()].find((e) =>
          namesEqual(e.table.name, fk.referencedTable, caseSensitive),
        );
      if (!other) continue;
      const localOk = fk.columns.every((c) => visible.has(caseSensitive ? c : c.toLowerCase()));
      const otherOk = fk.referencedColumns.every((c) =>
        other.visible.has(caseSensitive ? c : c.toLowerCase()),
      );
      if (!localOk || !otherOk) continue;

      const localCols = fk.columns.map(
        (c) => db.columns.find((col) => namesEqual(col.name, c, caseSensitive))?.name ?? c,
      );
      const otherCols = fk.referencedColumns.map(
        (c) => other.db.columns.find((col) => namesEqual(col.name, c, caseSensitive))?.name ?? c,
      );

      relationships.push({
        direction: 'outgoing',
        columns: localCols,
        otherTable: other.table.name,
        otherColumns: otherCols,
      });
      other.table.relationships.push({
        direction: 'incoming',
        columns: otherCols,
        otherTable: table.name,
        otherColumns: localCols,
      });
    }

    table.relationships.push(...relationships);
  }

  const tables = [...byKey.values()].map((e) => e.table);
  tables.sort((a, b) => a.name.localeCompare(b.name));
  return {
    database: schema.database.name,
    defaultSchema: schema.database.defaultSchema,
    caseSensitive,
    tables,
  };
}

export function findCatalogTable(catalog: Catalog, name: string): CatalogTable | undefined {
  return catalog.tables.find((t) => namesEqual(t.name, name, catalog.caseSensitive));
}
