/*
 * Unit tests for scoring.js. No dependencies.
 *   Node:    node tests.js
 *   Browser: open tests.html
 */
'use strict';
const A = typeof require === 'function' ? require('./scoring.js') : window.AgentReady;

const results = [];
function test(name, fn) {
  try { fn(); results.push({ name, ok: true }); }
  catch (e) { results.push({ name, ok: false, err: e.message }); }
}
function eq(actual, expected, msg) {
  if (actual !== expected) throw new Error(`${msg || 'expected equal'}: got ${JSON.stringify(actual)}, wanted ${JSON.stringify(expected)}`);
}
function ok(cond, msg) { if (!cond) throw new Error(msg || 'expected truthy'); }

// ---- fixture helpers ----
const f = (path, size = 1000) => ({ path, type: 'blob', size });
const d = (path) => ({ path, type: 'tree' });
const repo = (tree, texts = {}, meta = {}) => ({ meta: { owner: 'o', repo: 'r', branch: 'main', description: '', ...meta }, tree, texts });
const cat = (res, id) => res.cats.find((c) => c.id === id);
const longText = (n) => 'word '.repeat(n);

const GOOD_AGENTS = '# Agents\n\n## Commands\n- Test: `npm test`\n- Build: `npm run build`\n\n## Layout\nsrc/ holds the code. Conventions: small modules.\n' + longText(120);
const GOOD_README = '# Project\n\nDoes a thing.\n\n## Getting started\n\n```sh\nnpm install\nnpm test\n```\n\n' + longText(250);

// ---- parseRepo ----
test('parseRepo: owner/repo shorthand', () => {
  const p = A.parseRepo('vercel/next.js');
  eq(p.owner, 'vercel'); eq(p.repo, 'next.js'); eq(p.branch, null);
});
test('parseRepo: full URL with trailing slash and .git', () => {
  const p = A.parseRepo('https://github.com/psf/requests.git/');
  eq(p.owner, 'psf'); eq(p.repo, 'requests');
});
test('parseRepo: tree URL keeps branch (including slashes)', () => {
  const p = A.parseRepo('https://github.com/o/r/tree/feat/x');
  eq(p.branch, 'feat/x');
});
test('parseRepo: ssh remote', () => { eq(A.parseRepo('git@github.com:o/r.git').repo, 'r'); });
test('parseRepo: query strings and whitespace are ignored', () => { eq(A.parseRepo('  github.com/o/r?tab=readme  ').repo, 'r'); });
test('parseRepo: rejects junk', () => {
  eq(A.parseRepo(''), null, 'empty');
  eq(A.parseRepo('hello'), null, 'single word');
  eq(A.parseRepo('github.com/onlyowner'), null, 'no repo');
  eq(A.parseRepo('a/b c<script>'), null, 'bad chars');
  eq(A.parseRepo(null), null, 'null');
});

// ---- grade ----
test('gradeFor: boundaries', () => {
  eq(A.gradeFor(100), 'A'); eq(A.gradeFor(90), 'A'); eq(A.gradeFor(89), 'B'); eq(A.gradeFor(80), 'B');
  eq(A.gradeFor(79), 'C'); eq(A.gradeFor(70), 'C'); eq(A.gradeFor(69), 'D'); eq(A.gradeFor(60), 'D');
  eq(A.gradeFor(59), 'F'); eq(A.gradeFor(0), 'F');
});

