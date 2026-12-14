import { ConfigError, type Config, type MaskType } from '../config.js';
import type {
  Catalog,
  CatalogColumn,
  CatalogRelationship,
  CatalogTable,
  DbSchema,
  DbTable,
} from './types.js';

function tableKey(schema: string, name: string): string {
  return `${schema}.${name}`.toLowerCase();
}

function findTable(schema: DbSchema, qualified: string): DbTable | undefined {
  const want = qualified.toLowerCase();
  return schema.tables.find((t) => tableKey(t.schema, t.name) === want);
}

function findColumn(table: DbTable, name: string) {
  const want = name.toLowerCase();
  return table.columns.find((c) => c.name.toLowerCase() === want);
}

function glossaryLookup(glossary: Record<string, string>, qualified: string): string | undefined {
  const want = qualified.toLowerCase();
  for (const [key, value] of Object.entries(glossary)) {
    if (key.toLowerCase() === want) return value;
  }
  return undefined;
}

function resolveVisibleColumns(
  config: Config,
  dbTable: DbTable,
  exposeIndex: number,
): { columns: CatalogColumn[]; masks: Map<string, MaskType>; hidden: Set<string> } {
  const entry = config.expose[exposeIndex];
  if (!entry) throw new ConfigError(`expose[${String(exposeIndex)}] is missing`);

  const hidden = new Set((entry.hide ?? []).map((h) => h.toLowerCase()));
  const masks = new Map<string, MaskType>();
  if (entry.mask) {
    for (const [col, kind] of Object.entries(entry.mask)) {
      masks.set(col.toLowerCase(), kind);
    }
  }

  // Fail closed: every hide and mask name must exist on the table.
  for (const hideName of entry.hide ?? []) {
    if (!findColumn(dbTable, hideName)) {
      throw new ConfigError(
        `expose[${String(exposeIndex)}].hide: column \`${hideName}\` does not exist on \`${dbTable.schema}.${dbTable.name}\``,
      );
    }
  }
  for (const maskName of Object.keys(entry.mask ?? {})) {
    if (!findColumn(dbTable, maskName)) {
      throw new ConfigError(
        `expose[${String(exposeIndex)}].mask.${maskName}: column \`${maskName}\` does not exist on \`${dbTable.schema}.${dbTable.name}\``,
      );
    }
  }

  let selected: typeof dbTable.columns;
  if (entry.columns === '*') {
    selected = dbTable.columns.filter((c) => !hidden.has(c.name.toLowerCase()));
  } else {
    selected = [];
    for (const name of entry.columns) {
      const col = findColumn(dbTable, name);
      if (!col) {
        throw new ConfigError(
          `expose[${String(exposeIndex)}].columns: column \`${name}\` does not exist on \`${dbTable.schema}.${dbTable.name}\``,
        );
      }
      selected.push(col);
    }
    // Keep database order among the listed columns.
    const order = new Map(dbTable.columns.map((c, i) => [c.name.toLowerCase(), i]));
    selected.sort(
      (a, b) => (order.get(a.name.toLowerCase()) ?? 0) - (order.get(b.name.toLowerCase()) ?? 0),
    );
  }

  const pk = new Set(dbTable.primaryKey.map((c) => c.toLowerCase()));
  const columns: CatalogColumn[] = selected.map((col) => {
    const qualified = `${dbTable.schema}.${dbTable.name}.${col.name}`;
    const description = glossaryLookup(config.glossary, qualified);
    const mask = masks.get(col.name.toLowerCase());
    const out: CatalogColumn = {
      name: col.name,
      dataType: col.dataType,
      nullable: col.nullable,
      primaryKey: pk.has(col.name.toLowerCase()),
    };
    if (mask) out.mask = mask;
    if (description) out.description = description;
    return out;
  });

  return { columns, masks, hidden };
}

/**
 * Builds the exposed catalog from config and introspected schema.
 * Fail-closed: missing tables/columns, hide/mask typos, and glossary on
 * hidden columns all throw ConfigError naming the item.
 */
export function buildCatalog(config: Config, schema: DbSchema): Catalog {
  const byLower = new Map<string, { table: CatalogTable; visible: Set<string>; db: DbTable }>();

  for (let i = 0; i < config.expose.length; i++) {
    const entry = config.expose[i];
    if (!entry) continue;
    const dbTable = findTable(schema, entry.table);
    if (!dbTable) {
      throw new ConfigError(
        `expose[${String(i)}].table: table \`${entry.table}\` was not found in the database`,
      );
    }

    const { columns, masks, hidden } = resolveVisibleColumns(config, dbTable, i);
    const visible = new Set(columns.map((c) => c.name.toLowerCase()));

    // Mask or glossary on a hidden column is an error.
    for (const maskName of masks.keys()) {
      if (hidden.has(maskName) || !visible.has(maskName)) {
        const original =
          Object.keys(entry.mask ?? {}).find((k) => k.toLowerCase() === maskName) ?? maskName;
        throw new ConfigError(
          `expose[${String(i)}].mask.${original}: column \`${original}\` is hidden and cannot be masked`,
        );
      }
    }

    const qualifiedName = `${dbTable.schema}.${dbTable.name}`;
    const description = glossaryLookup(config.glossary, qualifiedName);
    const catalogTable: CatalogTable = {
      name: qualifiedName,
      approxRowCount: dbTable.approxRowCount,
      columns,
      relationships: [],
    };
    if (description) catalogTable.description = description;

    byLower.set(tableKey(dbTable.schema, dbTable.name), {
      table: catalogTable,
      visible,
      db: dbTable,
    });
  }

  // Glossary keys that name columns must be visible (covers * + hide).
  for (const key of Object.keys(config.glossary)) {
    const parts = key.split('.');
    if (parts.length !== 3) continue;
    const tableQualified = `${parts[0] ?? ''}.${parts[1] ?? ''}`;
    const column = parts[2] ?? '';
    const entry = byLower.get(tableQualified.toLowerCase());
    if (!entry) {
      throw new ConfigError(`glossary.${key}: table \`${tableQualified}\` is not exposed`);
    }
    if (!entry.visible.has(column.toLowerCase())) {
      throw new ConfigError(
        `glossary.${key}: column \`${column}\` is not visible on \`${entry.table.name}\``,
      );
    }
  }

  // Relationships: both tables exposed and all columns on both sides visible.
  for (const { table, visible, db } of byLower.values()) {
    const relationships: CatalogRelationship[] = [];

    for (const fk of db.foreignKeys) {
      const other = byLower.get(fk.referencedTable.toLowerCase());
      if (!other) continue;
      const localOk = fk.columns.every((c) => visible.has(c.toLowerCase()));
      const otherOk = fk.referencedColumns.every((c) => other.visible.has(c.toLowerCase()));
      if (!localOk || !otherOk) continue;

      const localCols = fk.columns.map(
        (c) => db.columns.find((col) => col.name.toLowerCase() === c.toLowerCase())?.name ?? c,
      );
      const otherCols = fk.referencedColumns.map(
        (c) =>
          other.db.columns.find((col) => col.name.toLowerCase() === c.toLowerCase())?.name ?? c,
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

  const tables = [...byLower.values()].map((e) => e.table);
  tables.sort((a, b) => a.name.localeCompare(b.name));
  return { tables };
}

export function findCatalogTable(catalog: Catalog, name: string): CatalogTable | undefined {
  const want = name.toLowerCase();
  return catalog.tables.find((t) => t.name.toLowerCase() === want);
}
