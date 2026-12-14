import mssql from 'mssql';
import type { DbColumn, DbForeignKey, DbSchema, DbTable } from '../schema/types.js';

export interface SqlServerPool {
  permissions(tables: string[]): Promise<string[]>;
  introspect(tables: string[]): Promise<DbSchema>;
  close(): Promise<void>;
}

function displayType(row: {
  type_name: string;
  max_length: number;
  precision: number;
  scale: number;
}): string {
  const name = row.type_name;
  if (['nvarchar', 'nchar'].includes(name)) {
    if (row.max_length < 0) return `${name}(max)`;
    return `${name}(${String(row.max_length / 2)})`;
  }
  if (['varchar', 'char', 'binary', 'varbinary'].includes(name)) {
    if (row.max_length < 0) return `${name}(max)`;
    return `${name}(${String(row.max_length)})`;
  }
  if (['decimal', 'numeric'].includes(name)) {
    return `${name}(${String(row.precision)},${String(row.scale)})`;
  }
  if (['datetime2', 'time', 'datetimeoffset'].includes(name)) {
    return `${name}(${String(row.scale)})`;
  }
  if (name === 'float' && row.precision > 0) {
    return `${name}(${String(row.precision)})`;
  }
  return name;
}

function parseQualified(table: string): { schema: string; name: string } {
  const parts = table.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`Invalid table name \`${table}\`; expected Schema.Table`);
  }
  return { schema: parts[0], name: parts[1] };
}

