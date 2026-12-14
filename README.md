# Legacy Connect

Legacy Connect is an MCP server that gives Claude read-only access to existing SQL Server and MySQL/MariaDB databases. You run it on your own infrastructure, next to the database, and you decide exactly which tables and columns Claude can see.

> **Status: pre-release.** The project foundation is in place: the server starts and lists no tools yet. Database access arrives in the next releases. Don't use it against production data yet.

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
4. **Masking.** Masked columns can only be selected directly, never filtered, joined, grouped or sorted on.
5. **Execution limits.** Statement timeout, row cap, response size cap and a small connection pool.
6. **Audit log.** One JSON line per call with the SQL, parameters, counts, timing and outcome. Row values are never logged.

## Development

Requirements: Node.js 22+, and Docker for the integration tests.

```sh
npm install
npm run check          # lint, typecheck, unit tests
npm run dev            # run the server over stdio
```

Integration tests run against SQL Server 2022 (AdventureWorksLT), MySQL 8.4 and MariaDB 11.4 (Sakila) in Docker:

```sh
cp .env.example .env   # then set your own passwords
npm run samples:fetch  # downloads the sample databases and verifies their checksums
npm run db:up
npm run test:int
npm run db:down
```

To try the server in the MCP Inspector:

```sh
npm run build
npx @modelcontextprotocol/inspector node dist/cli.js
```

## License

[MIT](LICENSE). Sample databases: AdventureWorksLT (MIT, Microsoft) and Sakila (BSD, Oracle). They are downloaded at setup time and are not part of this repository.
