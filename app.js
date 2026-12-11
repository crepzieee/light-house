'use strict';
/* Shoal UI: fetches public GitHub data, hands it to scoring.js, renders the result. */
(function () {
  const A = window.AgentReady;
  const $ = (s) => document.querySelector(s);
  const esc = A.esc;
  const kb = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.round(n / 1024) + ' KB');
  const tok = (n) => '≈' + (n >= 1000 ? Math.round(n / 1000) + 'k' : n) + ' tokens';

  class UserError extends Error {}

  // ---------- GitHub access ----------
  async function api(path) {
    let res;
    try {
      res = await fetch('https://api.github.com' + path, { headers: { Accept: 'application/vnd.github+json' } });
    } catch {
      throw new UserError("Couldn't reach GitHub. Check your connection and try again.");
    }
    if (res.ok) return res.json();
    const remaining = res.headers.get('x-ratelimit-remaining');
    if ((res.status === 403 || res.status === 429) && (remaining === '0' || res.status === 429)) {
      const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000;
      const mins = reset ? Math.max(1, Math.ceil((reset - Date.now()) / 60000)) : null;
      throw new UserError(`GitHub limits anonymous requests to 60 an hour per network, and they are used up. ${mins ? `Try again in about ${mins} minute${mins > 1 ? 's' : ''}.` : 'Try again later.'} Repos you checked recently still load instantly.`);
    }
    if (res.status === 404) throw new UserError("Couldn't find that repo. Check the spelling. Only public repos can be checked.");
    if (res.status === 409) throw new UserError('That repo is empty, so there is nothing to check yet.');
    throw new UserError(`GitHub returned an error (${res.status}). Try again in a moment.`);
  }

  async function raw(owner, repo, branch, path) {
    const enc = (s) => s.split('/').map(encodeURIComponent).join('/');
    try {
      const res = await fetch(`https://raw.githubusercontent.com/${owner}/${repo}/${enc(branch)}/${enc(path)}`);
      return res.ok ? (await res.text()).slice(0, 300000) : null;
    } catch {
      return null;
    }
  }

  // Cache fetched data for 15 minutes so a refresh or share link does not burn the 60-an-hour quota.
  const CACHE_MS = 15 * 60 * 1000;
  const cacheKey = (o, r, b) => `shoal:${o}/${r}@${b || ''}`.toLowerCase();
  const cacheGet = (k) => { try { const v = JSON.parse(localStorage.getItem(k)); return v && Date.now() - v.t < CACHE_MS ? v.data : null; } catch { return null; } };
  const cacheSet = (k, data) => { try { localStorage.setItem(k, JSON.stringify({ t: Date.now(), data })); } catch { /* storage full or blocked: fine */ } };

  async function load(inputText, onStep) {
    const p = A.parseRepo(inputText);
    if (!p) throw new UserError('Paste a GitHub repo link like https://github.com/owner/repo, or just owner/repo.');
    const key = cacheKey(p.owner, p.repo, p.branch);
    const cached = cacheGet(key);
    if (cached) return cached;

    onStep('Looking up the repo…');
    const m = await api(`/repos/${p.owner}/${p.repo}`);
    const branch = p.branch || m.default_branch;
    onStep('Reading the file list…');
    const t = await api(`/repos/${m.owner.login}/${m.name}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
    const tree = t.tree.map((e) => ({ path: e.path, type: e.type, size: e.size || 0 }));
    onStep('Reading key files…');
    const paths = A.wanted(tree);
    const bodies = await Promise.all(paths.map((x) => raw(m.owner.login, m.name, branch, x)));
    const texts = {};
    paths.forEach((x, i) => { if (bodies[i] != null) texts[x] = bodies[i]; });
    const data = {
      meta: { owner: m.owner.login, repo: m.name, branch, description: m.description || '', html_url: m.html_url },
      tree, truncated: !!t.truncated, texts,
    };
    cacheSet(key, data);
    return data;
  }

  // ---------- rendering ----------
  const ICON = { pass: '✓', part: '!', fail: '✕', info: '·' };
  const band = (frac) => (frac >= 0.9 ? 'good' : frac >= 0.6 ? 'ok' : 'bad');
  const WAVE = 'M0 8 Q15 0 30 8 T60 8 T90 8 T120 8 T150 8 T180 8 T210 8 T240 8 V160 H0 Z';

  // A round tank that fills with water up to the score.
  function tank(score, grade) {
    return `<div class="tank band-${band(score / 100)}">
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <defs><clipPath id="tank-clip"><circle cx="60" cy="60" r="57"/></clipPath></defs>
        <circle class="rim" cx="60" cy="60" r="58"/>
        <g clip-path="url(#tank-clip)"><g class="level" data-score="${score}" style="transform:translateY(124px)">
          <path class="water w1" d="${WAVE}"/><path class="water w2" d="${WAVE}" style="transform:translateX(-30px)"/>
        </g></g>
      </svg>
      <div class="tank-in"><div class="grade">${grade}</div><div class="pts">${score} / 100</div></div>
    </div>`;
  }

  const VERDICT = {
    A: 'AI agents should do great here.',
    B: 'Solid. A few fixes will make agents more reliable.',
    C: "Agents will get by, but they'll guess in places.",
    D: 'Agents will guess a lot here, and some changes will go wrong.',
    F: 'Agents will struggle here. Start at the top of the list.',
  };

  function render(res) {
    const { ctx, cats, total, grade, fixes, hogs, agentsMd } = res;
    const m = ctx.meta;
    const full = `${m.owner}/${m.repo}`;
    const real = fixes.filter((f) => f.points >= 1);
    const tips = fixes.filter((f) => f.points < 1);
    const gain = Math.min(real.reduce((s, f) => s + f.points, 0), 100 - total);
    const site = location.origin + location.pathname;
    const color = { A: 'brightgreen', B: 'green', C: 'yellow', D: 'orange', F: 'red' }[grade];
    const badgeUrl = `https://img.shields.io/badge/AI--ready-${grade}%20${total}%2F100-${color}`;
    const badgeMd = `[![AI-ready: ${grade} ${total}/100](${badgeUrl})](${site}?repo=${encodeURIComponent(full)})`;
    const needsAgents = !ctx.agentRoot.length;

    const fixHtml = (f) => `
      <li class="fix ${f.points < 1 ? 'tip' : ''}">
        <div class="gain">${f.points < 1 ? 'tip' : `+${f.points}`}${f.points < 1 ? '' : '<small>points</small>'}</div>
        <div>
          <h4>${esc(f.title)}</h4>
          <p>${f.html}${f.link ? ` <a href="${f.link}">See the starter file ↓</a>` : ''}</p>
          ${f.files ? `<ul class="files">${f.files.map((x) => `<li><code>${esc(x.path)}</code> ${kb(x.size)}</li>`).join('')}</ul>` : ''}
          ${f.snippet ? `<div class="code-wrap"><pre>${esc(f.snippet)}</pre><button class="copy" type="button" data-copy-text="${esc(f.snippet)}">Copy</button></div>` : ''}
        </div>
      </li>`;

    const hogRows = hogs.slice(0, 10).map((h) => `
      <tr><td class="path"><code>${esc(h.path)}</code></td><td class="num">${kb(h.size)}</td><td class="num">${tok(h.tokens)}</td>
      <td class="num ${h.level}">${h.level === 'huge' ? 'huge' : 'large'}</td></tr>`).join('');

    $('#results').innerHTML = `
      <div class="panel summary">
        ${tank(total, grade)}
        <div class="sum-text">
          <h2><a href="${esc(m.html_url)}" target="_blank" rel="noopener">${esc(full)}</a></h2>
          ${m.description ? `<p class="desc">${esc(m.description)}</p>` : ''}
          <p class="verdict">${VERDICT[grade]}</p>
          ${gain > 0 ? `<p class="hint">The fixes below are worth up to <b>+${gain}</b> points.</p>` : ''}
        </div>
      </div>

      <h2 class="sec">Breakdown</h2>
      <div>
        ${cats.map((c) => `
          <details class="cat band-${band(c.score / c.max)}">
            <summary><span class="nm">${esc(c.name)}</span><span class="bar"><i style="width:${(c.score / c.max) * 100}%"></i></span><span class="sc">${c.score}<small>/${c.max}</small></span></summary>
            <ul class="checks">${c.items.map((i) => `<li class="${i.state}"><span class="ic">${ICON[i.state]}</span><span>${i.html}</span></li>`).join('')}</ul>
          </details>`).join('')}
      </div>

      <h2 class="sec">What to fix</h2>
      <p class="sec-sub">${real.length ? 'Biggest gain first. Snippets are ready to paste.' : ''}</p>
      ${real.length || tips.length
        ? `<ol class="fixes">${real.map(fixHtml).join('')}${tips.map(fixHtml).join('')}</ol>`
        : '<p class="fix-none">Nothing to fix. Agents have what they need here.</p>'}

      <h2 class="sec">Files that eat context</h2>
      <p class="sec-sub">Opening a file this big uses a large share of an agent's working memory. Estimated at about 4 characters per token.</p>
      ${hogs.length
        ? `<div class="table-wrap"><table><thead><tr><th>File</th><th class="num">Size</th><th class="num">Cost</th><th></th></tr></thead><tbody>${hogRows}</tbody></table></div>
           ${hogs.length > 10 ? `<p class="more">and ${hogs.length - 10} more over 40 KB</p>` : ''}`
        : '<p class="fix-none">No source or doc file is over 40 KB.</p>'}

      <div id="generator">
        <h2 class="sec">${needsAgents ? 'Your starter AGENTS.md' : 'An AGENTS.md template'}</h2>
        <p class="sec-sub">${needsAgents ? 'Filled in from what was found in this repo. Replace the TODOs and commit it to the root.' : 'You already have agent instructions. This template, built the same way, is here to compare.'}</p>
        <div class="code-wrap"><pre id="agents-md">${esc(agentsMd)}</pre></div>
        <div class="row">
          <button class="btn" type="button" data-copy-id="agents-md">Copy</button>
          <button class="btn ghost" type="button" id="dl">Download</button>
        </div>
      </div>

      <h2 class="sec">Badge</h2>
      <div class="badge">
        <img src="${esc(badgeUrl)}" alt="AI-ready: ${grade} ${total}/100">
        <code id="badge-md">${esc(badgeMd)}</code>
        <button class="btn ghost" type="button" data-copy-id="badge-md">Copy</button>
      </div>`;

    $('#results').hidden = false;
    document.body.classList.add('has-results');
    // Fill the tank on the next frame so the water visibly rises, and grow the school to match.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const lvl = document.querySelector('.tank .level');
      if (lvl) lvl.style.transform = `translateY(${Math.round(112 - (total / 100) * 108)}px)`;
    }));
    if (window.Ocean) window.Ocean.setHealth(total / 100);

    $('#dl').onclick = () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([agentsMd], { type: 'text/markdown' }));
      a.download = 'AGENTS.md';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    const flash = (b) => { const old = b.textContent; b.textContent = 'Copied'; setTimeout(() => (b.textContent = old), 1400); };
    const copy = async (text, b) => { try { await navigator.clipboard.writeText(text); flash(b); } catch { /* blocked: text stays selectable */ } };
    document.querySelectorAll('[data-copy-id]').forEach((b) => { b.onclick = () => copy($('#' + b.dataset.copyId).textContent, b); });
    document.querySelectorAll('[data-copy-text]').forEach((b) => { b.onclick = () => copy(b.dataset.copyText, b); });
  }

  // ---------- wiring ----------
  let busy = false;
  async function run(input, { scroll = true } = {}) {
    if (busy) return;
    busy = true;
    const status = $('#status'), btn = $('#go');
    status.className = 'status';
    btn.disabled = true;
    try {
      const data = await load(input, (msg) => { status.textContent = msg; });
      status.textContent = '';
      const res = A.analyze(data);
      render(res);
      history.replaceState(null, '', `?repo=${encodeURIComponent(data.meta.owner + '/' + data.meta.repo)}`);
      document.title = `${res.grade} (${res.total}/100) · ${data.meta.owner}/${data.meta.repo} · Shoal`;
      // Only jump down when someone just submitted; a shared ?repo= link should open at the top.
      if (scroll) $('#results').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      status.className = 'status error';
      status.textContent = err instanceof UserError ? err.message : 'Something went wrong while checking this repo. Try again in a moment.';
      if (!(err instanceof UserError)) console.error(err);
    } finally {
      busy = false;
      btn.disabled = false;
    }
  }

  $('#form').addEventListener('submit', (e) => { e.preventDefault(); run($('#repo').value); });
  document.querySelectorAll('.chip').forEach((b) => b.addEventListener('click', () => { $('#repo').value = b.dataset.repo; run(b.dataset.repo); }));
  const initial = new URLSearchParams(location.search).get('repo');
  if (initial) { $('#repo').value = initial; run(initial, { scroll: false }); }
})();
