// render.js — all canvas drawing: procedural ice, house rings, stones with
// shadows and handles, brush-sweep trails, the HUD and full-screen overlays.
// Everything here is a pure function of the state passed in.

import { SHEET_W, SHEET_H, HOUSE, RING_RADII, BUTTON_R, STONE_R, HOG_FRONT, HOG_BACK, THROW_Y, THROW_Y_B, MIN_SPEED, MAX_SPEED, FRICTION, SWEEP_FRICTION } from './physics.js';

export const LINE_X = 760;           // left edge of the side panel in a 1280x800 view
export const TEAM = {
  player: { name: 'RED', color: '#d7263d', dark: '#8f1426', light: '#ff7a8a', glow: 'rgba(215,38,61,0.55)', text: '#ffd9de' },
  ai: { name: 'BLUE', color: '#1e6fd9', dark: '#0f3f82', light: '#7ab6ff', glow: 'rgba(30,111,217,0.55)', text: '#d6e6ff' },
};

// Deterministic pseudo-random so the ice texture never changes between frames.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Pre-rendered ice sheet: pebbled texture, a soft sheen, faint scrape lines.
let iceCache = null;
export function buildIceTexture() {
  if (iceCache) return iceCache;
  const c = document.createElement('canvas');
  c.width = SHEET_W; c.height = SHEET_H;
  const g = c.getContext('2d');
  const rnd = mulberry32(20261228);

  const base = g.createLinearGradient(0, 0, SHEET_W, SHEET_H);
  base.addColorStop(0, '#dfeaf2');
  base.addColorStop(0.45, '#eef5fa');
  base.addColorStop(0.75, '#e3eef6');
  base.addColorStop(1, '#d7e5ef');
  g.fillStyle = base;
  g.fillRect(0, 0, SHEET_W, SHEET_H);

  // Broad diagonal sheen streaks.
  for (let i = 0; i < 26; i++) {
    const x = rnd() * SHEET_W, w = 30 + rnd() * 120;
    const grad = g.createLinearGradient(x, 0, x + w, SHEET_H * 0.4);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.5, `rgba(255,255,255,${0.10 + rnd() * 0.16})`);
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.save();
    g.translate(x, 0);
    g.rotate(-0.38);
    g.fillRect(-w / 2, -200, w, SHEET_H * 1.6);
    g.restore();
  }

  // Fine pebble: thousands of tiny translucent specks.
  for (let i = 0; i < 5200; i++) {
    const x = rnd() * SHEET_W, y = rnd() * SHEET_H;
    const r = 0.4 + rnd() * 1.1;
    const light = rnd() > 0.45;
    g.fillStyle = light ? `rgba(255,255,255,${0.10 + rnd() * 0.22})` : `rgba(110,140,165,${0.05 + rnd() * 0.12})`;
    g.beginPath();
    g.ellipse(x, y, r, r * (0.6 + rnd() * 0.8), rnd() * Math.PI, 0, Math.PI * 2);
    g.fill();
  }

  // Long scrape lines left by previous deliveries.
  for (let i = 0; i < 60; i++) {
    const x = rnd() * SHEET_W, y = rnd() * SHEET_H, len = 40 + rnd() * 180;
    g.strokeStyle = `rgba(255,255,255,${0.05 + rnd() * 0.12})`;
    g.lineWidth = 0.6 + rnd() * 0.9;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + (rnd() - 0.5) * 22, y + len);
    g.stroke();
  }

  // Subtle vignette so the centre of the sheet reads brighter.
  const v = g.createRadialGradient(SHEET_W / 2, SHEET_H / 2, 120, SHEET_W / 2, SHEET_H / 2, 620);
  v.addColorStop(0, 'rgba(255,255,255,0)');
  v.addColorStop(1, 'rgba(120,150,175,0.16)');
  g.fillStyle = v;
  g.fillRect(0, 0, SHEET_W, SHEET_H);

  iceCache = c;
  return c;
}

