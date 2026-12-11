'use strict';
/*
 * The ocean behind the page: a school of fish, rising bubbles and slow light rays.
 * Fish keep loosely together, drift away from the cursor, and the school grows with the repo's score.
 * Honors prefers-reduced-motion by drawing a single still frame.
 */
(function () {
  const cv = document.getElementById('ocean');
  const ctx = cv.getContext('2d');
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const COLORS = ['#ff9a76', '#ff9a76', '#f3d98b', '#6ee7c8', '#cfeee8', '#ffb38a'];

  let W = 0, H = 0, dpr = 1;
  let fish = [], bubbles = [];
  let target = 12;
  const mouse = { x: -9999, y: -9999 };

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth; H = window.innerHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  const rand = (a, b) => a + Math.random() * (b - a);

  function newFish() {
    const depth = rand(0.35, 1);              // far (small, faint) to near (big, bright)
    const a = Math.random() * Math.PI * 2;
    return {
      x: rand(0, W), y: rand(H * 0.12, H * 0.95),
      vx: Math.cos(a), vy: Math.sin(a) * 0.3,
      size: 9 + depth * 15, depth, color: COLORS[(Math.random() * COLORS.length) | 0],
      phase: Math.random() * 6.28, born: 0,
    };
  }

  // Phones get a smaller school so the page stays calm and fast.
  const cap = () => (W < 700 ? 0.6 : 1);
  function setHealth(h) { target = Math.round((7 + h * h * 30) * cap()); }

  function step(t) {
    // grow or thin the school gradually
    if (fish.length < target && t % 6 < 1) fish.push(newFish());
    if (fish.length > target && t % 6 < 1) fish.pop();

    for (const f of fish) {
      let sx = 0, sy = 0, ax = 0, ay = 0, cx = 0, cy = 0, n = 0;
      for (const g of fish) {
        if (g === f) continue;
        const dx = g.x - f.x, dy = g.y - f.y, d2 = dx * dx + dy * dy;
        if (d2 < 130 * 130) {
          n++; ax += g.vx; ay += g.vy; cx += g.x; cy += g.y;
          if (d2 < 28 * 28) { sx -= dx; sy -= dy; }
        }
      }
      if (n) {
        f.vx += ((ax / n - f.vx) * 0.02) + ((cx / n - f.x) * 0.00035) + sx * 0.004;
        f.vy += ((ay / n - f.vy) * 0.02) + ((cy / n - f.y) * 0.00035) + sy * 0.004;
      }
      // wander
      const wob = Math.sin(t * 0.01 + f.phase) * 0.012;
      f.vy += wob;
      // shy of the cursor
      const mx = f.x - mouse.x, my = f.y - mouse.y, md = mx * mx + my * my;
      if (md < 120 * 120) { const k = 0.06 * (1 - Math.sqrt(md) / 120); f.vx += mx * k * 0.1; f.vy += my * k * 0.1; }
      // stay between the surface and the sand
      if (f.y < H * 0.1) f.vy += 0.02;
      if (f.y > H * 0.96) f.vy -= 0.02;
      // keep a steady cruising speed
      const sp = Math.hypot(f.vx, f.vy) || 1, want = 0.5 + f.depth * 0.9;
      f.vx += (f.vx / sp) * (want - sp) * 0.05; f.vy += (f.vy / sp) * (want - sp) * 0.05;
      f.x += f.vx; f.y += f.vy;
      if (f.x < -40) f.x = W + 40; else if (f.x > W + 40) f.x = -40;
    }

    if (Math.random() < 0.035 && bubbles.length < 28) {
      bubbles.push({ x: rand(0, W), y: H + 10, r: rand(1.5, 5), s: rand(0.3, 0.9), p: Math.random() * 6.28 });
    }
    for (const b of bubbles) { b.y -= b.s; b.x += Math.sin(b.y * 0.02 + b.p) * 0.3; }
    bubbles = bubbles.filter((b) => b.y > -10);
  }

  function drawFish(f, t) {
    const ang = Math.atan2(f.vy, f.vx);
    const wag = Math.sin(t * 0.18 + f.phase) * 0.35;
    const s = f.size;
    ctx.save();
    ctx.translate(f.x, f.y);
    ctx.rotate(ang);
    ctx.globalAlpha = 0.3 + f.depth * 0.55;
    ctx.fillStyle = f.color;
    ctx.beginPath();                          // body
    ctx.moveTo(s, 0);
    ctx.quadraticCurveTo(s * 0.2, -s * 0.62, -s * 0.7, -s * 0.12);
    ctx.lineTo(-s * 0.7, s * 0.12);
    ctx.quadraticCurveTo(s * 0.2, s * 0.62, s, 0);
    ctx.fill();
    ctx.save();                               // tail, wagging
    ctx.translate(-s * 0.68, 0);
    ctx.rotate(wag);
    ctx.beginPath();
    ctx.moveTo(0, 0); ctx.lineTo(-s * 0.62, -s * 0.42); ctx.lineTo(-s * 0.5, 0); ctx.lineTo(-s * 0.62, s * 0.42);
    ctx.closePath(); ctx.fill();
    ctx.restore();
    ctx.globalAlpha = Math.min(1, 0.3 + f.depth * 0.6);   // eye
    ctx.fillStyle = '#06232c';
    ctx.beginPath(); ctx.arc(s * 0.5, -s * 0.08, Math.max(0.8, s * 0.08), 0, 6.28); ctx.fill();
    ctx.restore();
  }

  function rays(t) {
    for (let i = 0; i < 4; i++) {
      const x = W * (0.15 + i * 0.24) + Math.sin(t * 0.004 + i * 1.7) * 60;
      const g = ctx.createLinearGradient(x, 0, x + 120, H * 0.85);
      g.addColorStop(0, 'rgba(160, 235, 220, 0.055)');
      g.addColorStop(1, 'rgba(160, 235, 220, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(x - 30, 0); ctx.lineTo(x + 50, 0); ctx.lineTo(x + 230, H * 0.85); ctx.lineTo(x + 40, H * 0.85);
      ctx.closePath(); ctx.fill();
    }
  }

  function draw(t) {
    ctx.clearRect(0, 0, W, H);
    rays(t);
    ctx.strokeStyle = 'rgba(207, 238, 232, 0.28)'; ctx.lineWidth = 1;
    for (const b of bubbles) { ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, 6.28); ctx.stroke(); }
    for (const f of fish.slice().sort((a, b) => a.depth - b.depth)) drawFish(f, t);
  }

  let t = 0, raf = 0;
  function frame() { t++; step(t); draw(t); raf = requestAnimationFrame(frame); }

  function start() {
    resize();
    fish = Array.from({ length: target }, newFish);
    if (still) { draw(0); return; }
    frame();
  }

  window.addEventListener('resize', () => { resize(); if (still) draw(0); });
  window.addEventListener('pointermove', (e) => { mouse.x = e.clientX; mouse.y = e.clientY; }, { passive: true });
  window.addEventListener('pointerleave', () => { mouse.x = mouse.y = -9999; });
  document.addEventListener('visibilitychange', () => {
    if (still) return;
    if (document.hidden) cancelAnimationFrame(raf); else { cancelAnimationFrame(raf); frame(); }
  });

  window.Ocean = {
    setHealth(h) {
      setHealth(Math.max(0, Math.min(1, h)));
      if (still) { fish = Array.from({ length: target }, newFish); draw(0); }
    },
  };
  setHealth(0.45);
  start();
})();
