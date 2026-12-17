# Legacy Connect

Legacy Connect is an MCP server that gives Claude read-only access to existing SQL Server and MySQL/MariaDB databases. You run it on your own infrastructure, next to the database, and you decide exactly which tables and columns Claude can see.

> **Status: pre-release.** Phase 1c-i is in place: validated config, a SQL Server adapter, a startup permission check, the schema tools, the SELECT parser gate, `run_select_query` with row/timeout/size limits, and output masking. The audit log and saved queries arrive next. Don't use it against production data yet.

## What it will do

- **Explore the schema:** list allowlisted tables, describe columns and relationships, and search by name or glossary text.
- **Run read-only queries:** one validated `SELECT` at a time, with row caps and timeouts.
- **Saved queries:** named, parameterized queries defined by an administrator.
- **Business glossary:** plain-language notes on tables and columns.

It runs over stdio for local use, or over Streamable HTTP behind OAuth 2.1 for teams.

## Security model

Each layer holds even if the one above it fails:

1. **Least-privilege database login.** At startup the server checks its own permissions and refuses to start if the login can write.
2. **SQL parser gate.** Every query must parse as exactly one `SELECT`. Anything that can't be parsed or classified is rejected.
3. **Allowlist.** Every table and column a query references must be allowlisted.
4. **Masking.** Masked columns may only appear as plain select-list projections that reach the result. Filters, joins, grouping, sorting, expressions, `DISTINCT`, and set ops that compare values are rejected. Values are masked on output.
5. **Execution limits.** Statement timeout, row cap, response size cap and a small connection pool.
6. **Audit log.** One JSON line per call with the SQL, parameters, counts, timing and outcome. Row values are never logged.

## Query rules

The parser gate used by `run_select_query` accepts a single SQL Server `SELECT`, including CTEs, joins, subqueries, `UNION`, and a fixed allowlist of built-in functions. It rejects multiple statements, non-`SELECT` statements, `SELECT INTO`, table hints, `OPTION` clauses, variables, system catalogs, cross-database and linked-server names, and any table or column that is not exposed. `SELECT *` and `t.*` are rejected (list the columns you need, or call `describe_table`). `FOR JSON` and `FOR XML` are blocked because they pack the whole result into one value. Identifier matching follows the database collation; double-quoted names are treated as identifiers (`QUOTED_IDENTIFIER ON`). Errors name what was typed and never reveal hidden objects. When more than one table is in scope (a join, or a subquery inside another query), every column must be qualified with its table or alias, for example `h.Status`.

### Masking

Configure masks under `expose[].mask`. A masked column may be selected directly (optionally aliased), including through CTEs, derived tables, scalar subqueries, and `UNION ALL` when every branch uses the same mask. Any other use is rejected with a message that names the column.

| Mask      | Config                                                           | Output                                                                                      |
| --------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `last4`   | `last4`                                                          | `****` plus the last 4 characters, or `****` if shorter                                     |
| `email`   | `email`                                                          | first character of the local part + `***@` + domain; `[redacted]` if there is no usable `@` |
| `hash`    | `hash`                                                           | `h:` plus 16 hex characters of an HMAC (stable within one server process)                   |
| `redact`  | `redact`                                                         | `[redacted]`                                                                                |
| `pattern` | `{ pattern: { keepFirst: N, keepLast: M } }` (N, M integers 0–8) | first N + `****` + last M, or `****` if too short                                           |

`null` stays `null`. Other values are stringified first (dates as ISO, binary as `0x` + hex). `describe_table` reports `mask: pattern` for pattern masks.

### `run_select_query`

Runs one approved Transact-SQL `SELECT` and returns columns plus rows. The SQL text is executed exactly as approved — no rewriting, no added `TOP`. Every tool returns its result as compact JSON in the text content as well as in `structuredContent`. Limits (from `limits` in the config, with defaults):

| Limit            | Default | Behaviour                                                                                                       |
| ---------------- | ------- | --------------------------------------------------------------------------------------------------------------- |
| `timeoutSeconds` | 15      | Driver request timeout; the request is cancelled when it expires.                                               |
| `maxRows`        | 200     | Streams results and cancels after this many rows; `truncatedReasons` includes `max_rows`.                       |
| `maxResponseKb`  | 256     | Drops trailing rows so the text JSON of the whole result fits; `truncatedReasons` includes `max_response_size`. |

`truncatedReasons` is always present: `[]` when nothing was cut, otherwise every limit that applied, in order (`max_rows`, then `max_response_size`). Dates are returned as ISO strings and binary values as `0x`-prefixed hex. When a query reads a masked column, database error details are hidden (the SQL Server error number remains).

## Configuration

Point the CLI at a YAML file:

```sh
legacy-connect --config examples/adventureworks.yaml
```

Top-level keys: `database`, `limits` (optional), `expose`, and `glossary`. The connection string comes from an environment variable named in `database.connectionStringEnv` (never from the YAML file).

```yaml
database:
  engine: sqlserver
  connectionStringEnv: LC_DB_URL
expose:
  - table: SalesLT.Customer
    columns: [CustomerID, FirstName, EmailAddress, Phone]
    mask: { EmailAddress: email, Phone: last4 }
  - table: SalesLT.SalesOrderHeader
    columns: '*'
    hide: [CreditCardApprovalCode]
glossary:
  SalesLT.SalesOrderHeader: One row per customer order.
```

See `examples/adventureworks.yaml` for a fuller sample.

## SELECT-only SQL Server login

Create a login that can only read the schemas you expose:

```sql
CREATE LOGIN lc_reader WITH PASSWORD = 'choose-a-strong-password';
CREATE USER lc_reader FOR LOGIN lc_reader;
GRANT SELECT ON SCHEMA::SalesLT TO lc_reader;
```

Put a connection string for that login in `LC_DB_URL` (use `TrustServerCertificate=true` only for the local test container). At startup the server calls `fn_my_permissions` and refuses to start if the login can write, unless you pass `--i-understand-write-risk`.

## Development

Requirements: Node.js 22+, and Docker for the integration tests.

```sh
npm install
cp .env.example .env   # then set passwords and LC_DB_URL
npm run check          # lint, typecheck, unit + acceptance tests
npm run dev            # stdio server with examples/adventureworks.yaml
```

Integration tests run against SQL Server 2022 (AdventureWorksLT), MySQL 8.4 and MariaDB 11.4 (Sakila) in Docker:

```sh
npm run samples:fetch  # downloads the sample databases and verifies their checksums
npm run db:up
npm run test:int
npm run db:down
```

To try the server in the MCP Inspector (needs `LC_DB_URL` and a SELECT-only login):

```sh
npm run build
npx @modelcontextprotocol/inspector --cli --method tools/list -- node dist/cli.js --config examples/adventureworks.yaml
```

## License

[MIT](LICENSE). Sample databases: AdventureWorksLT (MIT, Microsoft) and Sakila (BSD, Oracle). They are downloaded at setup time and are not part of this repository.