/** Draw the rink: ice, boards, lines, house and pebbled vinyl. */
export function drawSheet(ctx) {
  const ice = buildIceTexture();
  ctx.drawImage(ice, 0, 0);

  // Boards (side cushions) — deep navy with a warm wood edge.
  ctx.fillStyle = '#0e1a2b';
  ctx.fillRect(-14, -14, 14, SHEET_H + 28);
  ctx.fillRect(SHEET_W, -14, 14, SHEET_H + 28);
  ctx.fillStyle = '#c9a15a';
  ctx.fillRect(-2, 0, 2, SHEET_H);
  ctx.fillRect(SHEET_W, 0, 2, SHEET_H);
  ctx.fillStyle = 'rgba(255,255,255,0.10)';
  ctx.fillRect(0, -14, SHEET_W, 14);
  ctx.fillRect(0, SHEET_H, SHEET_W, 14);

  // Centre line and tee line (dark blue).
  ctx.strokeStyle = 'rgba(20,60,120,0.62)';
  ctx.lineWidth = 2.5;
  ctx.beginPath(); ctx.moveTo(HOUSE.x, 0); ctx.lineTo(HOUSE.x, SHEET_H); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(0, HOUSE.y); ctx.lineTo(SHEET_W, HOUSE.y); ctx.stroke();

  // Hog lines (red) across the full width.
  ctx.strokeStyle = 'rgba(200,30,50,0.85)';
  ctx.lineWidth = 5;
  ctx.beginPath(); ctx.moveTo(0, HOG_FRONT); ctx.lineTo(SHEET_W, HOG_FRONT); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(0, HOG_BACK); ctx.lineTo(SHEET_W, HOG_BACK); ctx.stroke();

  // Back line (white with blue edge) behind the house.
  ctx.strokeStyle = 'rgba(255,255,255,0.95)';
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(0, HOUSE.y + RING_RADII[0]); ctx.lineTo(SHEET_W, HOUSE.y + RING_RADII[0]); ctx.stroke();

  // Hack boxes near both ends.
  for (const hy of [THROW_Y - 6, THROW_Y_B + 6]) {
    ctx.fillStyle = 'rgba(20,40,70,0.55)';
    ctx.fillRect(HOUSE.x - 22, hy - 9, 44, 18);
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = 1;
    ctx.strokeRect(HOUSE.x - 22, hy - 9, 44, 18);
  }

  drawHouse(ctx);
}

/** Concentric rings: white/blue 12-foot, white/red 8-foot, white 4-foot button. */
export function drawHouse(ctx) {
  const { x, y } = HOUSE;
  ctx.save();
  // Soft drop shadow under the rings.
  ctx.fillStyle = 'rgba(40,70,100,0.18)';
  ctx.beginPath(); ctx.ellipse(x + 3, y + 4, RING_RADII[0] + 2, RING_RADII[0] + 2, 0, 0, Math.PI * 2); ctx.fill();

  // Outer ring: white with blue border.
  ctx.beginPath(); ctx.arc(x, y, RING_RADII[0], 0, Math.PI * 2);
  ctx.fillStyle = '#f7fbff'; ctx.fill();
  ctx.lineWidth = 4; ctx.strokeStyle = '#1e6fd9'; ctx.stroke();

  // Second ring: red.
  ctx.beginPath(); ctx.arc(x, y, RING_RADII[1], 0, Math.PI * 2);
  ctx.fillStyle = '#d7263d'; ctx.fill();
  ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.stroke();

  // Third ring: white.
  ctx.beginPath(); ctx.arc(x, y, RING_RADII[2], 0, Math.PI * 2);
  ctx.fillStyle = '#f7fbff'; ctx.fill();
  ctx.lineWidth = 3; ctx.strokeStyle = '#1e6fd9'; ctx.stroke();

  // Button: blue centre.
  ctx.beginPath(); ctx.arc(x, y, BUTTON_R, 0, Math.PI * 2);
  ctx.fillStyle = '#1e6fd9'; ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 2; ctx.stroke();

  // Tee: small cross at the button.
  ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(x - 6, y); ctx.lineTo(x + 6, y); ctx.moveTo(x, y - 6); ctx.lineTo(x, y + 6); ctx.stroke();
  ctx.restore();
}

/** Redraw the textured ice in a rectangular clip so trails can be erased. */
export function restoreIceRect(ctx, x, y, w, h) {
  ctx.save();
  ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  ctx.drawImage(buildIceTexture(), 0, 0);
  ctx.restore();
}

/** Brush trail: soft translucent white swaths deposited by the broom, with
 *  a frosted, slightly blue edge and tiny bristle flecks so it reads clearly
 *  against the pale ice. */