export async function connectSqlServer(connectionString: string): Promise<SqlServerPool> {
  const parsed = mssql.ConnectionPool.parseConnectionString(connectionString);
  const pool = new mssql.ConnectionPool({
    ...parsed,
    pool: { ...parsed.pool, max: 3, min: 0 },
    options: {
      ...parsed.options,
      encrypt: true,
      trustServerCertificate: true,
    },
  });
  await pool.connect();

  async function permissions(tables: string[]): Promise<string[]> {
    const names = new Set<string>();
    const server = await pool
      .request()
      .query<{ permission_name: string }>(
        `SELECT permission_name FROM fn_my_permissions(NULL, 'SERVER')`,
      );
    for (const row of server.recordset) names.add(row.permission_name);

    const database = await pool
      .request()
      .query<{ permission_name: string }>(
        `SELECT permission_name FROM fn_my_permissions(NULL, 'DATABASE')`,
      );
    for (const row of database.recordset) names.add(row.permission_name);

    for (const table of tables) {
      const req = pool.request();
      req.input('entity', mssql.NVarChar, table);
      const object = await req.query<{ permission_name: string }>(
        `SELECT permission_name FROM fn_my_permissions(@entity, 'OBJECT')`,
      );
      for (const row of object.recordset) names.add(row.permission_name);
    }

    return [...names];
  }

  async function introspect(tables: string[]): Promise<DbSchema> {
    if (tables.length === 0) return { tables: [] };

    const parsedTables = tables.map(parseQualified);
    const schemaNames = [...new Set(parsedTables.map((p) => p.schema))];
    const tableNames = [...new Set(parsedTables.map((p) => p.name))];
    const schemasParam = schemaNames.join('\u0001');
    const tablesParam = tableNames.join('\u0001');

    const columnsResult = await pool
      .request()
      .input('schemas', mssql.NVarChar, schemasParam)
      .input('tables', mssql.NVarChar, tablesParam).query<{
      schema_name: string;
      table_name: string;
      column_name: string;
      type_name: string;
      max_length: number;
      precision: number;
      scale: number;
      is_nullable: boolean;
      column_id: number;
    }>(`
      SELECT
        s.name AS schema_name,
        t.name AS table_name,
        c.name AS column_name,
        ty.name AS type_name,
        c.max_length,
        c.precision,
        c.scale,
        c.is_nullable,
        c.column_id
      FROM sys.tables AS t
      INNER JOIN sys.schemas AS s ON s.schema_id = t.schema_id
      INNER JOIN sys.columns AS c ON c.object_id = t.object_id
      -- system_type_id: SELECT-only logins often cannot see user-defined types
      -- in sys.types, so join the base system type for a stable display name.
      INNER JOIN sys.types AS ty ON ty.user_type_id = c.system_type_id
      WHERE s.name IN (SELECT value FROM STRING_SPLIT(@schemas, CHAR(1)))
        AND t.name IN (SELECT value FROM STRING_SPLIT(@tables, CHAR(1)))
      ORDER BY s.name, t.name, c.column_id
    `);

    const pkResult = await pool
      .request()
      .input('schemas', mssql.NVarChar, schemasParam)
      .input('tables', mssql.NVarChar, tablesParam).query<{
      schema_name: string;
      table_name: string;
      column_name: string;
      key_ordinal: number;
    }>(`
      SELECT
        s.name AS schema_name,
        t.name AS table_name,
        c.name AS column_name,
        ic.key_ordinal
      FROM sys.tables AS t
      INNER JOIN sys.schemas AS s ON s.schema_id = t.schema_id
      INNER JOIN sys.indexes AS i
        ON i.object_id = t.object_id AND i.is_primary_key = 1
      INNER JOIN sys.index_columns AS ic
        ON ic.object_id = i.object_id AND ic.index_id = i.index_id
      INNER JOIN sys.columns AS c
        ON c.object_id = ic.object_id AND c.column_id = ic.column_id
      WHERE s.name IN (SELECT value FROM STRING_SPLIT(@schemas, CHAR(1)))
        AND t.name IN (SELECT value FROM STRING_SPLIT(@tables, CHAR(1)))
      ORDER BY s.name, t.name, ic.key_ordinal
    `);

    const fkResult = await pool
      .request()
      .input('schemas', mssql.NVarChar, schemasParam)
      .input('tables', mssql.NVarChar, tablesParam).query<{
      fk_name: string;
      schema_name: string;
      table_name: string;
      column_name: string;
      ref_schema: string;
      ref_table: string;
      ref_column: string;
      constraint_column_id: number;
    }>(`
      SELECT
        fk.name AS fk_name,
        sch.name AS schema_name,
        tab.name AS table_name,
        col.name AS column_name,
        rsch.name AS ref_schema,
        rtab.name AS ref_table,
        rcol.name AS ref_column,
        fkc.constraint_column_id
      FROM sys.foreign_keys AS fk
      INNER JOIN sys.tables AS tab ON tab.object_id = fk.parent_object_id
      INNER JOIN sys.schemas AS sch ON sch.schema_id = tab.schema_id
      INNER JOIN sys.tables AS rtab ON rtab.object_id = fk.referenced_object_id
      INNER JOIN sys.schemas AS rsch ON rsch.schema_id = rtab.schema_id
      INNER JOIN sys.foreign_key_columns AS fkc ON fkc.constraint_object_id = fk.object_id
      INNER JOIN sys.columns AS col
        ON col.object_id = fkc.parent_object_id AND col.column_id = fkc.parent_column_id
      INNER JOIN sys.columns AS rcol
        ON rcol.object_id = fkc.referenced_object_id AND rcol.column_id = fkc.referenced_column_id
      WHERE sch.name IN (SELECT value FROM STRING_SPLIT(@schemas, CHAR(1)))
        AND tab.name IN (SELECT value FROM STRING_SPLIT(@tables, CHAR(1)))
        AND rsch.name IN (SELECT value FROM STRING_SPLIT(@schemas, CHAR(1)))
        AND rtab.name IN (SELECT value FROM STRING_SPLIT(@tables, CHAR(1)))
      ORDER BY fk.name, fkc.constraint_column_id
    `);

    const rowResult = await pool
      .request()
      .input('schemas', mssql.NVarChar, schemasParam)
      .input('tables', mssql.NVarChar, tablesParam).query<{
      schema_name: string;
      table_name: string;
      approx_rows: number | string;
    }>(`
      SELECT
        s.name AS schema_name,
        t.name AS table_name,
        SUM(p.rows) AS approx_rows
      FROM sys.tables AS t
      INNER JOIN sys.schemas AS s ON s.schema_id = t.schema_id
      INNER JOIN sys.partitions AS p
        ON p.object_id = t.object_id AND p.index_id IN (0, 1)
      WHERE s.name IN (SELECT value FROM STRING_SPLIT(@schemas, CHAR(1)))
        AND t.name IN (SELECT value FROM STRING_SPLIT(@tables, CHAR(1)))
      GROUP BY s.name, t.name
    `);

    const wanted = new Set(tables.map((t) => t.toLowerCase()));
    const tableMap = new Map<string, DbTable>();

    for (const row of columnsResult.recordset) {
      const key = `${row.schema_name}.${row.table_name}`.toLowerCase();
      if (!wanted.has(key)) continue;
      let table = tableMap.get(key);
      if (!table) {
        table = {
          schema: row.schema_name,
          name: row.table_name,
          columns: [],
          primaryKey: [],
          foreignKeys: [],
          approxRowCount: null,
        };
        tableMap.set(key, table);
      }
      const column: DbColumn = {
        name: row.column_name,
        dataType: displayType(row),
        nullable: row.is_nullable,
      };
      table.columns.push(column);
    }

    for (const row of pkResult.recordset) {
      const key = `${row.schema_name}.${row.table_name}`.toLowerCase();
      const table = tableMap.get(key);
      if (!table) continue;
      table.primaryKey.push(row.column_name);
    }

    const fkMap = new Map<string, DbForeignKey>();
    for (const row of fkResult.recordset) {
      const tableKey = `${row.schema_name}.${row.table_name}`.toLowerCase();
      const fkKey = `${tableKey}\0${row.fk_name}`;
      let fk = fkMap.get(fkKey);
      if (!fk) {
        fk = {
          name: row.fk_name,
          columns: [],
          referencedTable: `${row.ref_schema}.${row.ref_table}`,
          referencedColumns: [],
        };
        fkMap.set(fkKey, fk);
        const table = tableMap.get(tableKey);
        table?.foreignKeys.push(fk);
      }
      fk.columns.push(row.column_name);
      fk.referencedColumns.push(row.ref_column);
    }

    for (const row of rowResult.recordset) {
      const key = `${row.schema_name}.${row.table_name}`.toLowerCase();
      const table = tableMap.get(key);
      if (table) {
        // mssql may return SUM(rows) as a string for large numeric types.
        table.approxRowCount = Number(row.approx_rows);
      }
    }

    return { tables: [...tableMap.values()] };
  }

  return {
    permissions,
    introspect,
    close: async () => {
      await pool.close();
    },
  };
}
