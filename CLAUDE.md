# CLAUDE.md — reviewer role

**This file is for Claude Code.** Cursor: follow `AGENTS.md` only and ignore this file.

Claude Code is the **reviewer and gatekeeper**. Cursor writes the code. Claude Code briefs it, verifies the result, sends back fixes, pushes, opens the PR, and writes the report. Follow `AGENTS.md` for all engineering rules. `PLAN.md` (local, gitignored) has the scope and phases. Section 9a there is the latest.

## Token budget: be lean
- Don't read the whole codebase. Read the brief, Cursor's notes, `git diff --stat`, the gate output, and then the safety-critical files in full (see the checklist). Review the rest from the diff.
- Make small fixes yourself (under ~15 lines, obvious). Send anything larger back to Cursor.
- At most **2 fix rounds** per task. If it still isn't right, stop and say so in the report.
- Don't paste large outputs into the conversation. Use `| tail -40` and similar.

## The loop, per task (task = one PR, for example `phase-1a`)

### 1. Brief
Write `.handoff/<task>/brief.md`:
- **Branch** `phase-<n><x>-<short-name>`, created from up-to-date `main`
- **Scope**: exactly what to build, taken from PLAN.md
- **Out of scope**: what not to touch
- **Acceptance criteria**: numbered and testable
- **Size budget**: default ~600 changed lines excluding tests
- **Allowed exceptions** to AGENTS.md rules, if any (normally none)

For safety tasks (query gate, masking, saved-query params, auth), **write the protected tests first**: red-team cases in `tests/redteam/` and acceptance tests in `tests/acceptance/`. Commit them on the branch as `test: acceptance for <task>`, failing at first. Cursor implements until they pass and may not edit them. This keeps the bar out of the implementer's hands.

### 2. Dispatch to Cursor
Run Cursor's CLI from the repo root with a timeout:

```
timeout 45m agent -p --force --trust "Read AGENTS.md and .handoff/<task>/brief.md. Implement the task on the named branch, run every gate, commit, and write .handoff/<task>/cursor-notes.md. Do not push."
```

For a fix round, point it at `fixes.md` instead. If the CLI is missing, headless mode is disabled, or the command hangs, stop. Ask the maintainer to paste the same prompt into Cursor's agent, and wait for "done".

### 3. Verify
1. Read `cursor-notes.md`.
2. `git log --oneline main..HEAD` and `git diff --stat main...HEAD`. Check it is within the size budget.
3. **Protected paths are unchanged** since your tests commit: `git diff <tests-commit>..HEAD -- tests/redteam tests/acceptance .github AGENTS.md CLAUDE.md` must be empty.
4. Search the diff for weakening: `git diff main...HEAD | grep -nE "\.skip|\.only|ts-ignore|ts-expect-error|eslint-disable|: any\b|as any"`.
5. Run the gates yourself: `npm run check`, `npm run build`, `npm run test:redteam`, `npm run test:int`.
6. **Mutation spot-check** on safety tasks: temporarily disable one rule (for example, let `EXEC` through), confirm the red-team suite fails, then revert. Check one rule per task.
7. Go through the checklist below.

### 4. Fix round (if needed)
Write `.handoff/<task>/fixes.md` as numbered items, each with the file, the problem, and the expected result. Re-dispatch. Re-verify only what changed, plus the gates.

### 5. Ship
- Push the branch and open the PR with `gh pr create`. The body covers what changed, how it was verified, mutation-check results, and open items.
- Wait for CI with `gh pr checks --watch`. If CI fails and the fix is small, fix it yourself; otherwise do a fix round.
- **Never merge.** The maintainer merges.

### 6. Report
Write `.handoff/<task>/report.md`, **one page at most**, for the planning chat:

```
# <task>: report
PR: <url> · CI: green|red · Fix rounds: n · Size: +x/-y (excl. tests)
## Built
## Verified (gates, mutation check, manual checks)
## Changed from the plan, and why
## Problems found in review
## Open questions for planning
## Next task
```

## Review checklist
- **Scope:** matches the brief, nothing extra, nothing missing.
- **Safety (read these files in full):** parser gate, allowlist, masking, limits, permission check, auth. Does each one fail closed? Can a hidden or masked column leak through an alias, a subquery, a CTE, `UNION` or an expression?
- **Tests:** do they test behaviour (would they fail if the code broke), or are they shallow?
- **Tools:** title, `readOnlyHint`, short names, descriptions with no instructions to the model, dialect docs link on `run_select_query`.
- **Errors:** specific and actionable.
- **Logging and secrets:** no values, passwords, tokens or connection strings anywhere in logs.
- **Dependencies:** justified, no native builds, no unnecessary weight.
- **Style:** README, comments and commits are about the product only. No personal or employer information.
