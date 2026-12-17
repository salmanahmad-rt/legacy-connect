import mssql from 'mssql';
import {
  QueryFailedError,
  QueryTimeoutError,
  type QueryExecutor,
  type QueryLimits,
  type QueryParam,
  type QueryRows,
} from '../query/executor.js';
import type { DbColumn, DbDatabase, DbForeignKey, DbSchema, DbTable } from '../schema/types.js';

function toQueryFailedError(error: unknown): QueryFailedError {
  if (error instanceof QueryFailedError) return error;
  const message = error instanceof Error ? error.message : 'Query failed';
  let number: number | null = null;
  if (typeof error === 'object' && error !== null && 'number' in error) {
    const n = (error as { number?: unknown }).number;
    if (typeof n === 'number' && Number.isFinite(n)) number = n;
  }
  return new QueryFailedError(message, number);
}

export interface SqlServerPool {
  permissions(): Promise<string[]>;
  introspect(tables: string[]): Promise<DbSchema>;
  execute: QueryExecutor;
  close(): Promise<void>;
}

function isDriverTimeout(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ETIMEOUT'
  );
}

function isCancelError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ECANCEL'
  );
}

function columnNamesFromRecordset(meta: unknown): string[] {
  if (Array.isArray(meta)) {
    return meta.map((col) => {
      if (col && typeof col === 'object' && 'name' in col) {
        return String((col as { name: unknown }).name);
      }
      return '';
    });
  }
  if (meta && typeof meta === 'object') {
    return Object.keys(meta);
  }
  return [];
}

function rowAsArray(row: unknown): unknown[] {
  if (Array.isArray(row)) return row;
  if (row && typeof row === 'object') return Object.values(row);
  return [];
}

function executeOnPool(pool: mssql.ConnectionPool): QueryExecutor {
  return (sql, limits, params) => streamQuery(pool, sql, limits, params);
}

interface PoolWithRequestOptions {
  request(conf?: { requestTimeout?: number }): mssql.Request;
}

function mssqlTypeFor(
  param: QueryParam,
): mssql.ISqlTypeFactoryWithNoParams | mssql.ISqlTypeWithLength {
  switch (param.type) {
    case 'string':
      return mssql.NVarChar(param.maxLength ?? 4000);
    case 'int':
      return mssql.Int;
    case 'number':
      return mssql.Float;
    case 'date':
      return mssql.Date;
    case 'datetime':
      return mssql.DateTime2;
    case 'boolean':
      return mssql.Bit;
  }
}

function bindParams(request: mssql.Request, params: readonly QueryParam[]): void {
  for (const param of params) {
    request.input(param.name, mssqlTypeFor(param), param.value);
  }
}

