# Distribution and releases

## Option 1: project-local (recommended for development)

1. Clone this repository, or copy:
   - `.opencode/plugins/math-toolkit.js`
   - the complete `.opencode/plugins/math-toolkit/` directory
   - `.opencode/skills/math-workflow/`
   - `.opencode/commands/math.md`
2. Run `npm install` at the project root. This installs `unpdf`; OpenCode provides `@opencode/plugin` at runtime or through `node_modules`.
3. Clone `https://github.com/openai/math` into `math/` for manuscript reads, PDF extraction, Lean search, and Lean tools.
4. Run:
   ```powershell
   opencode.cmd plugin list
   opencode.cmd reload
   ```

The plugin is auto-discovered from `.opencode/plugins/`.

## Option 2: guarded global install (preferred for global use)

Use the source checkout for installs and updates. Do not combine this installer with the global Git package.

1. From the repository root, dry-run `node .opencode/plugins/math-toolkit/scripts/install-global.mjs`.
2. Review the printed paths and back up the existing managed destination and entry, if present. **Apply replaces the entire managed folder** and rewrites the entry.
3. Run `node .opencode/plugins/math-toolkit/scripts/install-global.mjs --apply`. Add `--install-deps` only if the global config needs `unpdf`.
4. The `math-toolkit-global` entry skips registration if it finds any local `math-toolkit.js`, `.mjs` or `.ts` entry in `.opencode/plugins/` or `.opencode/plugin/`. To prefer global, move those entries out of discovery or append `.disabled` **only in the consuming workspace**. Never overwrite an existing `.disabled` file or change the source checkout. The `math-workflow` skill and `/math` command stay project-local.
5. Fully restart OpenCode in the consuming workspace. Check `opencode plugin list`, then call the registered `math_status` tool in a new session.

## Option 3: global Git package (no npm registry auth)

The Git package uses the same `math-toolkit` ID as project-local discovery and can conflict with it. Unlike the guarded installer, it does not defer to local entries.

```powershell
opencode plugin add github:userbox020/opencode-math-copilot
opencode plugin list
opencode plugin check
opencode plugin update
```

The Git spec installs the package from GitHub. It uses the root `index.js` package entry and the bundled `.opencode/plugins/` assets. The `math/` corpus still needs to exist in the project for manuscript/PDF/Lean tools; `math_search` works from the bundled index.

## npm registry status

npm registry publishing is intentionally disabled:

- `package.json` is `"private": true` to prevent accidental `npm publish`.
- `.github/workflows/publish.yml` is not part of the distribution.
- No `NPM_TOKEN` is required or stored.
- `npm install` is still used for `unpdf` and test dependencies, and `npm pack --dry-run` still validates package contents.

## GitHub releases

Create release tags and GitHub releases from `main` only, after the version bump and dated changelog are committed and merged. Run `npm run check`, `npm test`, and `npm pack --dry-run` before tagging.

Use an annotated `v<package.json version>` tag on the verified `main` commit, then create the GitHub release from that tag with the matching changelog entry. Do not run `npm publish`.

## Update

```powershell
git pull
npm install
opencode.cmd reload
```

For a guarded global install, repeat option 2 after updating the source. For a global Git install, use `opencode plugin update` or reinstall the Git spec. `scripts/sync-workspace.mjs` only refreshes existing local installations with an active `.opencode/plugins/math-toolkit.js` entry.

## Notes

- `opencode plugin add` accepts npm registry or Git package specs, not local tarballs.

## Release workflow

After merging the version bump and changelog into `main`, run the [Release workflow](https://github.com/userbox020/opencode-math-copilot/actions/workflows/release.yml) from `main` with the package version. It runs the checks and creates the annotated tag and GitHub release; it does not publish to npm.