export function drawTrails(ctx, trails) {
  for (const t of trails) {
    if (t.team === 'ai') {
      // AI's thin dashed sweep marks.
      ctx.save();
      ctx.setLineDash([7, 9]);
      ctx.strokeStyle = 'rgba(90,120,160,0.35)';
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i < t.pts.length; i++) { const p = t.pts[i]; if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y); }
      ctx.stroke();
      ctx.restore();
      continue;
    }
    if (t.pts.length < 2) continue;
    const fade = Math.max(0, Math.min(1, t.life / t.maxLife));
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const path = () => {
      ctx.beginPath();
      for (let i = 0; i < t.pts.length; i++) { const p = t.pts[i]; if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y); }
    };
    // Shadowed outer edge: skimmed ice is frostier and slightly darker.
    path(); ctx.strokeStyle = `rgba(120,165,215,${0.34 * fade})`; ctx.lineWidth = 22 * Math.max(0.4, fade); ctx.stroke();
    // Bright swath.
    path(); ctx.strokeStyle = `rgba(255,255,255,${0.82 * fade})`; ctx.lineWidth = 14 * Math.max(0.4, fade); ctx.stroke();
    // Glossy centre streak.
    path(); ctx.strokeStyle = `rgba(215,236,255,${0.55 * fade})`; ctx.lineWidth = 5 * Math.max(0.4, fade); ctx.stroke();
    // Bristle flecks.
    for (let i = 0; i < t.pts.length; i += 2) {
      const p = t.pts[i];
      const s = 1.2 + ((i * 7) % 3) * 0.5;
      ctx.fillStyle = `rgba(255,255,255,${0.75 * fade})`;
      ctx.fillRect(p.x - 2 + (i % 3) * 2, p.y - 2 + (i % 2) * 3, s, s);
    }
    ctx.restore();
  }
}

/** A curling stone seen from above: shadow, body, coloured running band,
 *  handle with grip and an arrow showing the curl side. */
