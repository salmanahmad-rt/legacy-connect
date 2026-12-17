export interface DbColumn {
  name: string;
  dataType: string;
  nullable: boolean;
}

export interface DbForeignKey {
  name: string;
  columns: string[];
  referencedTable: string;
  referencedColumns: string[];
}

export interface DbTable {
  schema: string;
  name: string;
  columns: DbColumn[];
  primaryKey: string[];
  foreignKeys: DbForeignKey[];
  approxRowCount: number | null;
}

export interface DbDatabase {
  name: string;
  defaultSchema: string;
  collation: string | null;
}

export interface DbSchema {
  database: DbDatabase;
  tables: DbTable[];
}

export type MaskType = 'last4' | 'email' | 'hash' | 'redact' | 'pattern';

export interface CatalogColumn {
  name: string;
  dataType: string;
  nullable: boolean;
  primaryKey: boolean;
  mask?: MaskType;
  /** Present when mask is `pattern`. */
  maskKeepFirst?: number;
  /** Present when mask is `pattern`. */
  maskKeepLast?: number;
  description?: string;
}

export interface CatalogRelationship {
  direction: 'outgoing' | 'incoming';
  columns: string[];
  otherTable: string;
  otherColumns: string[];
}

export interface CatalogTable {
  name: string;
  description?: string;
  approxRowCount: number | null;
  columns: CatalogColumn[];
  relationships: CatalogRelationship[];
}

export interface Catalog {
  database: string;
  defaultSchema: string;
  caseSensitive: boolean;
  tables: CatalogTable[];
}