// ---- agent instructions ----
test('agents: none found scores 0 and offers a 25-point fix', () => {
  const r = A.analyze(repo([f('README.md')]));
  eq(cat(r, 'agents').score, 0);
  eq(r.fixes.find((x) => x.title === 'Add an AGENTS.md file').points, 25);
});
test('agents: a good AGENTS.md scores full marks', () => {
  const r = A.analyze(repo([f('AGENTS.md')], { 'AGENTS.md': GOOD_AGENTS }));
  eq(cat(r, 'agents').score, 25);
});
test('agents: an empty AGENTS.md only gets credit for existing', () => {
  const r = A.analyze(repo([f('AGENTS.md')], { 'AGENTS.md': '# hi' }));
  ok(cat(r, 'agents').score <= 15, 'should be low, got ' + cat(r, 'agents').score);
  ok(cat(r, 'agents').score >= 12, 'should keep existence credit');
});
test('agents: .cursorrules, copilot-instructions and CLAUDE.md all count', () => {
  for (const p of ['.cursorrules', '.github/copilot-instructions.md', 'CLAUDE.md', '.cursor/rules/style.mdc']) {
    ok(cat(A.analyze(repo([f(p)], { [p]: GOOD_AGENTS })), 'agents').score >= 12, p + ' should count');
  }
});
test('agents: nested-only instructions get partial credit', () => {
  const s = cat(A.analyze(repo([f('packages/a/AGENTS.md')])), 'agents').score;
  ok(s > 0 && s < 12, 'partial, got ' + s);
});
test('agents: CLAUDE.md without AGENTS.md suggests a pointer file', () => {
  const r = A.analyze(repo([f('CLAUDE.md')], { 'CLAUDE.md': GOOD_AGENTS }));
  ok(r.fixes.some((x) => x.title === 'Add AGENTS.md alongside CLAUDE.md'));
});

// ---- test command ----
test('tests: package.json test script is detected as a command', () => {
  const r = A.analyze(repo([f('package.json'), f('src/a.js'), f('src/a.test.js'), f('src/b.test.js'), f('src/c.test.js')],
    { 'package.json': JSON.stringify({ scripts: { test: 'vitest run' } }) }));
  eq(r.ctx.stack.test, 'npm test'); eq(cat(r, 'tests').score, 20);
});
test('tests: the npm "no test specified" placeholder is not a test command', () => {
  const r = A.analyze(repo([f('package.json')], { 'package.json': JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }) }));
  eq(r.ctx.stack.test, undefined);
  eq(cat(r, 'tests').score, 0);
});
test('tests: pnpm repos get pnpm commands', () => {
  const r = A.analyze(repo([f('package.json'), f('pnpm-lock.yaml')], { 'package.json': JSON.stringify({ scripts: { test: 'jest', build: 'tsc' } }) }));
  eq(r.ctx.stack.test, 'pnpm test'); eq(r.ctx.stack.build, 'pnpm run build');
});
test('tests: Makefile test target is found', () => {
  const r = A.analyze(repo([f('Makefile')], { Makefile: 'build:\n\tgo build\n\ntest:\n\tgo test ./...\n' }));
  eq(r.ctx.stack.test, 'make test');
});
test('tests: Cargo and Go projects get built-in test commands', () => {
  eq(A.analyze(repo([f('Cargo.toml')])).ctx.stack.test, 'cargo test');
  eq(A.analyze(repo([f('go.mod')])).ctx.stack.test, 'go test ./...');
});
test('tests: pytest is inferred from test files', () => {
  const r = A.analyze(repo([f('pyproject.toml'), f('tests/test_a.py'), f('src/a.py')]));
  eq(r.ctx.stack.test, 'pytest');
});
test('tests: test file detection', () => {
  for (const p of ['src/a.test.ts', 'tests/foo.py', 'pkg/x_test.go', 'spec/a_spec.rb', 'src/__tests__/a.js', 'FooTests.java']) ok(A.isTest(p), p);
  for (const p of ['src/attest.ts', 'src/latest.js', 'contest/readme.md']) ok(!A.isTest(p), p + ' is not a test');
});
test('tests: few tests earns partial credit and a fix', () => {
  const r = A.analyze(repo([f('Makefile'), f('a.py'), f('tests/test_a.py')], { Makefile: 'test:\n\tpytest\n' }));
  eq(cat(r, 'tests').score, 16);
  ok(r.fixes.some((x) => x.title === 'Add more tests'));
});