export function drawStone(ctx, s, opts = {}) {
  const team = TEAM[s.team];
  const r = STONE_R;
  const { alpha = 1, ghost = false, highlight = false } = opts;
  ctx.save();
  ctx.globalAlpha = alpha;

  // Shadow, offset down-right.
  ctx.fillStyle = 'rgba(20,40,70,0.30)';
  ctx.beginPath(); ctx.ellipse(s.x + 4, s.y + 6, r + 1, r * 0.92, 0, 0, Math.PI * 2); ctx.fill();

  if (ghost) {
    // Preview/ghost stone: translucent ring only.
    ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
    ctx.strokeStyle = team.color; ctx.lineWidth = 2.5; ctx.setLineDash([4, 4]); ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
    return;
  }

  // Outer rim (granite: light grey).
  const rim = ctx.createRadialGradient(s.x - 6, s.y - 7, 2, s.x, s.y, r);
  rim.addColorStop(0, '#f2f5f8');
  rim.addColorStop(0.65, '#b9c4cf');
  rim.addColorStop(1, '#7f8c99');
  ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
  ctx.fillStyle = rim; ctx.fill();
  ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(40,55,75,0.6)'; ctx.stroke();

  // Running band in the team colour.
  ctx.beginPath(); ctx.arc(s.x, s.y, r - 4.5, 0, Math.PI * 2);
  ctx.fillStyle = team.color; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = team.dark; ctx.stroke();

  // Handle: a coloured cap with a grip slot and a small spin arrow.
  ctx.beginPath(); ctx.arc(s.x, s.y, r - 9, 0, Math.PI * 2);
  const cap = ctx.createRadialGradient(s.x - 3, s.y - 4, 1, s.x, s.y, r - 9);
  cap.addColorStop(0, team.light);
  cap.addColorStop(0.55, team.color);
  cap.addColorStop(1, team.dark);
  ctx.fillStyle = cap; ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.65)'; ctx.lineWidth = 1.2; ctx.stroke();

  // Grip bar across the handle.
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.lineWidth = 3; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(s.x - 5.5, s.y - 1.5); ctx.lineTo(s.x + 5.5, s.y - 1.5); ctx.stroke();

  // Spin arrow (only while moving): curls clockwise (right) or counter-clockwise.
  if (s.moving && s.spin !== 0) {
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 1.6;
    const a0 = -Math.PI / 2;
    ctx.beginPath();
    ctx.arc(s.x, s.y, 6.5, a0, a0 + Math.PI * 1.25 * s.spin, s.spin < 0);
    ctx.stroke();
    const ex = s.x + Math.cos(a0 + Math.PI * 1.25 * s.spin) * 6.5;
    const ey = s.y + Math.sin(a0 + Math.PI * 1.25 * s.spin) * 6.5;
    ctx.beginPath(); ctx.arc(ex, ey, 1.8, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
  }

  // Specular glint.
  ctx.beginPath(); ctx.ellipse(s.x - 6, s.y - 7, 4.5, 2.6, -0.6, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255,255,255,0.45)'; ctx.fill();

  if (highlight) {
    ctx.beginPath(); ctx.arc(s.x, s.y, r + 4, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,225,120,0.9)'; ctx.lineWidth = 2.5; ctx.setLineDash([5, 4]); ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();
}

/** Trajectory preview: a dotted line from the launch point that bends with curl.
 *  Faster forward speed and a little less curl than the physics so the preview
 *  reads as a confident read; the real stone still curls to the same side. */
export function drawPreview(ctx, x, y, aimDeg, power, spin, dir, swept) {
  const speed = MIN_SPEED + (MAX_SPEED - MIN_SPEED) * power;
  const drag = swept ? SWEEP_FRICTION : FRICTION;
  const accel = 9; // preview curl (matches CURL_ACCEL); a gentle bend, not a loop
  // Simulate the stone quickly to draw the path.
  let px = x, py = y, vx = Math.sin((aimDeg * Math.PI) / 180) * speed, vy = Math.cos((aimDeg * Math.PI) / 180) * speed * dir;
  const dt = 1 / 60;
  const pts = [{ x: px, y: py }];
  for (let i = 0; i < 600; i++) {
    const sp = Math.hypot(vx, vy);
    if (sp < 8) break;
    const ux = vx / sp, uy = vy / sp;
    const along = Math.max(0, sp - drag * dt);
    if (spin !== 0) {
      const turn = spin * accel * Math.min(1, sp / 520) * (swept ? 0.45 : 1);
      vx += -uy * turn * dt; vy += ux * turn * dt;
    }
    const m = Math.hypot(vx, vy) || 1;
    vx = (vx / m) * along; vy = (vy / m) * along;
    px += vx * dt; py += vy * dt;
    if (px < 4 || px > SHEET_W - 4 || py < 0 || py > SHEET_H) break;
    pts.push({ x: px, y: py });
  }
  // Draw as evenly spaced dots, opacity fading toward the end.
  const team = TEAM[dir === 1 ? 'player' : 'ai'];
  ctx.save();
  let acc = 0, nextAt = 10, total = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  const spacing = 14;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const seg = Math.hypot(b.x - a.x, b.y - a.y);
    if (seg <= 0) continue;
    while (acc + seg >= nextAt) {
      const t = (nextAt - acc) / seg;
      const dx = a.x + (b.x - a.x) * t, dy = a.y + (b.y - a.y) * t;
      const frac = total > 0 ? nextAt / total : 0;
      const alpha = 0.16 + 0.8 * frac;
      ctx.beginPath(); ctx.arc(dx, dy, 2.2 + frac * 2.0, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255,255,255,${alpha})`; ctx.fill();
      ctx.strokeStyle = team.color; ctx.lineWidth = 1.2; ctx.stroke();
      nextAt += spacing;
    }
    acc += seg;
  }
  // Target ring where the preview stone would stop.
  const end = pts[pts.length - 1];
  if (end) {
    ctx.beginPath(); ctx.arc(end.x, end.y, 11, 0, Math.PI * 2);
    ctx.strokeStyle = team.color; ctx.lineWidth = 2.5; ctx.setLineDash([3, 3]); ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath(); ctx.arc(end.x, end.y, 3, 0, Math.PI * 2); ctx.fillStyle = team.color; ctx.fill();
  }
  ctx.restore();
}

/** Little broom used by the sweeping cursor. */
export function drawBroom(ctx, x, y, active) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(active ? -0.5 : -0.35);
  // Handle.
  ctx.strokeStyle = active ? '#f5c34a' : '#b08a4a';
  ctx.lineWidth = 3.5; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(14, -24); ctx.stroke();
  // Head: bristles.
  ctx.fillStyle = active ? '#ffe08a' : '#d8b15e';
  ctx.beginPath(); ctx.ellipse(0, 1, 12, 6, 0, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#7a5a22'; ctx.lineWidth = 1.5;
  for (let i = -2; i <= 2; i++) { ctx.beginPath(); ctx.moveTo(i * 4, -3); ctx.lineTo(i * 4.6, 6); ctx.stroke(); }
  ctx.restore();
}

/** Compass / wind-rose decoration drawn on the side panel. */
export function drawCompass(ctx, x, y, r) {
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = 'rgba(160,190,220,0.5)'; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.arc(0, 0, r * 0.72, 0, Math.PI * 2); ctx.stroke();
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    const len = i % 2 === 0 ? r : r * 0.55;
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(a) * len, Math.sin(a) * len); ctx.stroke();
  }
  ctx.fillStyle = 'rgba(220,235,250,0.75)';
  ctx.font = '600 11px Trebuchet MS, Segoe UI, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('N', 0, -r - 9);
  ctx.restore();
}
