# CLAUDE.md — Legacy Connect

Read `PLAN.md` first. It is the source of truth for scope, phases and the safety design.

## What this is
An open-source MCP server (TypeScript, Node 22) that gives Claude strictly read-only, allowlisted, masked and audited access to SQL Server and MySQL/MariaDB databases. Self-hosted next to the database.

## How to work
- **One phase per session.** Start in plan mode, restate the phase scope from PLAN.md, then build. Work on a branch named `phase-N-short-name` and finish with a PR.
- **Tests first for safety code.** The parser gate, allowlist, masking and limits get tests before implementation. Every new rejection rule adds a red-team case (PLAN.md §8).
- **Fail closed.** If a query can't be parsed or classified, reject it with a specific reason. Never fall back to "probably fine".
- **Keep PRs reviewable.** Aim for under ~600 changed lines excluding tests and fixtures, and split larger work.
- **Definition of done for a phase:** lint, typecheck, unit tests, integration tests and red-team suite are all green in CI. The PR description has: what changed, how it was tested, a short MCP Inspector transcript or screenshot, and anything left open.
- Run `npm run check` (lint + typecheck + unit) before every commit, and `npm run test:int` when Docker is available.

## Commands
- `npm run dev` — server in stdio mode with `examples/adventureworks.yaml`
- `npm run dev:http` — Streamable HTTP mode on :8787
- `npm run check` — lint + typecheck + unit tests
- `npm run test:int` — integration tests (needs `docker compose up -d`)
- `npm run test:redteam` — red-team suite
- `npx @modelcontextprotocol/inspector` — manual tool testing

## Rules for MCP tools
- Every tool needs a `title` and `readOnlyHint: true`. No write tools before phase 6.
- Names under 64 characters, in snake_case.
- Descriptions state what the tool does and when to use it. They must never instruct Claude how to behave, mention other tools or products, or contain hidden text.
- `run_select_query` must name the SQL dialect and link to the official SELECT docs for it.
- Errors must be specific and actionable. Never return a bare "Internal error".
- Results are capped and summarized. Never dump whole tables.

## Security rules
- Never log row values, passwords, tokens or connection strings. The audit log holds SQL, params, counts, timing and outcome only.
- Secrets come from environment variables only. `.env` is gitignored, and only `.env.example` is committed.
- Don't add dependencies with native builds unless necessary (users run this on Windows too).
- Sample data only: AdventureWorksLT and Sakila. Never commit real data.

## Writing style for docs, comments and commits
- Plain, direct English. The README is about the product and its users: what it does, how to install it, the security model.
- Docs, comments, commit messages and PR text describe the product and the code only. No personal background, career context, employer names or reasons for building the project.
- Conventional commits (`feat:`, `fix:`, `test:`, `docs:`, `chore:`).