// ---- types ----
test('types: all-TypeScript with strict scores full', () => {
  const r = A.analyze(repo([f('tsconfig.json'), f('src/a.ts', 5000), f('src/b.ts', 5000)], { 'tsconfig.json': '{"compilerOptions":{"strict":true}}' }));
  eq(cat(r, 'types').score, 15);
});
test('types: plain JavaScript scores 0 and recommends TypeScript', () => {
  const r = A.analyze(repo([f('src/a.js', 5000), f('src/b.js', 5000)]));
  eq(cat(r, 'types').score, 0);
  ok(r.fixes.some((x) => /TypeScript/.test(x.title)));
});
test('types: TypeScript with strict:false is not full marks', () => {
  const r = A.analyze(repo([f('tsconfig.json'), f('a.ts', 5000)], { 'tsconfig.json': '{"compilerOptions":{"strict":false}}' }));
  ok(cat(r, 'types').score < 15);
  ok(r.fixes.some((x) => x.title === 'Turn on TypeScript strict mode'));
});
test('types: Python without a checker gets partial, with mypy config gets full', () => {
  const plain = A.analyze(repo([f('a.py', 5000)]));
  const typed = A.analyze(repo([f('a.py', 5000), f('pyproject.toml')], { 'pyproject.toml': '[tool.mypy]\nstrict = true' }));
  ok(cat(plain, 'types').score < 15 && cat(plain, 'types').score > 0, 'partial');
  eq(cat(typed, 'types').score, 15);
});
test('types: statically typed languages score full', () => {
  eq(cat(A.analyze(repo([f('main.go', 9000), f('lib.rs', 9000)])), 'types').score, 15);
});
test('types: ignores vendored and generated code', () => {
  const r = A.analyze(repo([f('src/a.ts', 5000), f('tsconfig.json'), f('node_modules/x/a.js', 900000), f('dist/out.js', 900000)], { 'tsconfig.json': '{"compilerOptions":{"strict":true}}' }));
  eq(cat(r, 'types').score, 15);
});
test('types: JS tooling config files do not drag down a TypeScript repo', () => {
  const r = A.analyze(repo([f('tsconfig.json'), f('src/a.ts', 3000), f('eslint.config.js', 3000), f('vite.config.mjs', 3000), f('.eslintrc.cjs', 3000)], { 'tsconfig.json': '{"compilerOptions":{"strict":true}}' }));
  eq(cat(r, 'types').score, 15);
});
test('types: a real JS source file named like config is still just JS', () => {
  const r = A.analyze(repo([f('src/config.js', 5000), f('src/app.js', 5000)]));
  eq(cat(r, 'types').score, 0);
});
test('types: repo with no source code is not penalised', () => {
  eq(cat(A.analyze(repo([f('README.md'), f('docs/a.md')])), 'types').score, 15);
});

// ---- README ----
test('readme: missing scores 0', () => { eq(cat(A.analyze(repo([f('src/a.js')])), 'readme').score, 0); });
test('readme: good README scores full', () => {
  eq(cat(A.analyze(repo([f('README.md')], { 'README.md': GOOD_README })), 'readme').score, 10);
});
test('readme: one-liner gets only existence credit', () => {
  const s = cat(A.analyze(repo([f('README.md')], { 'README.md': '# x\nhi' })), 'readme').score;
  ok(s <= 3, 'got ' + s);
});
test('readme: long but no setup section loses those points', () => {
  const r = A.analyze(repo([f('README.md')], { 'README.md': '# Thing\n\n' + longText(400) }));
  ok(cat(r, 'readme').score < 10);
  ok(r.fixes.some((x) => /Getting started/.test(x.title)));
});

// ---- context hogs ----
test('context: no big files is a clean 10', () => {
  const r = A.analyze(repo([f('a.js', 2000)]));
  eq(cat(r, 'context').score, 10); eq(r.hogs.length, 0);
});
test('context: lists worst files first with sizes and levels', () => {
  const r = A.analyze(repo([f('small.js', 50 * 1024), f('big.js', 300 * 1024), f('mid.md', 60 * 1024)]));
  eq(r.hogs[0].path, 'big.js'); eq(r.hogs[0].level, 'huge'); eq(r.hogs[0].tokens, Math.round(300 * 1024 / 4));
  eq(r.hogs.length, 3); eq(r.hogs[2].path, 'small.js'); eq(r.hogs[2].level, 'large');
});
test('context: huge files cost more than large ones', () => {
  eq(cat(A.analyze(repo([f('a.js', 150 * 1024)])), 'context').score, 7);
  eq(cat(A.analyze(repo([f('a.js', 50 * 1024)])), 'context').score, 9);
});
test('context: score never goes below 0', () => {
  const tree = Array.from({ length: 10 }, (_, i) => f(`f${i}.js`, 500 * 1024));
  eq(cat(A.analyze(repo(tree)), 'context').score, 0);
});
test('context: lockfiles, minified bundles and vendored dirs are not hogs', () => {
  const r = A.analyze(repo([f('package-lock.json', 900000), f('app.min.js', 900000), f('vendor/lib.js', 900000), f('yarn.lock', 900000)]));
  eq(r.hogs.length, 0);
});
test('context: images and binaries are not hogs', () => {
  eq(A.analyze(repo([f('logo.png', 900000), f('video.mp4', 9000000)])).hogs.length, 0);
});

