---
name: npm-security-audit
description: >-
  Run and remediate npm security audits in this monorepo. Use when the user asks
  to audit dependencies, fix npm vulnerabilities, triage npm audit findings, or
  upgrade vulnerable packages across workspaces.
---

# npm Security Audit

Run `npm audit`, apply safe non-breaking fixes first, assess remaining major
upgrades against actual repository usage before applying them, and keep `jj`
history cleanly split.

## Workflow

### 1. Prepare environment and VCS

- Use the Node version from `.nvmrc` (Node 22). In non-interactive shells
  without `nvm`, prepend `~/.nvm/versions/node/v22.*/bin` to `PATH`.
- Check `jj --no-pager status` before editing files. Always pass `--no-pager`
  to `jj` commands. Ensure you are on an empty change (or start one with
  `jj new`).

### 2. Run a full audit and extract root advisories

- Run `npm audit --json` (requires network access) and pipe or write the output
  to a temp file, then summarize root advisories (filtering out downstream
  dependency chain noise):

  ```bash
  node .agents/skills/npm-security-audit/scripts/summarize-audit.js /tmp/npm-audit.json
  ```

- Track the exact starting counts (`total`, `critical`, `high`, `moderate`,
  `low`, and number of root advisory packages).

### 3. Preview and apply non-breaking fixes

- Preview changes first with `npm audit fix --dry-run` (avoid relying on its
  JSON output as a post-fix report; read the `change`/`add`/`remove` lines).
- Apply non-breaking fixes with `npm audit fix`.
- Verify with:
  - `npm run build`
  - `npm run lint`
  - `npx firebase emulators:exec --only firestore --project demo-kommer "npm test"`
    (requires local port binding and Firebase config access)
- Re-run `npm audit --json` and summarize again with
  [summarize-audit.js](./scripts/summarize-audit.js).

### 4. Evaluate remaining major upgrades before applying

For each remaining root advisory:

- Inspect the latest version, `engines`, `peerDependencies`, and `dependencies`
  of the direct parent packages using `npm view <pkg>@<ver> --json`.
- Watch for misleading `npm audit` recommendations:
  - Suggested **downgrades** (e.g. an older major version of a direct
    dependency) — ignore them and check the latest major instead.
  - `fixAvailable: true` when the direct parent still pins the old major (so
    `npm audit fix` will not actually upgrade it).
- Check upstream breaking changes for each candidate major upgrade against real
  usage in the repo (imports/API calls, config files such as `firebase.json`,
  Node version in `.nvmrc` / `packages/backend/package.json`, and local Java
  version for Firebase emulators).
- Report remaining advisories, proposed major upgrades, expected code or
  environment impacts, and any `overrides`-only options (when no upstream fix
  exists) to the user. **Wait for approval before applying breaking upgrades or
  `overrides`.**

### 5. Apply approved upgrades in separate `jj` changes

- Keep upgrades that require **no code changes** together in their own `jj`
  change (or with the non-breaking audit fixes if still uncommitted).
- Put each upgrade that requires **code or config changes** in its own
  separate `jj` change with the required implementation updates.
- Never run `firebase deploy` / `npm run deploy-*`.

### 6. Verify each change and summarize

For every change before running `jj commit -m "..."`:

- If any code files changed, run `npm run fmt` from the repo root.
- Run `npm run build`, `npm run lint`, and
  `npx firebase emulators:exec --only firestore --project demo-kommer "npm test"`.
  If standalone scripts (e.g. `packages/backend/seed.js`) were edited, also run
  `node --check <file>`.
- Delete any `/tmp/npm-audit*.json` temp files created during the run.
- After the final change, run `npm audit` and report:
  - Committed `jj` changes and what each contains
  - Before/after vulnerability counts by severity
  - Any remaining advisories and why they remain
