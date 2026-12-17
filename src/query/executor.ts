export interface QueryLimits {
  timeoutMs: number;
  maxRows: number;
}

export interface QueryRows {
  columns: string[];
  rows: unknown[][];
  truncated: boolean;
}

export type ParamType = 'string' | 'int' | 'number' | 'date' | 'datetime' | 'boolean';

export interface QueryParam {
  name: string;
  type: ParamType;
  value: string | number | boolean | Date;
  /** Set for `string` only. */
  maxLength?: number;
}

export type QueryExecutor = (
  sql: string,
  limits: QueryLimits,
  params?: readonly QueryParam[],
) => Promise<QueryRows>;

export class QueryTimeoutError extends Error {
  constructor(message = 'Query timed out') {
    super(message);
    this.name = 'QueryTimeoutError';
  }
}

export class QueryFailedError extends Error {
  constructor(
    message: string,
    readonly number: number | null,
  ) {
    super(message);
    this.name = 'QueryFailedError';
  }
}
