/*
 * AgentReady scoring engine.
 * Pure functions only: no network, no DOM. app.js fetches the data, this file judges it,
 * and tests.js checks it. Works in the browser (window.AgentReady) and in Node (require).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AgentReady = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  const ext = (p) => { const m = /\.([a-z0-9]+)$/i.exec(p); return m ? m[1].toLowerCase() : ''; };
  const base = (p) => p.slice(p.lastIndexOf('/') + 1);

  const LARGE_BYTES = 40 * 1024;
  const HUGE_BYTES = 100 * 1024;

  // ---------- URL parsing ----------
  function parseRepo(input) {
    if (typeof input !== 'string') return null;
    let s = input.trim().replace(/\s+/g, '');
    s = s.replace(/^git@github\.com:/i, '').replace(/^(https?:\/\/)?(www\.)?github\.com\//i, '');
    s = s.replace(/[?#].*$/, '').replace(/\/+$/, '');
    const parts = s.split('/').filter(Boolean);
    if (parts.length < 2) return null;
    const owner = parts[0];
    const repo = parts[1].replace(/\.git$/i, '');
    if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(repo) || !repo) return null;
    const branch = parts[2] === 'tree' && parts[3] ? parts.slice(3).join('/') : null;
    return { owner, repo, branch };
  }

  function gradeFor(score) {
    if (score >= 90) return 'A';
    if (score >= 80) return 'B';
    if (score >= 70) return 'C';
    if (score >= 60) return 'D';
    return 'F';
  }

  // ---------- file classification ----------
  const IGNORED_DIRS = new Set([
    'node_modules', 'vendor', 'vendors', 'third_party', 'third-party', 'thirdparty', 'external', 'deps',
    'dist', 'build', 'out', 'target', 'bin', 'obj', '.next', '.nuxt', '.svelte-kit', '.output', 'coverage',
    '__pycache__', '.venv', 'venv', 'env', 'site-packages', 'pods', '.git', '.yarn', 'bower_components',
    'generated', '__generated__', '__snapshots__', 'testdata', 'fixtures', '__fixtures__', 'public', 'static', 'assets',
  ]);
  const GENERATED_RE = /(\.min\.(js|css)$|\.bundle\.js$|\.map$|\.lock$|-lock\.(json|yaml)$|^go\.sum$|^cargo\.lock$|\.lockb$|\.pb\.go$|_pb2\.py$|\.g\.dart$|\.freezed\.dart$|\.generated\.|_generated\.|\.snap$|\.d\.ts$)/i;

  // [name, kind]: kind 1 = always statically typed; a string = needs checking; a number < 1 = how typed by default.
  const LANGS = {
    ts: ['TypeScript', 'ts'], tsx: ['TypeScript', 'ts'], mts: ['TypeScript', 'ts'], cts: ['TypeScript', 'ts'],
    js: ['JavaScript', 'js'], jsx: ['JavaScript', 'js'], mjs: ['JavaScript', 'js'], cjs: ['JavaScript', 'js'],
    vue: ['Vue', 'vue'], svelte: ['Svelte', 'vue'],
    py: ['Python', 'py'], pyi: ['Python', 'py'],
    rb: ['Ruby', 'rb'], php: ['PHP', 'php'],
    go: ['Go', 1], rs: ['Rust', 1], java: ['Java', 1], kt: ['Kotlin', 1], kts: ['Kotlin', 1],
    cs: ['C#', 1], fs: ['F#', 1], swift: ['Swift', 1], scala: ['Scala', 1], dart: ['Dart', 1],
    c: ['C', 1], h: ['C/C++', 1], cpp: ['C++', 1], cc: ['C++', 1], cxx: ['C++', 1], hpp: ['C++', 1], hh: ['C++', 1],
    m: ['Objective-C', 1], mm: ['Objective-C', 1], hs: ['Haskell', 1], ml: ['OCaml', 1], elm: ['Elm', 1],
    zig: ['Zig', 1], nim: ['Nim', 1], cr: ['Crystal', 1], gleam: ['Gleam', 1], sol: ['Solidity', 1],
    ex: ['Elixir', 0.4], exs: ['Elixir', 0.4], erl: ['Erlang', 0.4], clj: ['Clojure', 0.15], cljs: ['Clojure', 0.15],
    lua: ['Lua', 0.1], luau: ['Luau', 0.7], pl: ['Perl', 0.05], r: ['R', 0.1], jl: ['Julia', 0.6],
  };
  const TOOLING_CONFIG_RE = /^(\.[a-z0-9-]+rc\.[cm]?js|[a-z0-9._-]+\.config\.[cm]?js|[a-z0-9._-]+\.conf\.js|gulpfile\.[cm]?js|gruntfile\.js)$/i;
  const DOC_EXT = new Set(['md', 'mdx', 'rst', 'adoc', 'txt']);
  const DATA_EXT = new Set(['json', 'yaml', 'yml', 'toml', 'csv', 'tsv', 'sql', 'xml', 'html', 'css', 'scss', 'less', 'ipynb', 'graphql']);

  const TEST_RE = [
    /(^|\/)(tests?|__tests__|specs?|e2e|integration[-_]tests?)\//i,
    /\.(test|spec)\.[a-z0-9]+$/i,
    /_test\.(go|py|rb|exs?|dart|c|cpp|rs|ts|js)$/i,
    /(^|\/)test_[^/]+\.py$/i,
    /_spec\.rb$/i,
    /[a-z0-9](Tests?|Spec)\.(java|kt|cs|swift|scala|fs|php)$/,
  ];
  const isTest = (path) => TEST_RE.some((re) => re.test(path));

  const CI_RE = /^(\.github\/workflows\/[^/]+\.ya?ml|\.gitlab-ci\.yml|\.circleci\/config\.ya?ml|azure-pipelines\.ya?ml|\.travis\.yml|jenkinsfile|bitbucket-pipelines\.yml|\.buildkite\/.+|\.drone\.yml|\.woodpecker\.ya?ml|appveyor\.yml)$/i;

  const AGENT_FILES = [
    { re: /^agents\.md$/i, name: 'AGENTS.md' },
    { re: /^(\.claude\/)?claude\.md$/i, name: 'CLAUDE.md' },
    { re: /^\.github\/copilot-instructions\.md$/i, name: 'Copilot instructions' },
    { re: /^\.github\/instructions\/.+\.instructions\.md$/i, name: 'Copilot instructions' },
    { re: /^\.cursor\/rules\/.+\.mdc?$/i, name: 'Cursor rules' },
    { re: /^\.cursorrules$/i, name: '.cursorrules' },
    { re: /^gemini\.md$/i, name: 'GEMINI.md' },
    { re: /^(\.windsurfrules|\.windsurf\/rules\/.+)$/i, name: 'Windsurf rules' },
    { re: /^\.clinerules(\/.+)?$/i, name: 'Cline rules' },
    { re: /^conventions\.md$/i, name: 'CONVENTIONS.md' },
  ];

  const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'bun.lock', 'deno.lock',
    'cargo.lock', 'go.sum', 'poetry.lock', 'uv.lock', 'pdm.lock', 'pipfile.lock', 'gemfile.lock', 'composer.lock',
    'pubspec.lock', 'mix.lock', 'packages.lock.json', 'gradle.lockfile', 'package.resolved', 'flake.lock', 'conan.lock', 'pixi.lock', 'renv.lock'];
  const LINT_FILES = [
    /^\.eslintrc(\.[a-z]+)?$/i, /^eslint\.config\.[cm]?[jt]s$/i, /^biome\.jsonc?$/i, /^\.?oxlintrc\.json$/i, /^\.prettierrc(\.[a-z]+)?$/i, /^prettier\.config\.[cm]?js$/i,
    /^\.?ruff\.toml$/i, /^\.flake8$/i, /^\.pylintrc$/i, /^pylintrc$/i, /^\.golangci\.ya?ml$/i, /^\.?rustfmt\.toml$/i, /^clippy\.toml$/i,
    /^\.rubocop\.yml$/i, /^phpcs\.xml(\.dist)?$/i, /^phpstan\.neon(\.dist)?$/i, /^\.swiftlint\.yml$/i, /^detekt\.ya?ml$/i, /^\.scalafmt\.conf$/i,
    /^checkstyle\.xml$/i, /^\.clang-(format|tidy)$/i, /^analysis_options\.yaml$/i, /^\.credo\.exs$/i, /^\.stylelintrc(\.[a-z]+)?$/i,
  ]; // .editorconfig is deliberately absent: it sets indentation, it doesn't catch bugs.

  // ---------- context ----------
  const isIgnored = (path) => {
    const lower = path.toLowerCase();
    const segs = lower.split('/');
    for (let i = 0; i < segs.length - 1; i++) if (IGNORED_DIRS.has(segs[i])) return true;
    return GENERATED_RE.test(base(lower));
  };

  /**
   * input: { meta: {owner, repo, branch, description, html_url}, tree: [{path, type, size}], truncated?, texts?: {path: string} }
   */
  function buildCtx(input) {
    const tree = input.tree || [];
    const ctx = { meta: input.meta || {}, texts: input.texts || {}, truncated: !!input.truncated };
    ctx.all = tree.filter((e) => e.type === 'blob').map((e) => ({ path: e.path, lower: e.path.toLowerCase(), size: e.size || 0 }));
    ctx.topDirs = tree.filter((e) => e.type === 'tree' && !e.path.includes('/')).map((e) => e.path);
    ctx.files = ctx.all.filter((f) => !isIgnored(f.path));
    const byLower = new Map(ctx.all.map((f) => [f.lower, f.path]));
    ctx.has = (name) => byLower.get(name.toLowerCase()) || null;
    ctx.find = (re) => ctx.all.filter((f) => re.test(f.path)).map((f) => f.path);
    ctx.text = (name) => { const p = ctx.has(name); return p && ctx.texts[p] != null ? ctx.texts[p] : ''; };
    ctx.readme = ctx.all.filter((f) => /^readme(\.[a-z]+)?$/i.test(f.path)).sort((a, b) => b.size - a.size)[0] || null;
    ctx.readmeText = ctx.readme && ctx.texts[ctx.readme.path] != null ? ctx.texts[ctx.readme.path] : null;
    ctx.agentRoot = [];
    for (const a of AGENT_FILES) for (const path of ctx.find(a.re)) ctx.agentRoot.push({ path, name: a.name });
    ctx.nestedAgents = ctx.find(/.\/(agents|claude)\.md$/i).filter((x) => !/^\.claude\//i.test(x));
    ctx.agentText = ctx.agentRoot.map((a) => ctx.texts[a.path]).filter(Boolean).join('\n\n');
    try { ctx.pkg = ctx.text('package.json') ? JSON.parse(ctx.text('package.json')) : null; } catch { ctx.pkg = null; }
    ctx.stack = detectStack(ctx);
    return ctx;
  }

  /** Which root files the app should download (as raw text) before calling analyze(). */
  function wanted(tree) {
    const blobs = (tree || []).filter((e) => e.type === 'blob');
    const set = new Set();
    const lowerMap = new Map(blobs.map((e) => [e.path.toLowerCase(), e]));
    for (const a of AGENT_FILES) blobs.filter((e) => a.re.test(e.path)).slice(0, 3).forEach((e) => set.add(e.path));
    const readme = blobs.filter((e) => /^readme(\.[a-z]+)?$/i.test(e.path)).sort((a, b) => (b.size || 0) - (a.size || 0))[0];
    if (readme) set.add(readme.path);
    for (const n of ['package.json', 'tsconfig.json', 'pyproject.toml', 'makefile', 'gnumakefile', 'justfile', '.justfile', 'deno.json', 'deno.jsonc', 'mypy.ini']) {
      const e = lowerMap.get(n);
      if (e && (e.size || 0) < 400000) set.add(e.path);
    }
    return [...set].slice(0, 16);
  }

  function detectStack(ctx) {
    const s = {};
    const makeText = ctx.text('Makefile') || ctx.text('GNUmakefile') || ctx.text('makefile');
    const justText = ctx.text('justfile') || ctx.text('.justfile');
    const denoText = ctx.text('deno.json') || ctx.text('deno.jsonc');
    const pyText = ctx.text('pyproject.toml');
    if (ctx.pkg) {
      s.pm = ctx.has('pnpm-lock.yaml') ? 'pnpm' : ctx.has('yarn.lock') ? 'yarn' : (ctx.has('bun.lockb') || ctx.has('bun.lock')) ? 'bun' : 'npm';
      const scripts = ctx.pkg.scripts || {};
      const run = (name) => (name === 'test' ? `${s.pm} test` : s.pm === 'npm' ? `npm run ${name}` : `${s.pm} run ${name}`);
      s.install = `${s.pm} install`;
      if (scripts.test && !/no test specified/i.test(scripts.test)) s.test = run('test');
      if (scripts.build) s.build = run('build');
      if (scripts.lint) s.lint = run('lint');
      if (scripts.typecheck) s.typecheck = run('typecheck');
      else if (scripts['type-check']) s.typecheck = run('type-check');
      if (!s.test) for (const k of ['test:unit', 'tests', 'spec']) if (scripts[k]) { s.test = run(k); break; }
    }
    const target = (text, t) => !!text && new RegExp(`^${t}\\s*:`, 'm').test(text);
    if (!s.test && target(makeText, 'test')) s.test = 'make test';
    if (!s.test && target(makeText, 'check')) s.test = 'make check';
    if (!s.test && target(justText, 'test')) s.test = 'just test';
    if (!s.build && target(makeText, 'build')) s.build = 'make build';
    if (!s.lint && target(makeText, 'lint')) s.lint = 'make lint';
    if (!s.test && denoText && /"test"\s*:/.test(denoText)) s.test = 'deno task test';
    else if (!s.test && ctx.has('deno.json')) s.test = 'deno test';

    const pyTests = ctx.files.some((f) => ext(f.path) === 'py' && isTest(f.path));
    if (ctx.has('Cargo.toml')) { s.install ??= 'cargo build'; s.build ??= 'cargo build'; s.test ??= 'cargo test'; s.lint ??= 'cargo clippy'; }
    if (ctx.has('go.mod')) { s.install ??= 'go mod download'; s.build ??= 'go build ./...'; s.test ??= 'go test ./...'; s.lint ??= 'go vet ./...'; }
    if (ctx.has('pom.xml')) { s.build ??= 'mvn package'; s.test ??= 'mvn test'; }
    if (ctx.has('build.gradle') || ctx.has('build.gradle.kts')) { const g = ctx.has('gradlew') ? './gradlew' : 'gradle'; s.build ??= `${g} build`; s.test ??= `${g} test`; }
    if (ctx.find(/\.(sln|csproj|fsproj)$/i).length) { s.build ??= 'dotnet build'; s.test ??= 'dotnet test'; }
    if (ctx.has('mix.exs')) { s.install ??= 'mix deps.get'; s.test ??= 'mix test'; }
    if (ctx.has('Gemfile')) {
      s.install ??= 'bundle install';
      if (ctx.has('.rspec') || ctx.files.some((f) => /_spec\.rb$/.test(f.path))) s.test ??= 'bundle exec rspec';
      else if (ctx.has('Rakefile')) s.test ??= 'bundle exec rake test';
    }
    if (ctx.has('composer.json')) { s.install ??= 'composer install'; if (ctx.has('phpunit.xml') || ctx.has('phpunit.xml.dist')) s.test ??= 'vendor/bin/phpunit'; }
    if (ctx.has('pubspec.yaml')) { s.install ??= 'flutter pub get'; s.test ??= 'flutter test'; }
    if (ctx.has('Package.swift')) { s.build ??= 'swift build'; s.test ??= 'swift test'; }
    if (ctx.has('tox.ini')) s.test ??= 'tox';
    if (ctx.has('noxfile.py')) s.test ??= 'nox';
    const pytestish = ctx.has('pytest.ini') || ctx.find(/(^|\/)conftest\.py$/).length > 0 || /pytest/.test(pyText);
    if (pytestish || pyTests) s.test ??= 'pytest';
    if (ctx.has('pyproject.toml') || ctx.has('setup.py') || ctx.has('requirements.txt')) {
      s.install ??= ctx.has('uv.lock') ? 'uv sync' : ctx.has('poetry.lock') ? 'poetry install'
        : (ctx.has('requirements.txt') && !ctx.has('pyproject.toml')) ? 'pip install -r requirements.txt' : 'pip install -e .';
    }
    return s;
  }

  // ---------- checks ----------
  // Every check returns { id, name, max, score, items:[{state,html}], fixes:[{points,title,html,snippet?,files?}] }
  const cat = (id, name, max) => ({ id, name, max, score: 0, items: [], fixes: [] });

  function commandsSnippet(s) {
    const lines = ['## Commands'];
    if (s.install) lines.push(`- Install: \`${s.install}\``);
    lines.push(`- Test: \`${s.test || 'TODO'}\``);
    if (s.build) lines.push(`- Build: \`${s.build}\``);
    if (s.lint) lines.push(`- Lint: \`${s.lint}\``);
    if (s.typecheck) lines.push(`- Type check: \`${s.typecheck}\``);
    return lines.join('\n');
  }

  function checkAgents(ctx) {
    const c = cat('agents', 'Agent instructions', 25);
    const found = ctx.agentRoot;
    const names = [...new Set(found.map((a) => a.name))];
    if (!found.length && !ctx.nestedAgents.length) {
      c.items.push({ state: 'fail', html: 'No AGENTS.md, CLAUDE.md, Cursor rules or Copilot instructions' });
      c.fixes.push({
        points: 25, title: 'Add an AGENTS.md file',
        html: "The single biggest win. It's the first thing an agent reads: how to install, test and build, where things live and which conventions to follow. Without it, the agent works all of that out from scratch on every task. A starter built from this repo is below.",
        link: '#generator',
      });
      return c;
    }
    if (!found.length) {
      c.score = 8;
      c.items.push({ state: 'part', html: `Only nested instructions: ${ctx.nestedAgents.slice(0, 3).map((p) => `<code>${esc(p)}</code>`).join(', ')}` });
      c.fixes.push({ points: 17, title: 'Add an AGENTS.md at the repo root', html: 'Agents load the root file first. Put the commands and a map of the layout there, and keep nested files for folder-specific rules.', link: '#generator' });
      return c;
    }
    c.score = 12;
    c.items.push({ state: 'pass', html: `Found ${names.map((n) => `<b>${esc(n)}</b>`).join(', ')}` });
    const t = ctx.agentText || '';
    const len = t.replace(/\s+/g, ' ').trim().length;
    if (len >= 600) { c.score += 5; c.items.push({ state: 'pass', html: `Substantial (${len.toLocaleString('en-US')} characters)` }); }
    else if (len >= 200) {
      c.score += 2; c.items.push({ state: 'part', html: `Short (${len} characters)` });
      c.fixes.push({ points: 3, title: 'Flesh out your agent instructions', html: 'A good one covers setup, the exact test, build and lint commands, how the code is laid out, and conventions an outsider would not guess.' });
    } else {
      c.items.push({ state: 'fail', html: `Nearly empty (${len} characters)` });
      c.fixes.push({ points: 5, title: 'Write real content in your agent instructions', html: 'The file exists but says almost nothing. Cover setup, exact commands, the layout and your conventions.' });
    }
    const hasCmd = /`[^`\n]+`|```/.test(t) && /\b(test|build|lint|install|run|make|npm|pnpm|yarn|bun|pytest|cargo|go |mvn|gradle|dotnet|mix|rake|tox|uv )/i.test(t);
    if (hasCmd) { c.score += 5; c.items.push({ state: 'pass', html: 'Spells out commands to run' }); }
    else {
      c.items.push({ state: 'fail', html: 'No commands to run' });
      c.fixes.push({ points: 5, title: 'Put the exact test and build commands in your agent instructions', html: 'Agents follow commands written in code formatting to the letter. Without them they guess, and often run the wrong thing.', snippet: commandsSnippet(ctx.stack) });
    }
    const hasMap = /\b(structure|architecture|layout|director(y|ies)|folders?|modules?|overview|conventions?|style|patterns?)\b/i.test(t);
    if (hasMap) { c.score += 3; c.items.push({ state: 'pass', html: 'Describes layout or conventions' }); }
    else {
      c.items.push({ state: 'fail', html: 'No layout or conventions' });
      c.fixes.push({ points: 3, title: 'Describe the layout and conventions', html: 'Add a short map of the main folders and the rules a newcomer would break: naming, error handling, which patterns to copy.' });
    }
    if (names.includes('CLAUDE.md') && !names.includes('AGENTS.md')) {
      c.fixes.push({ points: 0, title: 'Add AGENTS.md alongside CLAUDE.md', html: 'Codex, Cursor, Copilot and others look for AGENTS.md. It can be one line pointing at CLAUDE.md so every tool gets the same instructions.', snippet: 'See CLAUDE.md for how to work in this repo.' });
    }
    return c;
  }

  function checkTests(ctx) {
    const c = cat('tests', 'Test command', 20);
    const tests = ctx.files.filter((f) => isTest(f.path) && LANGS[ext(f.path)]);
    const code = ctx.files.filter((f) => LANGS[ext(f.path)] && !isTest(f.path));
    if (ctx.stack.test) { c.score += 12; c.items.push({ state: 'pass', html: `Test command: <code>${esc(ctx.stack.test)}</code>` }); }
    else {
      c.items.push({ state: 'fail', html: 'No standard test command' });
      c.fixes.push({
        points: 12, title: 'Make the test command obvious',
        html: ctx.pkg ? 'Add a <code>test</code> script to package.json so <code>npm test</code> works. It is the first thing an agent tries.' : 'Add a <code>test</code> target to a Makefile (or use your language\'s standard runner) so one command runs everything.',
        snippet: ctx.pkg ? '"scripts": {\n  "test": "vitest run"\n}' : 'test:\n\t<your test command>',
      });
    }
    if (tests.length >= 3) { c.score += 8; c.items.push({ state: 'pass', html: `${tests.length.toLocaleString('en-US')} test files` }); }
    else if (tests.length) {
      c.score += 4; c.items.push({ state: 'part', html: `Only ${tests.length} test file${tests.length > 1 ? 's' : ''}` });
      c.fixes.push({ points: 4, title: 'Add more tests', html: `There are ${code.length.toLocaleString('en-US')} source files but only ${tests.length} test file${tests.length > 1 ? 's' : ''}. Agents check their work by running tests, so untested code is code they can break silently.` });
    } else {
      c.items.push({ state: 'fail', html: 'No test files found' });
      c.fixes.push({ points: 8, title: 'Add tests', html: 'Tests are how an agent knows its change worked. Without them it can only say "this should work". Start with the most-changed code.' });
    }
    return c;
  }

  function checkTypes(ctx) {
    const c = cat('types', 'Type safety', 15);
    const tsconfigText = ctx.text('tsconfig.json');
    const hasTsconfig = !!ctx.has('tsconfig.json') || ctx.find(/(^|\/)tsconfig[^/]*\.json$/i).length > 0;
    const tsStrict = !tsconfigText || /"strict"\s*:\s*true/.test(tsconfigText) || (/"extends"/.test(tsconfigText) && !/"strict"\s*:\s*false/.test(tsconfigText));
    const py = ctx.text('pyproject.toml');
    const pyTyped = !!(ctx.has('mypy.ini') || ctx.has('.mypy.ini') || ctx.has('pyrightconfig.json') || ctx.find(/(^|\/)py\.typed$/).length || /\[tool\.(mypy|pyright|basedpyright)\]/.test(py) || /\b(mypy|pyright)\b/.test(ctx.text('Makefile')));
    const jsChecked = !!ctx.has('jsconfig.json');
    const rbTyped = ctx.find(/(^sorbet\/|\.rbi$|\.rbs$)/i).length > 0;
    const phpTyped = !!(ctx.has('phpstan.neon') || ctx.has('phpstan.neon.dist') || ctx.has('psalm.xml'));

    const byLang = new Map();
    for (const f of ctx.files) {
      const L = LANGS[ext(f.path)];
      if (!L) continue;
      // Tooling config (eslint.config.js, vite.config.mjs, .eslintrc.cjs) is JS even in typed projects; don't count it.
      if (TOOLING_CONFIG_RE.test(base(f.path))) continue;
      const [name, kind] = L;
      let t;
      if (kind === 'ts') t = tsStrict ? 1 : 0.85;
      else if (kind === 'js') t = jsChecked ? 0.4 : 0;
      else if (kind === 'vue') t = hasTsconfig ? 0.9 : 0.1;
      else if (kind === 'py') t = pyTyped ? 1 : 0.4;
      else if (kind === 'rb') t = rbTyped ? 0.9 : 0.1;
      else if (kind === 'php') t = phpTyped ? 1 : 0.6;
      else t = kind;
      const cur = byLang.get(name) || { name, bytes: 0, typed: 0, kind };
      cur.bytes += f.size; cur.typed += f.size * t;
      byLang.set(name, cur);
    }
    const langs = [...byLang.values()].sort((a, b) => b.bytes - a.bytes);
    const total = langs.reduce((s, l) => s + l.bytes, 0);
    if (!total) {
      c.score = c.max;
      ctx.mainLang = null;
      c.items.push({ state: 'info', html: 'No source code found, so nothing to type' });
      return c;
    }
    const frac = langs.reduce((s, l) => s + l.typed, 0) / total;
    c.score = c.max * frac;
    ctx.mainLang = langs[0].name;
    ctx.mainKind = langs[0].kind;
    c.items.push({ state: 'info', html: `Main language: <b>${esc(langs[0].name)}</b> (${Math.round((langs[0].bytes / total) * 100)}% of code)` });
    c.items.push({ state: frac >= 0.85 ? 'pass' : frac >= 0.5 ? 'part' : 'fail', html: `${Math.round(frac * 100)}% type coverage, weighted by code size` });
    if (byLang.has('TypeScript')) c.items.push({ state: tsStrict ? 'pass' : 'part', html: tsStrict ? 'TypeScript strict mode' : 'TypeScript, but not strict' });
    if (byLang.has('Python')) c.items.push({ state: pyTyped ? 'pass' : 'part', html: pyTyped ? 'Python type checker configured' : 'No mypy or pyright config' });

    for (const l of langs) {
      const lost = c.max * (l.bytes - l.typed) / total;
      if (lost < 0.5) continue;
      const share = Math.round((l.bytes / total) * 100) + '%';
      if (l.kind === 'js') c.fixes.push({ points: lost, title: 'Move JavaScript to TypeScript', html: `${share} of the code is plain JavaScript, so the agent has to guess what every function takes and returns. TypeScript helps most. A quicker first step is JSDoc types plus <code>checkJs</code>.`, snippet: '// jsconfig.json\n{ "compilerOptions": { "checkJs": true, "strict": true } }' });
      else if (l.kind === 'ts') c.fixes.push({ points: lost, title: 'Turn on TypeScript strict mode', html: 'Without <code>"strict": true</code>, values can silently be <code>any</code> or <code>null</code> and the agent loses the types it relies on.', snippet: '// tsconfig.json\n{ "compilerOptions": { "strict": true } }' });
      else if (l.kind === 'py') c.fixes.push({ points: lost, title: 'Add type hints and a type checker', html: `${share} of the code is Python with no type checker set up. Add hints to function signatures and run mypy or pyright so the agent and CI catch wrong types.`, snippet: '# pyproject.toml\n[tool.mypy]\nstrict = true' });
      else if (l.kind === 'vue') c.fixes.push({ points: lost, title: `Use TypeScript in ${l.name} components`, html: 'Add a tsconfig.json and <code>lang="ts"</code> to components so props and events are typed.' });
      else if (l.kind === 'rb') c.fixes.push({ points: lost, title: 'Add Sorbet or RBS types', html: `${share} of the code is untyped Ruby. Sorbet or RBS signatures tell the agent what methods take and return.` });
      else if (l.kind === 'php') c.fixes.push({ points: lost, title: 'Add PHPStan or Psalm', html: 'Run a static analyser so type declarations are actually checked.' });
      else c.fixes.push({ points: lost, title: `Add type annotations to ${l.name} code`, html: `${share} of the code is ${esc(l.name)}, which is dynamically typed. Add the annotations or specs the language supports on public functions.` });
    }
    return c;
  }

  function checkReadme(ctx) {
    const c = cat('readme', 'README quality', 10);
    const t = ctx.readmeText;
    if (!ctx.readme || t == null) {
      c.items.push({ state: 'fail', html: 'No README at the root' });
      c.fixes.push({ points: 10, title: 'Write a README', html: 'Explain what the project is, how to install it, how to run it and how to run the tests. Agents and people both start here.' });
      return c;
    }
    c.score = 3;
    c.items.push({ state: 'pass', html: `<code>${esc(ctx.readme.path)}</code>` });
    const len = t.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().length;
    if (len >= 1200) { c.score += 3; c.items.push({ state: 'pass', html: `${len.toLocaleString('en-US')} characters` }); }
    else if (len >= 400) { c.score += 1.5; c.items.push({ state: 'part', html: `Brief (${len} characters)` }); c.fixes.push({ points: 1.5, title: 'Expand the README', html: 'It covers the basics. Add what the project does, who it is for and how the pieces fit together.' }); }
    else { c.items.push({ state: 'fail', html: `Very short (${len} characters)` }); c.fixes.push({ points: 3, title: 'Expand the README', html: "The README is a few lines. Say what the project does, how it's set up and how to run it." }); }
    const setup = /(^|\n)\s*(#{1,4}|\*\*)\s*[^\n]*(install|setup|set up|getting started|quick ?start|usage|development|develop|build|running|contribut)/i.test(t) || /<h[1-4][^>]*>[^<]*(install|setup|getting started|quick ?start|usage|development)/i.test(t);
    if (setup) { c.score += 2; c.items.push({ state: 'pass', html: 'Has a setup or usage section' }); }
    else { c.items.push({ state: 'fail', html: 'No setup or usage section' }); c.fixes.push({ points: 2, title: 'Add a "Getting started" section to the README', html: 'A heading with step-by-step setup gives the agent (and new people) a known-good path to a working checkout.' }); }
    if (/```|~~~|<pre|\n {4,}\S/.test(t)) { c.score += 2; c.items.push({ state: 'pass', html: 'Includes code examples' }); }
    else { c.items.push({ state: 'fail', html: 'No code examples or commands' }); c.fixes.push({ points: 2, title: 'Show commands in the README', html: 'Put install and run commands in code blocks so they can be copied and run exactly.', snippet: '```sh\n' + [ctx.stack.install, ctx.stack.test].filter(Boolean).join('\n') + '\n```' }); }
    return c;
  }

  function contextHogs(ctx) {
    const textual = (p) => { const e = ext(p); return !!LANGS[e] || DOC_EXT.has(e) || DATA_EXT.has(e); };
    return ctx.files
      .filter((f) => f.size >= LARGE_BYTES && textual(f.path))
      .sort((a, b) => b.size - a.size)
      .map((f) => ({ path: f.path, size: f.size, tokens: Math.round(f.size / 4), level: f.size >= HUGE_BYTES ? 'huge' : 'large' }));
  }

  function checkContext(ctx) {
    const c = cat('context', 'Context hogs', 10);
    const hogs = contextHogs(ctx);
    ctx.hogs = hogs;
    const huge = hogs.filter((h) => h.level === 'huge').length;
    const large = hogs.length - huge;
    c.score = clamp(10 - 3 * huge - large, 0, 10);
    if (!hogs.length) c.items.push({ state: 'pass', html: 'No file over 40 KB' });
    if (huge) c.items.push({ state: 'fail', html: `${huge} file${huge > 1 ? 's' : ''} over 100 KB (25k+ tokens each)` });
    if (large) c.items.push({ state: 'part', html: `${large} file${large > 1 ? 's' : ''} of 40–100 KB` });
    if (hogs.length) {
      c.fixes.push({
        points: 10 - c.score, title: 'Split up the biggest files',
        html: "An agent that opens one of these spends a big part of its context window on a single file, leaving less room for the code it's changing. Big files also get skimmed or cut off. Split them by responsibility, and keep generated or data files out of the paths agents read.",
        files: hogs.slice(0, 5).map((h) => ({ path: h.path, size: h.size, tokens: h.tokens })),
      });
    }
    return c;
  }

  function checkHygiene(ctx) {
    const c = cat('hygiene', 'Lockfile, CI & linter', 20);
    // lockfile
    const lock = ctx.all.find((f) => LOCKFILES.includes(base(f.lower)));
    const lockable = ['package.json', 'Cargo.toml', 'go.mod', 'pyproject.toml', 'requirements.txt', 'Gemfile', 'composer.json', 'pubspec.yaml', 'mix.exs', 'Package.swift', 'deno.json'].some((n) => ctx.has(n));
    if (lock) { c.score += 7; c.items.push({ state: 'pass', html: `Lockfile: <code>${esc(lock.path)}</code>` }); }
    else if (!lockable) { c.score += 7; c.items.push({ state: 'info', html: 'No dependency manifest, so no lockfile needed' }); }
    else {
      c.items.push({ state: 'fail', html: 'No lockfile' });
      const pm = ctx.stack.pm;
      c.fixes.push({
        points: 7, title: 'Commit a lockfile',
        html: 'Without one, every checkout can resolve different dependency versions, so an agent can see failures that nobody else does, and cannot reproduce yours.',
        snippet: pm ? `${pm === 'npm' ? 'npm install' : pm + ' install'}   # then commit the ${pm === 'npm' ? 'package-lock.json' : pm === 'pnpm' ? 'pnpm-lock.yaml' : pm === 'yarn' ? 'yarn.lock' : 'lockfile'} it creates`
          : ctx.has('Cargo.toml') ? 'cargo generate-lockfile   # then commit Cargo.lock'
          : ctx.has('pyproject.toml') ? 'uv lock   # or: poetry lock. Then commit the lockfile'
          : 'Generate your package manager\'s lockfile and commit it',
      });
    }
    // CI
    const ci = ctx.find(CI_RE);
    if (ci.length) { c.score += 7; c.items.push({ state: 'pass', html: `CI: <code>${esc(ci[0])}</code>${ci.length > 1 ? ` and ${ci.length - 1} more` : ''}` }); }
    else {
      c.items.push({ state: 'fail', html: 'No CI config' });
      c.fixes.push({ points: 7, title: 'Run tests in CI', html: "CI catches what an agent's change broke before it merges, even if the agent never ran the tests. One GitHub Actions workflow that runs your test command is enough.", snippet: ciSnippet(ctx.stack) });
    }
    // linter
    const lintFile = ctx.all.find((f) => !f.path.includes('/') && LINT_FILES.some((re) => re.test(f.path)));
    const py = ctx.text('pyproject.toml');
    const pkgLint = ctx.pkg && (ctx.pkg.eslintConfig || (ctx.pkg.scripts && ctx.pkg.scripts.lint) || (ctx.pkg.devDependencies && (ctx.pkg.devDependencies.eslint || ctx.pkg.devDependencies['@biomejs/biome'])));
    const pyLint = /\[tool\.(ruff|flake8|pylint|black)\b/.test(py);
    const builtIn = ctx.has('go.mod') || ctx.has('Cargo.toml');
    if (lintFile) { c.score += 6; c.items.push({ state: 'pass', html: `Linter config: <code>${esc(lintFile.path)}</code>` }); }
    else if (pkgLint || pyLint) { c.score += 6; c.items.push({ state: 'pass', html: pkgLint ? 'Lint script in package.json' : 'Linter configured in pyproject.toml' }); }
    else if (ctx.stack.lint && !builtIn) { c.score += 6; c.items.push({ state: 'pass', html: `Lint command: <code>${esc(ctx.stack.lint)}</code>` }); }
    else if (builtIn) { c.score += 3; c.items.push({ state: 'part', html: 'Only the toolchain defaults (<code>go vet</code> / <code>cargo clippy</code>) with no config' }); c.fixes.push({ points: 3, title: 'Configure the linter', html: 'Commit a lint config so the agent and CI agree on what is allowed.', snippet: ctx.has('go.mod') ? '# .golangci.yml\nlinters:\n  enable: [govet, staticcheck, errcheck]' : '# clippy.toml / CI step\ncargo clippy -- -D warnings' }); }
    else {
      c.items.push({ state: 'fail', html: 'No linter or formatter config' });
      c.fixes.push({ points: 6, title: 'Add a linter', html: 'A linter gives the agent fast, mechanical feedback on its own edits, so style and bug patterns get fixed before a human sees them.', snippet: lintSnippet(ctx) });
    }
    return c;
  }

  function ciSnippet(s) {
    const setup = s.pm ? `      - uses: actions/setup-node@v4\n        with: { node-version: 22 }\n      - run: ${s.install}\n` : s.install ? `      - run: ${s.install}\n` : '';
    return `# .github/workflows/test.yml\nname: test\non: [push, pull_request]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n${setup}      - run: ${s.test || '<your test command>'}`;
  }

  function lintSnippet(ctx) {
    const k = ctx.mainKind;
    if (k === 'py') return '# pyproject.toml\n[tool.ruff]\nline-length = 100\n\n[tool.ruff.lint]\nselect = ["E", "F", "I", "B"]';
    if (k === 'ts' || k === 'js' || k === 'vue') return '# one-time setup\nnpm install -D eslint @eslint/js\n\n// eslint.config.js\nimport js from "@eslint/js";\nexport default [js.configs.recommended];';
    if (k === 'rb') return '# .rubocop.yml\nAllCops:\n  NewCops: enable';
    return '# .editorconfig\nroot = true\n\n[*]\nindent_style = space\nindent_size = 2\nend_of_line = lf\ninsert_final_newline = true';
  }

  // ---------- AGENTS.md generator ----------
  function generateAgentsMd(ctx) {
    const s = ctx.stack;
    const desc = ctx.meta.description ? String(ctx.meta.description).trim() : 'TODO: one or two sentences on what this project does and who uses it.';
    const dirs = ctx.topDirs.filter((d) => !d.startsWith('.') && !IGNORED_DIRS.has(d.toLowerCase())).slice(0, 10);
    const out = ['# AGENTS.md', '', desc, ''];
    if (ctx.mainLang) out.push(`Main language: ${ctx.mainLang}.`, '');
    out.push('## Setup', '', '```sh', s.install || 'TODO: install command', '```', '');
    out.push(commandsSnippet(s), '');
    out.push('Run the tests before saying a change is done. If you add behavior, add a test for it.', '');
    out.push('## Layout', '');
    if (dirs.length) for (const d of dirs) out.push(`- \`${d}/\`: TODO`);
    else out.push('- TODO: describe the main files and folders');
    const big = (ctx.hogs || []).slice(0, 3);
    if (big.length) out.push('', '## Large files', '', 'Do not read these whole. Search them or read a line range instead:', '', ...big.map((h) => `- \`${h.path}\``));
    out.push('', '## Conventions', '', '- TODO: naming, formatting, error handling', '- TODO: patterns to copy, and patterns to avoid', '- TODO: anything an outsider would get wrong', '');
    return out.join('\n');
  }

  // ---------- orchestration ----------
  function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  function analyze(input) {
    const ctx = buildCtx(input);
    // Order matters: types sets mainLang, which the linter fix and AGENTS.md use.
    const cats = [checkAgents(ctx), checkTests(ctx), checkTypes(ctx), checkReadme(ctx), checkContext(ctx), checkHygiene(ctx)];
    for (const c of cats) c.score = Math.round(clamp(c.score, 0, c.max));
    const total = cats.reduce((s, c) => s + c.score, 0);
    const fixes = cats
      .flatMap((c) => c.fixes.map((f) => ({ ...f, points: Math.round(f.points), cat: c.name, catId: c.id })))
      .sort((a, b) => b.points - a.points);
    return { ctx, cats, total, grade: gradeFor(total), fixes, hogs: ctx.hogs, agentsMd: generateAgentsMd(ctx) };
  }

  return {
    parseRepo, gradeFor, wanted, buildCtx, analyze, generateAgentsMd, detectStack, contextHogs, isTest, esc,
    checks: { checkAgents, checkTests, checkTypes, checkReadme, checkContext, checkHygiene },
    LARGE_BYTES, HUGE_BYTES,
  };
});
