# Shoal

**Lighthouse for how AI-friendly your codebase is.**

Paste a public GitHub repo and get an A–F grade for how well AI coding agents (Claude, Cursor, Copilot) will work in it, the exact fixes in order of impact, and a ready-to-commit `AGENTS.md`.

![Shoal grading BurntSushi/ripgrep: a D, 65 out of 100, a water-filled gauge and a school of fish swimming behind the page](docs/screenshot.png)

### [Live demo → crepzieee.github.io/light-house](https://crepzieee.github.io/light-house/)

Try it on your own repo. It takes a few seconds, needs no account and no API key.

## What you get

- **A grade and a score out of 100**, shown as a gauge that fills with water, with a breakdown per check. The page is an ocean: the healthier the repo, the bigger the school of fish swimming behind it.
- **A prioritized list of fixes.** Each one says how many points it is worth and includes a snippet you can paste (a `package.json` script, a CI workflow, a linter config).
- **A context-hogs table.** The files so large they flood an agent's context window, with sizes and estimated token cost.
- **A generated `AGENTS.md`**, filled in from what was detected (install, test, build and lint commands, top-level folders, large files to avoid). Copy it or download it.
- **A shareable link and README badge** for the grade.

## What it checks

| Check | Points | What earns them |
| --- | --- | --- |
| Agent instructions | 25 | `AGENTS.md`, `CLAUDE.md`, `.cursorrules` / Cursor rules, or Copilot instructions. More for real content: commands in code blocks, and a description of the layout or conventions. |
| Test command | 20 | An obvious command to run the tests (`npm test`, `make test`, `pytest`, `cargo test`, `go test ./...` and so on) and actual test files. |
| Type safety | 15 | Share of the code that is typed, weighted by file size: TypeScript (and whether `strict` is on), Python with mypy/pyright, statically typed languages. Plain JavaScript scores 0. |
| README quality | 10 | Exists, long enough to be useful, has a setup or usage section, and shows commands in code blocks. |
| Context hogs | 10 | Loses 3 points per source or doc file over 100 KB, and 1 per file between 40 and 100 KB. Lockfiles, minified bundles and vendored folders are ignored. |
| Lockfile, CI, linter | 20 | A committed lockfile (7), a CI config (7), and a linter or formatter config (6). |

Grades: **A** 90+, **B** 80+, **C** 70+, **D** 60+, **F** below that.

Why these checks? Agents work by running code and reading files. They do best when they can check their own work (tests, types, linter, CI), when they are told how the project works (`AGENTS.md`, README), and when nothing they need to read is big enough to push everything else out of their context.

## How it works

Everything runs in your browser. There is no backend and there are no dependencies.

1. `app.js` takes the repo URL and asks the public GitHub API for the repo's metadata and its full file tree (2 requests).
2. `scoring.js` picks out the few root files worth reading (`package.json`, `README`, `AGENTS.md`, `tsconfig.json`, `pyproject.toml`, `Makefile`, and so on) and `app.js` downloads them from `raw.githubusercontent.com`, which does not count against the API limit.
3. `scoring.js` scores everything. It is pure functions with no network or DOM access, which is what makes it easy to test.
4. `app.js` renders the result, and `ocean.js` sizes the school of fish to match the score. Fish, bubbles and light rays are drawn on a canvas, drift away from your cursor, and stay still if you have reduced motion turned on.

**Rate limits.** GitHub allows 60 unauthenticated API requests an hour per network. A score costs 2, and results are cached in your browser for 15 minutes, so you can score about 30 different repos an hour. If you hit the limit, the page tells you how many minutes until it resets. Bad URLs, private or missing repos and empty repos each get their own plain-language message.

**Limits of the approach.** It reads files, not behavior: it cannot tell whether your tests pass or whether your `AGENTS.md` is any good, only that it exists and has the right shape. Giant monorepos can exceed what GitHub's tree API returns, and the page says so when that happens. It looks at the repo root for config, so a tool configured only inside a subfolder may be missed.

## Run it locally

There is no build step. Serve the folder with any static server:

```sh
git clone https://github.com/crepzieee/light-house.git
cd light-house
python -m http.server 8000      # or: npx serve
```

Then open <http://localhost:8000>. You can pre-fill a repo with `?repo=owner/name`.

## Tests

The scoring logic has unit tests. They need nothing installed beyond a browser or Node.

```sh
node tests.js            # prints results, exits non-zero on failure
```

Or open `tests.html` in a browser (via the local server above) to see them rendered. CI runs them on every push.

## Deploy

The site is plain static files, deployed with GitHub Pages straight from the `main` branch (Settings → Pages → Deploy from a branch → `main` / root). Any static host works.

## Project layout

```
index.html    page markup
style.css     dark theme, responsive
app.js        fetching, caching, error handling, rendering
scoring.js    the scoring engine (browser and Node)
tests.js      unit tests (browser and Node)
tests.html    in-browser test runner
docs/         screenshot
```

## License

MIT