// ---- lockfile / CI / linter ----
test('hygiene: lockfile + CI + linter scores full', () => {
  const r = A.analyze(repo([f('package.json'), f('package-lock.json'), f('.github/workflows/ci.yml'), f('eslint.config.js')], { 'package.json': '{}' }));
  eq(cat(r, 'hygiene').score, 20);
});
test('hygiene: a package.json project with nothing else scores 0 and gets three fixes', () => {
  const r = A.analyze(repo([f('package.json')], { 'package.json': '{}' }));
  eq(cat(r, 'hygiene').score, 0);
  const titles = r.fixes.map((x) => x.title);
  ok(titles.includes('Commit a lockfile') && titles.includes('Run tests in CI') && titles.includes('Add a linter'), titles.join(' | '));
});
test('hygiene: no manifest means no lockfile is demanded', () => {
  const r = A.analyze(repo([f('index.html')]));
  ok(!r.fixes.some((x) => x.title === 'Commit a lockfile'));
});
test('hygiene: Python linter configured in pyproject.toml is recognised', () => {
  const r = A.analyze(repo([f('pyproject.toml'), f('uv.lock')], { 'pyproject.toml': '[tool.ruff]\nline-length=100' }));
  ok(!r.fixes.some((x) => x.title === 'Add a linter'));
});
test('hygiene: .editorconfig alone is not a linter', () => {
  const r = A.analyze(repo([f('.editorconfig'), f('a.js', 2000)]));
  ok(r.fixes.some((x) => x.title === 'Add a linter'));
});
test('hygiene: Go gets partial linter credit for built-in vet', () => {
  const r = A.analyze(repo([f('go.mod'), f('go.sum'), f('.github/workflows/t.yml')]));
  eq(cat(r, 'hygiene').score, 17);
});
test('hygiene: other CI systems count', () => {
  for (const p of ['.gitlab-ci.yml', '.circleci/config.yml', 'Jenkinsfile']) {
    ok(!A.analyze(repo([f(p)])).fixes.some((x) => x.title === 'Run tests in CI'), p);
  }
});
test('hygiene: CI fix snippet uses the detected test command', () => {
  const r = A.analyze(repo([f('package.json')], { 'package.json': JSON.stringify({ scripts: { test: 'jest' } }) }));
  ok(r.fixes.find((x) => x.title === 'Run tests in CI').snippet.includes('npm test'));
});

// ---- totals, grades and fix ordering ----
test('total: category maxes sum to exactly 100', () => {
  eq(A.analyze(repo([f('a.js')])).cats.reduce((s, c) => s + c.max, 0), 100);
});
test('total: a thoroughly ready repo gets an A', () => {
  const r = A.analyze(repo(
    [f('AGENTS.md'), f('README.md'), f('package.json'), f('package-lock.json'), f('tsconfig.json'), f('eslint.config.js'),
      f('.github/workflows/ci.yml'), f('src/a.ts', 8000), f('src/a.test.ts'), f('src/b.test.ts'), f('src/c.test.ts')],
    { 'AGENTS.md': GOOD_AGENTS, 'README.md': GOOD_README, 'package.json': JSON.stringify({ scripts: { test: 'vitest run' } }), 'tsconfig.json': '{"compilerOptions":{"strict":true}}' }));
  eq(r.total, 100); eq(r.grade, 'A'); eq(r.fixes.filter((x) => x.points >= 1).length, 0);
});
test('total: an empty-ish repo gets an F', () => {
  const r = A.analyze(repo([f('main.js', 3000)]));
  eq(r.grade, 'F'); ok(r.total < 40, 'got ' + r.total);
});
test('total: fixes come back sorted by points, biggest first', () => {
  const r = A.analyze(repo([f('package.json'), f('a.js', 5000)], { 'package.json': '{}' }));
  for (let i = 1; i < r.fixes.length; i++) ok(r.fixes[i - 1].points >= r.fixes[i].points, `order broke at ${i}`);
  eq(r.fixes[0].title, 'Add an AGENTS.md file');
});
test('total: fixing the top fix raises the score by its stated points', () => {
  const before = A.analyze(repo([f('README.md')], { 'README.md': GOOD_README }));
  const after = A.analyze(repo([f('README.md'), f('AGENTS.md')], { 'README.md': GOOD_README, 'AGENTS.md': GOOD_AGENTS }));
  eq(after.total - before.total, before.fixes[0].points);
});
test('total: an empty tree does not crash', () => {
  const r = A.analyze(repo([]));
  ok(r.total >= 0 && r.total <= 100);
});

