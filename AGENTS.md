# AGENTS.md — Legacy Connect

Rules for every coding agent in this repo. **Cursor is the implementer.** Claude Code is the reviewer and follows `CLAUDE.md` as well as this file.

## What this is
An open-source MCP server (TypeScript, Node 22+) that gives Claude strictly read-only, allowlisted, masked and audited access to SQL Server and MySQL/MariaDB databases. It is self-hosted next to the database. `PLAN.md` (local only, gitignored) holds the scope, phases and safety design.

## Implementer workflow (Cursor)
1. Work only on the task in `.handoff/<task>/brief.md`. If `.handoff/<task>/fixes.md` exists, do those items instead, in order.
2. Stay on the branch named in the brief. Commit in small conventional commits. **Never push, never merge, never change `main`.**
3. **Protected paths. Never edit:** `tests/redteam/**`, `tests/acceptance/**`, `.github/**`, `AGENTS.md`, `CLAUDE.md`, `PLAN.md`, `.handoff/**/brief.md`, `.handoff/**/fixes.md`. If one of these looks wrong, explain why in your notes and leave it unchanged.
4. Never weaken a check to make it pass. No `.skip`, `.only`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `any`, or loosened assertions unless the brief allows it.
5. Before finishing, run `npm run check`, `npm run build`, `npm run test:redteam`, and `npm run test:int` when Docker is running. All must pass.
6. Finish by writing `.handoff/<task>/cursor-notes.md`:

```
## Done
- <what was built, one line each>
## Files
- <path>: <one-line purpose>
## Gates
- check / build / redteam / int: pass|fail (+ output tail if fail)
## Decisions
- <any choice the brief didn't settle, and why>
## Open / unsure
- <anything you could not finish or are unsure is correct>
```

Be honest in "Open / unsure". A reported gap is cheap; a hidden one is not.

## Engineering rules
- **Fail closed.** If a query can't be parsed or classified, reject it with a specific reason. Never fall back to "probably fine".
- **Safety code needs tests in the same commit:** parser gate, allowlist, masking, limits, auth. Each test must fail if the rule it covers is removed.
- **Keep diffs small.** Stay within the size budget in the brief (default: about 600 changed lines excluding tests and fixtures).
- Use strict TypeScript and narrow types at boundaries. Validate all external input (config, tool arguments, HTTP) with zod.
- Errors must be specific and actionable, for example "Column `Customer.Phone` is masked and can't be used in WHERE". Never return a bare "Internal error".
- Don't add dependencies with native builds (users run this on Windows). New dependencies must be listed under Decisions in your notes.

## MCP tool rules
- Every tool has a `title` and `readOnlyHint: true`. No write tools.
- Names are snake_case and under 64 characters.
- Descriptions say what the tool does and when to use it. They never instruct the model how to behave, never mention other tools or products, and never contain hidden text.
- `run_select_query` names the SQL dialect and links to the official SELECT docs for that dialect.
- Results are capped and summarized. Never return whole tables.

## Security rules
- Never log row values, passwords, tokens or connection strings. The audit log holds SQL, params, counts, timing and outcome only.
- Secrets come from environment variables only. Only `.env.example` is committed.
- Use sample data only (AdventureWorksLT, Sakila). Never commit anything from `local/`.

## Commands
- `npm run dev`: stdio server with `examples/adventureworks.yaml`
- `npm run check`: lint + typecheck + unit tests
- `npm run build`: compile
- `npm run test:int`: integration tests (`npm run db:up` first)
- `npm run test:redteam`: red-team suite
- `npx @modelcontextprotocol/inspector --cli node dist/cli.js --method tools/list`: quick tool check

## Writing style for docs, comments and commits
- Plain, direct English, about the product and the code only. No personal background, career context, employer names, or reasons for building the project.
- Conventional commits: `feat:`, `fix:`, `test:`, `docs:`, `chore:`.