function streamQuery(
  pool: mssql.ConnectionPool,
  sql: string,
  limits: QueryLimits,
  params: readonly QueryParam[] = [],
): Promise<QueryRows> {
  return new Promise((resolve, reject) => {
    // @types/mssql omits the per-request options overload; the driver supports it.
    const request = (pool as unknown as PoolWithRequestOptions).request({
      requestTimeout: limits.timeoutMs,
    });
    request.stream = true;
    request.arrayRowMode = true;
    bindParams(request, params);

    const rows: unknown[][] = [];
    let columns: string[] = [];
    let settled = false;
    let cancelledForCap = false;

    const settle = (action: () => void): void => {
      if (settled) return;
      settled = true;
      action();
    };

    let recordsets = 0;
    request.on('recordset', (meta) => {
      recordsets += 1;
      if (recordsets > 1) {
        // The gate allows one SELECT; a second result set means something slipped through.
        settle(() => {
          reject(new Error('The query returned more than one result set'));
        });
        request.cancel();
        return;
      }
      columns = columnNamesFromRecordset(meta);
    });

    request.on('row', (row) => {
      if (settled) return;
      if (rows.length < limits.maxRows) {
        rows.push(rowAsArray(row));
        return;
      }
      // maxRows + 1: mark truncated, cancel the rest, never buffer further rows.
      cancelledForCap = true;
      settle(() => {
        resolve({ columns, rows, truncated: true });
      });
      try {
        request.cancel();
      } catch {
        // Cancellation best-effort; the promise is already resolved.
      }
    });

    request.on('error', (error: unknown) => {
      if (cancelledForCap && isCancelError(error)) return;
      if (settled) return;
      settle(() => {
        if (isDriverTimeout(error)) {
          reject(new QueryTimeoutError());
          return;
        }
        reject(toQueryFailedError(error));
      });
    });

    request.on('done', () => {
      if (settled) return;
      settle(() => {
        resolve({ columns, rows, truncated: false });
      });
    });

    void request.query(sql).catch((error: unknown) => {
      if (cancelledForCap && isCancelError(error)) return;
      if (settled) return;
      settle(() => {
        if (isDriverTimeout(error)) {
          reject(new QueryTimeoutError());
          return;
        }
        reject(toQueryFailedError(error));
      });
    });
  });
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

const EXPOSED_MATCH = `s.name + '.' + t.name IN (SELECT value FROM STRING_SPLIT(@tables, CHAR(1)))`;

export async function connectSqlServer(connectionString: string): Promise<SqlServerPool> {
  const parsed = mssql.ConnectionPool.parseConnectionString(connectionString);
  const pool = new mssql.ConnectionPool({
    ...parsed,
    pool: { ...parsed.pool, max: 3, min: 0 },
    options: {
      ...parsed.options,
      encrypt: parsed.options.encrypt ?? true,
    },
  });
  await pool.connect();

  async function permissions(): Promise<string[]> {
    const result = await pool.request().query<{ permission_name: string }>(`
      SELECT permission_name FROM fn_my_permissions(NULL, 'SERVER')
      UNION
      SELECT permission_name FROM fn_my_permissions(NULL, 'DATABASE')
      UNION
      SELECT p.permission_name
      FROM sys.objects AS o
      CROSS APPLY fn_my_permissions(
        QUOTENAME(SCHEMA_NAME(o.schema_id)) + N'.' + QUOTENAME(o.name),
        'OBJECT'
      ) AS p
      WHERE o.is_ms_shipped = 0
      UNION
      SELECT p.permission_name
      FROM sys.schemas AS s
      CROSS APPLY fn_my_permissions(QUOTENAME(s.name), 'SCHEMA') AS p
    `);
    return [...new Set(result.recordset.map((r) => r.permission_name))];
  }

  async function introspect(tables: string[]): Promise<DbSchema> {
    const dbInfo = await pool.request().query<{
      name: string;
      default_schema: string;
      collation: string | null;
    }>(`
      SELECT
        DB_NAME() AS name,
        SCHEMA_NAME() AS default_schema,
        CONVERT(sysname, DATABASEPROPERTYEX(DB_NAME(), 'Collation')) AS collation
    `);
    const infoRow = dbInfo.recordset[0];
    if (!infoRow) {
      throw new Error('Database info query returned no rows; startup refused');
    }
    const name = infoRow.name.trim();
    const defaultSchema = infoRow.default_schema.trim();
    if (!name) {
      throw new Error('DB_NAME() returned an empty database name; startup refused');
    }
    if (!defaultSchema) {
      throw new Error('SCHEMA_NAME() returned an empty default schema; startup refused');
    }
    const database: DbDatabase = {
      name,
      defaultSchema,
      collation: infoRow.collation ?? null,
    };

    if (tables.length === 0) return { database, tables: [] };

    const tablesParam = tables.join('\u0001');
    const req = () => pool.request().input('tables', mssql.NVarChar, tablesParam);

    const columnsResult = await req().query<{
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
        s.name AS schema_name, t.name AS table_name, c.name AS column_name,
        ty.name AS type_name, c.max_length, c.precision, c.scale, c.is_nullable, c.column_id
      FROM sys.tables AS t
      INNER JOIN sys.schemas AS s ON s.schema_id = t.schema_id
      INNER JOIN sys.columns AS c ON c.object_id = t.object_id
      INNER JOIN sys.types AS ty ON ty.user_type_id = c.system_type_id
      WHERE ${EXPOSED_MATCH}
      ORDER BY s.name, t.name, c.column_id
    `);

    const pkResult = await req().query<{
      schema_name: string;
      table_name: string;
      column_name: string;
      key_ordinal: number;
    }>(`
      SELECT s.name AS schema_name, t.name AS table_name, c.name AS column_name, ic.key_ordinal
      FROM sys.tables AS t
      INNER JOIN sys.schemas AS s ON s.schema_id = t.schema_id
      INNER JOIN sys.indexes AS i ON i.object_id = t.object_id AND i.is_primary_key = 1
      INNER JOIN sys.index_columns AS ic
        ON ic.object_id = i.object_id AND ic.index_id = i.index_id
      INNER JOIN sys.columns AS c
        ON c.object_id = ic.object_id AND c.column_id = ic.column_id
      WHERE ${EXPOSED_MATCH}
      ORDER BY s.name, t.name, ic.key_ordinal
    `);

    const fkResult = await req().query<{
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
        fk.name AS fk_name, sch.name AS schema_name, tab.name AS table_name, col.name AS column_name,
        rsch.name AS ref_schema, rtab.name AS ref_table, rcol.name AS ref_column,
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
      WHERE sch.name + '.' + tab.name IN (SELECT value FROM STRING_SPLIT(@tables, CHAR(1)))
        AND rsch.name + '.' + rtab.name IN (SELECT value FROM STRING_SPLIT(@tables, CHAR(1)))
      ORDER BY fk.name, fkc.constraint_column_id
    `);

    const rowResult = await req().query<{
      schema_name: string;
      table_name: string;
      approx_rows: number | string;
    }>(`
      SELECT s.name AS schema_name, t.name AS table_name, SUM(p.rows) AS approx_rows
      FROM sys.tables AS t
      INNER JOIN sys.schemas AS s ON s.schema_id = t.schema_id
      INNER JOIN sys.partitions AS p ON p.object_id = t.object_id AND p.index_id IN (0, 1)
      WHERE ${EXPOSED_MATCH}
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
      tableMap
        .get(`${row.schema_name}.${row.table_name}`.toLowerCase())
        ?.primaryKey.push(row.column_name);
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
        tableMap.get(tableKey)?.foreignKeys.push(fk);
      }
      fk.columns.push(row.column_name);
      fk.referencedColumns.push(row.ref_column);
    }

    for (const row of rowResult.recordset) {
      const table = tableMap.get(`${row.schema_name}.${row.table_name}`.toLowerCase());
      if (table) table.approxRowCount = Number(row.approx_rows);
    }

    return { database, tables: [...tableMap.values()] };
  }

  return {
    permissions,
    introspect,
    execute: executeOnPool(pool),
    close: async () => {
      await pool.close();
    },
  };
}