// ---- generator ----
test('generator: fills in detected commands and folders', () => {
  const r = A.analyze(repo([d('src'), d('tests'), d('node_modules'), d('.github'), f('package.json'), f('pnpm-lock.yaml'), f('src/a.ts')],
    { 'package.json': JSON.stringify({ scripts: { test: 'vitest', build: 'tsc', lint: 'eslint .' } }) }, { description: 'A cool tool' }));
  const md = r.agentsMd;
  ok(md.startsWith('# AGENTS.md'), 'title');
  ok(md.includes('A cool tool'), 'description');
  ok(md.includes('`pnpm install`') && md.includes('`pnpm test`') && md.includes('`pnpm run build`') && md.includes('`pnpm run lint`'), 'commands');
  ok(md.includes('`src/`') && md.includes('`tests/`'), 'folders');
  ok(!md.includes('node_modules') && !md.includes('.github'), 'skips noise dirs');
  ok(md.includes('Main language: TypeScript'), 'language');
});
test('generator: unknown projects get TODO placeholders, not made-up commands', () => {
  const md = A.analyze(repo([f('thing.xyz')])).agentsMd;
  ok(md.includes('TODO: install command') && md.includes('Test: `TODO`'));
});
test('generator: warns about the biggest files', () => {
  const md = A.analyze(repo([f('huge.js', 400 * 1024)])).agentsMd;
  ok(md.includes('## Large files') && md.includes('`huge.js`'));
});

// ---- wanted() ----
test('wanted: asks for the key root files and the largest README', () => {
  const w = A.wanted([f('README.md', 100), f('docs/README.md', 9000), f('package.json'), f('AGENTS.md'), f('src/a.js'), f('Makefile')]);
  ok(w.includes('package.json') && w.includes('AGENTS.md') && w.includes('README.md') && w.includes('Makefile'));
  ok(!w.includes('src/a.js') && !w.includes('docs/README.md'));
});
test('wanted: never asks for more than 16 files', () => {
  const tree = Array.from({ length: 40 }, (_, i) => f(`.cursor/rules/r${i}.mdc`));
  ok(A.wanted(tree).length <= 16);
});

// ---- report ----
const failed = results.filter((r) => !r.ok);
if (typeof document !== 'undefined') {
  const el = document.getElementById('out');
  el.innerHTML = `<h2 class="${failed.length ? 'bad' : 'good'}">${results.length - failed.length} / ${results.length} passed</h2>` +
    results.map((r) => `<div class="t ${r.ok ? 'pass' : 'fail'}"><b>${r.ok ? '✓' : '✕'}</b> ${A.esc(r.name)}${r.ok ? '' : `<pre>${A.esc(r.err)}</pre>`}</div>`).join('');
  document.title = `${failed.length ? 'FAIL' : 'PASS'} ${results.length - failed.length}/${results.length}`;
  window.__testResults = { total: results.length, failed: failed.map((r) => ({ name: r.name, err: r.err })) };
} else {
  for (const r of results) console.log(`${r.ok ? '  ok  ' : ' FAIL '} ${r.name}${r.ok ? '' : '\n        ' + r.err}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exit(1);
}
