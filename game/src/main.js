// main.js — game state machine, input handling, AI opponent, rules and the
// side-panel UI. Renders through render.js, simulates with physics.js.

import {
  SHEET_W, SHEET_H, HOUSE, RING_RADII, HOG_FRONT, HOG_BACK,
  THROW_Y, THROW_Y_B, MAX_SPEED, MIN_SPEED, FRICTION, AIM_MIN_DEG, AIM_MAX_DEG,
  makeStone, launchStone, stepPhysics, anyMoving, anyMovingOf, scoreEnd, distToButton, inHouse, isOnIce,
} from './physics.js';
import * as R from './render.js';
import { initAudio, toggleMute, sfx, isMuted } from './audio.js';

const ENDS = 4;
const STONES_PER_END = 8;

// ------------------------------------------------------------------ state
const state = {
  screen: 'title',               // title | howto | play | endSummary | matchResult
  end: 1,
  hammer: 'player',              // who throws last in the current end
  scores: { player: 0, ai: 0 },
  endScores: [],                 // { end, player, ai, team, points }
  stones: [],                    // stones on the ice
  throwIndex: 0,                 // 0..7 in the current end; odd = RED (player) throws
  phase: 'aim',                  // aim | charging | slide | aiWait | endSummary | matchResult
  aim: { x: 0, y: 0, deg: 0, power: 0.55, spin: 1, dragging: false, chargeT: 0 },
  mouse: { x: 0, y: 0, onSheet: false, down: false },
  sweeping: false,
  sweepAcc: 0,
  trails: [],                    // { pts:[{x,y}], life, maxLife, team, age }
  particles: [],
  message: '',
  messageT: 0,
  aiPlan: null,
  aiTimer: 0,
  time: 0,
  shot: null,                    // ?shot=N preset
};

let canvas, ctx, dpr = 1;
let cssW = 1280, cssH = 800;
let endPause = 0;           // seconds until end-summary clicks are accepted
let nextEndSummary = false; // set while the end-summary overlay is "settling"

// ------------------------------------------------------------------ helpers
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
// Throw rotation: the team WITHOUT the hammer shoots first in an end, and the
// two teams alternate. throwIndex 0..7 counts stones thrown in this end.
const throwerOf = (i) => (i % 2 === 0 ? otherTeam(state.hammer) : state.hammer);
const otherTeam = (t) => (t === 'player' ? 'ai' : 'player');
const playerThrow = () => throwerOf(state.throwIndex) === 'player';

function launchPos(team) { return team === 'player' ? { x: HOUSE.x, y: THROW_Y } : { x: HOUSE.x, y: THROW_Y_B }; }
function throwDir(team) { return team === 'player' ? 1 : -1; }

function toLogical(clientX, clientY) {
  const r = canvas.getBoundingClientRect();
  return { x: ((clientX - r.left) / r.width) * cssW, y: ((clientY - r.top) / r.height) * cssH };
}
function isWide() { return cssW >= 1000; }
function sheetOrigin() {
  const k = isWide() ? (cssW - 400) / 800 : cssW / 900;
  const s = Math.min(k, cssH / 800);
  return { s, ox: Math.max(0, (cssW - 400 - SHEET_W * s) / 2), oy: Math.max(0, (cssH - SHEET_H * s) / 2) };
}
function panelX() { return cssW - 390; }

function resetEnd() {
  state.stones = [];
  state.throwIndex = 0;
  state.trails = [];
  state.particles = [];
  state.aiPlan = null;
  state.aiTimer = 0;
  state.phase = playerThrow() ? 'aim' : 'aiWait';
  state.aim.power = 0.55; state.aim.spin = 1; state.aim.deg = 0; state.aim.dragging = false;
  state.aim.x = launchPos('player').x; state.aim.y = launchPos('player').y;
}

function newMatch() {
  state.end = 1;
  state.hammer = 'player';
  state.scores = { player: 0, ai: 0 };
  state.endScores = [];
  resetEnd();
  state.message = '';
  state.messageT = 0;
}

function startMatch() {
  newMatch();
  state.screen = 'play';
  nextPhase();
  state.message = 'RED HAMMER · END 1';
  state.messageT = 1.4;
}

function flash(text) { state.message = text; state.messageT = 1.5; }

// After every throw (or when entering an end) decide whose turn it is: the
// player aims, or the AI gets a short pause to line its stone up.
function nextPhase() {
  state.aiPlan = null; state.aiTimer = 0;
  if (state.throwIndex >= STONES_PER_END) return;
  state.phase = playerThrow() ? 'aim' : 'aiWait';
  const p = launchPos(state.phase === 'aim' ? 'player' : 'ai');
  state.aim.x = p.x; state.aim.y = p.y;
  state.aim.power = 0.55; state.aim.deg = 0; state.aim.spin = 1; state.aim.dragging = false;
}

// ------------------------------------------------------------------ AI
function solveThrow(team, targetX, targetY) {
  const p = launchPos(team);
  const dx = targetX - p.x;
  const dy = (targetY - p.y) * throwDir(team); // forward distance
  if (dy <= 10) return { deg: 0, power: 0.05 };
  const deg = clamp((Math.atan2(dx, dy) * 180) / Math.PI, AIM_MIN_DEG, AIM_MAX_DEG);
  // Distance a stone covers for a given power: v^2/(2*FRICTION), scaled from MIN..MAX.
  const need = Math.sqrt(2 * FRICTION * Math.hypot(dx, dy));
  const power = clamp((need - MIN_SPEED) / (MAX_SPEED - MIN_SPEED), 0.04, 1);
  return { deg, power };
}

function aiChooseShot() {
  const team = 'ai';
  const g = 0.88 + Math.random() * 0.12; // competence: the AI misses sometimes
  const myStones = state.stones.filter((s) => s.team === 'ai' && isOnIce(s));
  const opStones = state.stones.filter((s) => s.team === 'player' && isOnIce(s));
  const aimAt = (x, y, spreadDeg) => {
    const sol = solveThrow(team, x, y);
    sol.deg = clamp(sol.deg + (Math.random() - 0.5) * spreadDeg, AIM_MIN_DEG, AIM_MAX_DEG);
    return sol;
  };
  let plan;
  const inHouseAi = myStones.filter(inHouse).sort((a, b) => distToButton(a) - distToButton(b));
  const guarded = opStones.find((s) => s.y > HOUSE.y - RING_RADII[1] && s.y < HOUSE.y + RING_RADII[0] && distToButton(s) < 165);

  if (guarded && Math.random() < 0.7 * g) {
    // Hit and roll: take the guard out with a little extra weight.
    const sol = aimAt(guarded.x, guarded.y, 1.5);
    sol.power = clamp(sol.power * 1.12 + 0.05, 0.2, 1);
    plan = { ...sol, spin: 1, tag: 'hit' };
  } else if (inHouseAi.length > 0 && Math.random() < 0.55 * g) {
    // Draw in behind my best stone, toward the button.
    const best = inHouseAi[0];
    const tx = best.x + (HOUSE.x - best.x) * 0.3 + (Math.random() - 0.5) * 26;
    const ty = best.y + (HOUSE.y - best.y) * 0.3 + (Math.random() - 0.5) * 18;
    plan = { ...aimAt(tx, ty, 1.0), spin: 1, tag: 'draw' };
  } else if (myStones.length === 0 || Math.random() < 0.5 * g) {
    // Draw to the four-foot.
    const ang = Math.random() * Math.PI * 2;
    const rad = 6 + Math.random() * 34;
    plan = { ...aimAt(HOUSE.x + Math.cos(ang) * rad, HOUSE.y + Math.sin(ang) * rad, 1.2), spin: 1, tag: 'draw' };
  } else {
    // Takeout on the opponent's best stone.
    const target = [...opStones].sort((a, b) => distToButton(a) - distToButton(b))[0];
    if (target) {
      const sol = aimAt(target.x, target.y, 1.8);
      sol.power = clamp(sol.power * 1.15 + 0.05, 0.25, 1);
      plan = { ...sol, spin: 1, tag: 'takeout' };
    } else {
      plan = { ...aimAt(HOUSE.x, HOUSE.y, 1.2), spin: 1, tag: 'draw' };
    }
  }
  // Occasional heavy/light stone.
  if (Math.random() < 0.24) plan.power = clamp(plan.power * (0.86 + Math.random() * 0.26), 0.04, 1);
  state.aiPlan = plan;
}

// ------------------------------------------------------------------ throwing
function throwStone(team, deg, power, spin) {
  const pos = launchPos(team);
  const s = makeStone(team, pos.x, pos.y, { inPlay: true });
  state.stones.push(s);
  launchStone(s, deg, power, spin, throwDir(team));
  state.phase = 'slide';
  state.sweepAcc = 0;
  sfx('release');
}

function beginPlayerThrow() {
  // Valid from the aim or charging phase — releasing a charged throw lands here.
  if ((state.phase !== 'aim' && state.phase !== 'charging') || !playerThrow()) return;
  state.aim.dragging = false;
  state.aim.deg = clamp(state.aim.deg, AIM_MIN_DEG, AIM_MAX_DEG);
  throwStone('player', state.aim.deg, state.aim.power, state.aim.spin);
}

function finishThrow() {
  // Out stones and stones that never crossed the far hog line are removed.
  const kept = [];
  for (const s of state.stones) {
    if (s.out) { spawnOutPuff(s); continue; }
    if (!s.crossed) continue;
    kept.push(s);
  }
  state.stones = kept;
  state.throwIndex++;
  if (state.throwIndex >= STONES_PER_END) {
    endTheEnd();
  } else {
    nextPhase();
  }
}

function endTheEnd() {
  const { team, points } = scoreEnd(state.stones);
  state.endScores.push({ end: state.end, player: team === 'player' ? points : 0, ai: team === 'ai' ? points : 0, team, points });
  if (team) state.scores[team] += points;
  if (team) state.hammer = otherTeam(team); // hammer passes to the team that did not score
  state.phase = 'endSummary';
  state.screen = 'endSummary';
  state.sweeping = false;
  endPause = 0.4;           // brief pause so the last stone's settle reads before the overlay accepts input
  nextEndSummary = true;
  sfx('score');
}

function nextEnd() {
  if (state.end >= ENDS) { finishMatch(); return; }
  state.end++;
  resetEnd();
  state.screen = 'play';
  nextPhase();
  nextEndSummary = false;
  sfx('hammer');
  const h = R.TEAM[state.hammer].name;
  flash(`${h} HAMMER · END ${state.end}`);
}

function finishMatch() {
  state.screen = 'matchResult';
  state.phase = 'matchResult';
  if (state.scores.player > state.scores.ai) sfx('win');
  else if (state.scores.ai > state.scores.player) sfx('lose');
  else sfx('score');
}

// ------------------------------------------------------------------ update
function update(dt) {
  state.time += dt;
  for (const t of state.trails) { t.life -= dt; t.age += dt; }
  state.trails = state.trails.filter((t) => t.life > 0);
  for (const p of state.particles) { p.life -= dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 90 * dt; }
  state.particles = state.particles.filter((p) => p.life > 0);
  if (state.messageT > 0) state.messageT -= dt;
  if (endPause > 0) { endPause -= dt; if (endPause <= 0) nextEndSummary = false; }

  if (state.phase === 'charging') {
    state.aim.chargeT += dt;
    // Fill 0..1 in ~1.3 s, ping-pong.
    const t = (state.aim.chargeT / 1.3) % 2;
    state.aim.power = t <= 1 ? t : 2 - t;
    return;
  }

  if (state.phase === 'slide') {
    // Sweeping: player holds the mouse on the ice while their own stone slides.
    const mine = state.stones.find((s) => s.team === 'player' && s.moving);
    const sweeping = !!mine && state.mouse.down && state.mouse.onSheet && state.mouse.y < 860;
    state.sweeping = sweeping;
    for (const s of state.stones) s.swept = false;
    if (mine) {
      if (sweeping) {
        mine.swept = true;
        depositTrail(mine, dt);
        state.sweepAcc += dt;
        if (state.sweepAcc > 0.3) { sfx('sweep', 0.5); state.sweepAcc = 0; }
      }
    }
    // The AI brushes its own stone when a draw is short of the house.
    const aiMine = state.stones.find((s) => s.team === 'ai' && s.moving);
    if (aiMine && state.aiPlan && state.aiPlan.tag === 'draw' && aiMine.crossed) {
      aiMine.swept = true;
      depositSweepMark(aiMine, dt);
    }

    const evs = stepPhysics(state.stones, dt);
    for (const e of evs) {
      if (e.type === 'collide') { sfx('collide', e.strength); burst(e.x, e.y, e.strength, 'player', false); }
      else if (e.type === 'board') sfx('board', e.strength);
      else if (e.type === 'out') sfx('out');
    }
    if (!anyMoving(state.stones)) {
      for (const s of state.stones) s.swept = false;
      state.sweeping = false;
      finishThrow();
    }
  } else if (state.phase === 'aiWait') {
    if (!state.aiPlan) aiChooseShot();
    state.aiTimer += dt;
    // Show the AI's plan sliding into view while it "thinks".
    const p = launchPos('ai');
    state.aim.x = p.x; state.aim.y = p.y;
    state.aim.deg = state.aiPlan.deg; state.aim.power = state.aiPlan.power; state.aim.spin = state.aiPlan.spin;
    if (state.aiTimer > 1.15) {
      state.aiTimer = 0;
      const plan = state.aiPlan;
      throwStone('ai', plan.deg, plan.power, plan.spin);
    }
  }
}

function depositTrail(stone, dt) {
  const pts = [{ x: stone.x + (Math.random() - 0.5) * 14, y: stone.y - 5 }, { x: stone.x + (Math.random() - 0.5) * 14, y: stone.y + 5 }];
  const last = state.trails.find((t) => t.team === 'player' && t.age < 0.18);
  if (last) {
    last.pts.push(...pts);
    last.age = 0;
    if (last.pts.length > 160) last.pts.splice(0, 12);
  } else {
    state.trails.push({ pts: [...pts], life: 7.0, maxLife: 7.0, team: 'player', age: 0 });
  }
  if (Math.random() < 0.7) burst(stone.x + (Math.random() - 0.5) * 12, stone.y + (Math.random() - 0.5) * 8, 0.3, 'player', true);
  void dt;
}
// A fainter, dashed trail for the AI's broom (no full swaths of white).
function depositSweepMark(stone) {
  const last = state.trails.find((t) => t.team === 'ai' && t.age < 0.2);
  if (last) { last.pts.push({ x: stone.x + (Math.random() - 0.5) * 10, y: stone.y + (Math.random() - 0.5) * 6 }); last.age = 0; if (last.pts.length > 80) last.pts.splice(0, 8); }
  else state.trails.push({ pts: [{ x: stone.x, y: stone.y }], life: 4.5, maxLife: 4.5, team: 'ai', age: 0 });
}

function burst(x, y, strength, team, wake) {
  const n = wake ? 3 : Math.round(6 + 10 * strength);
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2;
    const sp = (wake ? 18 : 30) + Math.random() * 70 * Math.max(0.3, strength);
    const life = 0.3 + Math.random() * 0.45;
    state.particles.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - (wake ? 16 : 0), life, max: life, size: 1 + Math.random() * 2.4 });
  }
}

function spawnOutPuff(s) {
  for (let i = 0; i < 6; i++) {
    const a = Math.random() * Math.PI * 2;
    const life = 0.4 + Math.random() * 0.3;
    state.particles.push({ x: s.x, y: s.y, vx: Math.cos(a) * 40, vy: Math.sin(a) * 40, life, max: life, size: 2 + Math.random() * 2 });
  }
}

// ------------------------------------------------------------------ drawing
function draw() {
  const { s, ox, oy } = sheetOrigin();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  // Arena backdrop.
  const bg = ctx.createLinearGradient(0, 0, cssW, cssH);
  bg.addColorStop(0, '#0a1422');
  bg.addColorStop(0.55, '#0f1e33');
  bg.addColorStop(1, '#0b1626');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, cssW, cssH);

  // Ambient spotlights on the backdrop.
  const spot = ctx.createRadialGradient(cssW * 0.28, cssH * 0.2, 20, cssW * 0.28, cssH * 0.2, cssH * 0.9);
  spot.addColorStop(0, 'rgba(90,140,200,0.14)');
  spot.addColorStop(1, 'rgba(90,140,200,0)');
  ctx.fillStyle = spot; ctx.fillRect(0, 0, cssW, cssH);

  // Sheet.
  ctx.save();
  ctx.translate(ox, oy);
  ctx.scale(s, s);
  ctx.beginPath();
  ctx.rect(-14, -14, SHEET_W + 28, SHEET_H + 28);
  ctx.clip();

  R.drawSheet(ctx);
  R.drawTrails(ctx, state.trails);

  // Aim preview for the player and for the AI while it lines up.
  if (state.screen === 'play' && state.phase === 'aim' && playerThrow()) {
    R.drawPreview(ctx, state.aim.x, state.aim.y, state.aim.deg, state.aim.power, state.aim.spin, 1);
  } else if (state.screen === 'play' && state.phase === 'aiWait' && state.aiPlan) {
    R.drawPreview(ctx, state.aim.x, state.aim.y, state.aiPlan.deg, state.aiPlan.power, state.aiPlan.spin, -1);
  }

  // Stones.
  const lastResult = state.endScores[state.endScores.length - 1];
  for (const st of state.stones) {
    const highlight = state.screen === 'endSummary' && lastResult && lastResult.team === st.team && inHouse(st);
    R.drawStone(ctx, st, { highlight });
  }

  // Launch stone sitting at the hack while aiming / thinking.
  if (state.screen === 'play' && state.phase === 'aim' && playerThrow()) {
    R.drawStone(ctx, { team: 'player', x: state.aim.x, y: state.aim.y }, { alpha: 0.96 });
    drawPowerArc(ctx, state.aim.x, state.aim.y, state.aim.power, state.aim.spin);
  } else if (state.screen === 'play' && state.phase === 'aiWait') {
    R.drawStone(ctx, { team: 'ai', x: state.aim.x, y: state.aim.y }, { alpha: 0.96 });
  }

  // Particles.
  for (const p of state.particles) {
    const a = clamp(p.life / p.max, 0, 1);
    ctx.fillStyle = `rgba(255,255,255,${0.7 * a})`;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (0.5 + a * 0.7), 0, Math.PI * 2); ctx.fill();
  }

  // Broom cursor while the pointer is over the ice.
  if (state.screen === 'play' && state.mouse.onSheet && state.mouse.x <= SHEET_W + 10) {
    if (state.sweeping) {
      const act = state.stones.find((x) => x.team === 'player' && x.moving);
      if (act) {
        ctx.save();
        ctx.strokeStyle = 'rgba(245,195,74,0.95)'; ctx.lineWidth = 2.5; ctx.setLineDash([5, 4]);
        ctx.beginPath(); ctx.arc(act.x, act.y, 34, 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
      }
    }
    R.drawBroom(ctx, state.mouse.x, state.mouse.y, state.sweeping);
  }

  // Measure tick marks along the boards (distance from the hack).
  ctx.save();
  ctx.fillStyle = 'rgba(15,35,60,0.55)';
  ctx.font = '700 10px Trebuchet MS, Segoe UI, sans-serif';
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  for (let i = 1; i <= 6; i++) {
    const y = 40 + i * 100;
    ctx.fillRect(0, y, 9, 2); ctx.fillRect(SHEET_W - 9, y, 9, 2);
    ctx.fillText(`${i * 3} m`, 12, y + 1);
    ctx.textAlign = 'right';
    ctx.fillText(`${i * 3} m`, SHEET_W - 12, y + 1);
    ctx.textAlign = 'left';
  }
  ctx.restore();

  ctx.restore(); // sheet

  // Side panel or compact HUD.
  if (isWide()) drawPanel(ctx);
  else drawCompactHud(ctx);

  // Overlays.
  if (state.screen === 'title') drawTitle(ctx);
  else if (state.screen === 'howto') drawHowTo(ctx);
  else if (state.screen === 'endSummary') drawEndSummary(ctx);
  else if (state.screen === 'matchResult') drawMatchResult(ctx);

  // Transition banner over the sheet.
  if (state.screen === 'play' && state.messageT > 0 && state.message) {
    const a = clamp(state.messageT / 0.45, 0, 1);
    ctx.save();
    ctx.globalAlpha = a;
    ctx.font = '700 40px Georgia, "Times New Roman", serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const tw = ctx.measureText(state.message).width;
    const bx = ox + (SHEET_W * s) / 2, by = oy + SHEET_H * s * 0.42;
    ctx.fillStyle = 'rgba(8,16,28,0.74)';
    roundRect(ctx, bx - tw / 2 - 30, by - 34, tw + 60, 62, 14); ctx.fill();
    ctx.strokeStyle = 'rgba(245,195,74,0.5)'; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.fillStyle = '#ffe9a8';
    ctx.fillText(state.message, bx, by - 1);
    ctx.restore();
  }
}

function drawPowerArc(ctx, x, y, power, spin) {
  ctx.save();
  ctx.translate(x, y);
  const team = R.TEAM.player;
  ctx.strokeStyle = 'rgba(10,20,35,0.55)'; ctx.lineWidth = 8; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.arc(0, 0, 36, -0.9, -0.9 + 2.2); ctx.stroke();
  ctx.strokeStyle = team.color; ctx.lineWidth = 5;
  ctx.beginPath(); ctx.arc(0, 0, 36, -0.9, -0.9 + 2.2 * power); ctx.stroke();
  ctx.fillStyle = '#fff'; ctx.font = '700 13px Trebuchet MS, Segoe UI, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(spin > 0 ? '↻' : '↺', 0, 0);
  // Aim line from the launch stone.
  const a = (state.aim.deg * Math.PI) / 180;
  ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.lineWidth = 1.5; ctx.setLineDash([6, 6]);
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.sin(a) * 150, Math.cos(a) * 150); ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// ---- side panel ------------------------------------------------------------
function drawPanel(ctx) {
  ctx.save();
  const px = panelX(), pw = 360, cx = px + 22, right = px + pw - 22;
  const py = 14, ph = cssH - 28;
  const grad = ctx.createLinearGradient(px, 0, px + pw, 0);
  grad.addColorStop(0, 'rgba(22,38,60,0.95)');
  grad.addColorStop(1, 'rgba(13,25,42,0.95)');
  ctx.fillStyle = grad;
  roundRect(ctx, px, py, pw, ph, 18); ctx.fill();
  ctx.strokeStyle = 'rgba(120,160,205,0.28)'; ctx.lineWidth = 1.5; ctx.stroke();

  const label = (t, x, y, align = 'left') => { ctx.textAlign = align; ctx.fillStyle = '#8fb2d6'; ctx.font = '700 12px Trebuchet MS, Segoe UI, sans-serif'; ctx.fillText(t, x, y); };

  // --- END / HAMMER line.
  label(`END ${Math.min(state.end, ENDS)} OF ${ENDS}`, cx, 46);
  const hammerTeam = R.TEAM[state.hammer];
  ctx.textAlign = 'right'; ctx.fillStyle = hammerTeam.text; ctx.font = '700 12px Trebuchet MS, Segoe UI, sans-serif';
  ctx.fillText(`HAMMER: ${hammerTeam.name}`, right, 46);
  const hw = ctx.measureText(`HAMMER: ${hammerTeam.name}`).width;
  // hammer icon
  ctx.save();
  ctx.translate(right - hw - 12, 41);
  ctx.fillStyle = hammerTeam.color;
  ctx.beginPath(); ctx.arc(0, 0, 5.5, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.75)'; ctx.lineWidth = 1.2; ctx.stroke();
  ctx.restore();

  // --- Score row.
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  ctx.font = '700 48px Georgia, "Times New Roman", serif';
  ctx.fillStyle = R.TEAM.player.color; ctx.fillText(String(state.scores.player), cx, 100);
  const pw1 = ctx.measureText(String(state.scores.player)).width;
  ctx.fillStyle = 'rgba(160,190,220,0.55)'; ctx.font = '700 26px Georgia, serif';
  ctx.fillText('–', cx + pw1 + 10, 96);
  ctx.fillStyle = R.TEAM.ai.color; ctx.font = '700 48px Georgia, serif';
  ctx.fillText(String(state.scores.ai), cx + pw1 + 38, 100);
  // team names stacked at the score digits
  ctx.font = '700 13px Trebuchet MS, Segoe UI, sans-serif';
  ctx.fillStyle = R.TEAM.player.color;
  ctx.fillText('RED  · YOU', cx + pw1 + 100, 78);
  ctx.fillStyle = R.TEAM.ai.color;
  ctx.fillText('BLUE · AI', cx + pw1 + 100, 98);

  // --- stones left dots (which thrower).
  let pLeft = 0, aLeft = 0;
  for (let i = state.throwIndex; i < STONES_PER_END; i++) { if (throwerOf(i) === 'player') pLeft++; else aLeft++; }
  const finishedEnd = state.phase === 'endSummary' || state.phase === 'matchResult';
  if (finishedEnd) { pLeft = 0; aLeft = 0; }
  label('STONES LEFT', cx, 128);
  // dots: 4 positions, filled red for remaining RED stones, blue for remaining BLUE.
  for (let i = 0; i < 4; i++) {
    const dx = cx + 104 + i * 20, dy = 123;
    let col = 'rgba(255,255,255,0.12)';
    if (i < pLeft) col = R.TEAM.player.color; else if (i >= 4 - aLeft) col = R.TEAM.ai.color;
    ctx.beginPath(); ctx.arc(dx, dy, 6, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
    ctx.strokeStyle = 'rgba(160,190,220,0.35)'; ctx.lineWidth = 1; ctx.stroke();
  }

  // --- end strip.
  drawEndStrip(ctx, px + 22, 142, pw - 44, 44, state.endScores);

  // --- status.
  label('STATUS', cx, 218);
  ctx.font = '700 21px Trebuchet MS, Segoe UI, sans-serif';
  ctx.fillStyle = '#eef6ff';
  let status = '';
  if (state.screen === 'title') status = 'Ready to play';
  else if (state.phase === 'aim' && state.screen === 'play') status = playerThrow() ? 'RED to throw · aim & release' : 'BLUE to throw';
  else if (state.phase === 'charging') status = 'Steady… release to throw';
  else if (state.phase === 'aiWait') status = 'BLUE lining up…';
  else if (state.phase === 'slide') {
    const act = state.stones[state.stones.length - 1];
    if (act && act.team === 'ai') status = 'BLUE stone sliding';
    else status = state.sweeping ? 'SWEEP! SWEEP!' : 'Stone sliding';
  } else if (state.phase === 'endSummary') status = 'End complete';
  else if (state.phase === 'matchResult') status = 'Match complete';
  ctx.fillText(status, cx, 244);

  // --- on-ice tally.
  const live = state.stones.filter((s) => isOnIce(s));
  const redOn = live.filter((s) => s.team === 'player').length;
  const blueOn = live.filter((s) => s.team === 'ai').length;
  label('ON THE ICE', cx, 270);
  ctx.font = '700 13px Trebuchet MS, Segoe UI, sans-serif';
  ctx.fillStyle = R.TEAM.player.color; ctx.fillText(`RED ${redOn}`, cx + 104, 270);
  ctx.fillStyle = R.TEAM.ai.color; ctx.fillText(`BLUE ${blueOn}`, cx + 168, 270);
  ctx.fillStyle = '#8fb2d6'; ctx.fillText(`IN HOUSE ${live.filter(inHouse).length}`, cx + 236, 270);

  // --- power bar.
  label('POWER', cx, 297);
  const barX = cx + 64, barW = pw - 44 - 64 - 54, barY = 286;
  ctx.fillStyle = 'rgba(6,14,26,0.85)';
  roundRect(ctx, barX, barY, barW, 14, 7); ctx.fill();
  const pg = ctx.createLinearGradient(barX, 0, barX + barW, 0);
  pg.addColorStop(0, '#43d17a'); pg.addColorStop(0.55, '#f5c34a'); pg.addColorStop(1, '#e8483f');
  ctx.fillStyle = pg;
  roundRect(ctx, barX, barY, Math.max(8, barW * state.aim.power), 14, 7); ctx.fill();
  ctx.strokeStyle = 'rgba(160,190,220,0.4)'; ctx.lineWidth = 1; ctx.stroke();
  ctx.fillStyle = '#eef6ff'; ctx.font = '700 13px Trebuchet MS, Segoe UI, sans-serif';
  ctx.fillText(`${Math.round(state.aim.power * 100)}%`, barX + barW + 10, 298);

  // --- curl buttons.
  label('CURL', cx, 327);
  for (const [val, text, lx] of [[-1, '↺ LEFT', cx + 64], [1, '↻ RIGHT', cx + 150]]) {
    const on = state.aim.spin === val && playerThrow();
    ctx.fillStyle = on ? R.TEAM.player.color : 'rgba(30,50,76,0.9)';
    roundRect(ctx, lx, 310, 80, 24, 8); ctx.fill();
    ctx.strokeStyle = on ? 'rgba(255,255,255,0.6)' : 'rgba(120,160,205,0.35)'; ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = on ? '#fff' : '#9fc0e4';
    ctx.font = '700 11px Trebuchet MS, Segoe UI, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(text, lx + 40, 326);
  }
  ctx.textAlign = 'left';

  // --- read: where the centre-line carry lands relative to the house rings.
  label('READ', cx, 356);
  ctx.fillStyle = '#eef6ff'; ctx.font = '700 14px Trebuchet MS, Segoe UI, sans-serif';
  let read = '—';
  if (state.screen === 'play' && state.phase === 'aim' && playerThrow()) {
    const est = estimateDistance(state.aim.power);
    const yStop = THROW_Y + est;
    const d = Math.abs(yStop - HOUSE.y);           // straight-line offset from the button
    const ring = d <= 15 ? 'button' : d <= RING_RADII[2] ? '4-foot' : d <= RING_RADII[1] ? '8-foot' : d <= RING_RADII[0] ? '12-foot' : null;
    const diff = est - (HOUSE.y - THROW_Y);        // + = through, - = short
    if (ring) read = `${diff >= 0 ? 'Through' : 'Short'} · lands in ${ring}`;
    else if (diff < 0) read = `Short of the house by ${Math.round(-diff)}`;
    else read = `Through the house by ${Math.round(diff)}`;
    read += `  ·  ${state.aim.spin > 0 ? 'curls ↻' : 'curls ↺'}`;
  } else if (state.screen === 'play' && state.phase === 'aiWait') {
    read = 'BLUE is reading the ice…';
  } else if (state.screen === 'play' && state.phase === 'slide') {
    const act = state.stones[state.stones.length - 1];
    read = act && act.team === 'player' ? 'Hold the mouse to sweep!' : 'BLUE stone in flight';
  } else if (state.phase === 'endSummary' || state.phase === 'matchResult') read = 'End scored — see the overlay';
  ctx.fillText(read, cx, 376);

  // --- controls.
  label('CONTROLS', cx, 408);
  const keys = [
    ['MOVE MOUSE', 'aim left / right'],
    ['A / F  (or ← →)', 'fine aim'],
    ['HOLD MOUSE · SPACE', 'charge, release to throw'],
    ['S / D', 'power down / up'],
    ['Q / E  ·  C', 'curl ↺ / ↻  ·  flip'],
    ['HOLD MOUSE WHILE SLIDING', 'sweep the stone'],
    ['R', 'restart match'],
    ['M', 'mute / unmute'],
  ];
  let hy = 432;
  for (const [k, v] of keys) {
    ctx.font = '700 10.5px Trebuchet MS, Segoe UI, sans-serif';
    const kw = ctx.measureText(k).width + 14;
    ctx.fillStyle = 'rgba(8,18,32,0.9)';
    roundRect(ctx, cx, hy - 13, kw, 19, 5); ctx.fill();
    ctx.strokeStyle = 'rgba(120,160,205,0.3)'; ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = '#dbe9f8';
    ctx.fillText(k, cx + 7, hy);
    ctx.fillStyle = '#8fb2d6'; ctx.font = '600 12px Trebuchet MS, Segoe UI, sans-serif';
    ctx.fillText(v, cx + 196, hy);
    hy += 24;
  }

  // --- compass and footer.
  R.drawCompass(ctx, right - 40, cssH - 78, 28);
  ctx.font = '700 11px Trebuchet MS, Segoe UI, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillStyle = isMuted() ? '#e07263' : '#7fd49a';
  ctx.fillText(isMuted() ? 'SOUND OFF  ·  M' : 'SOUND ON  ·  M', cx, cssH - 32);
  ctx.textAlign = 'right'; ctx.fillStyle = 'rgba(143,178,214,0.75)';
  ctx.fillText(`STONE & BRUSH  ·  ${ENDS} ENDS`, right, cssH - 32);
  ctx.restore();
}

// Distance a stone rolls without sweep/curl for a given power.
function estimateDistance(power) {
  const v = MIN_SPEED + (MAX_SPEED - MIN_SPEED) * power;
  return (v * v) / (2 * FRICTION);
}

function drawEndStrip(ctx, x, y, w, h, endScores) {
  const cellW = w / ENDS;
  for (let i = 0; i < ENDS; i++) {
    const done = i < endScores.length, e = endScores[i];
    const current = i === state.end - 1 && !done;
    ctx.fillStyle = current ? 'rgba(44,76,116,0.95)' : 'rgba(14,28,48,0.9)';
    roundRect(ctx, x + i * cellW + 2, y, cellW - 4, h, 8); ctx.fill();
    ctx.strokeStyle = current ? 'rgba(245,195,74,0.65)' : 'rgba(120,160,205,0.28)'; ctx.lineWidth = 1; ctx.stroke();
    ctx.textAlign = 'center';
    ctx.font = '700 9.5px Trebuchet MS, Segoe UI, sans-serif';
    ctx.fillStyle = '#8fb2d6';
    ctx.fillText(`END ${i + 1}`, x + i * cellW + cellW / 2, y + 12);
    ctx.font = '700 14px Trebuchet MS, Segoe UI, sans-serif';
    if (done) {
      ctx.fillStyle = R.TEAM.player.color; ctx.fillText(String(e.player), x + i * cellW + cellW / 2 - 13, y + 34);
      ctx.fillStyle = R.TEAM.ai.color; ctx.fillText(String(e.ai), x + i * cellW + cellW / 2 + 13, y + 34);
    } else {
      ctx.fillStyle = 'rgba(143,178,214,0.45)';
      ctx.fillText('–', x + i * cellW + cellW / 2, y + 34);
    }
  }
  ctx.textAlign = 'left';
}

function drawCompactHud(ctx) {
  ctx.save();
  ctx.fillStyle = 'rgba(14,26,44,0.92)';
  ctx.fillRect(0, 0, cssW, 40);
  ctx.textBaseline = 'middle';
  ctx.font = '700 15px Trebuchet MS, Segoe UI, sans-serif';
  ctx.fillStyle = '#eef6ff'; ctx.fillText(`END ${state.end}/${ENDS}`, 12, 20);
  ctx.fillStyle = R.TEAM.player.color; ctx.fillText(`RED ${state.scores.player}`, 100, 20);
  ctx.fillStyle = R.TEAM.ai.color; ctx.fillText(`BLUE ${state.scores.ai}`, 180, 20);
  ctx.fillStyle = '#ffe9a8'; ctx.fillText(`HAMMER ${R.TEAM[state.hammer].name}`, 262, 20);
  ctx.fillStyle = '#9fc0e4'; ctx.font = '600 12px Trebuchet MS, Segoe UI, sans-serif';
  ctx.fillText(`PWR ${Math.round(state.aim.power * 100)}%  ${state.aim.spin > 0 ? 'CURL ↻' : 'CURL ↺'}`, 420, 20);
  ctx.restore();
}

// ------------------------------------------------------------------ overlays
function overlayBackdrop(ctx, alpha) {
  ctx.save();
  ctx.fillStyle = `rgba(6,12,22,${alpha})`;
  ctx.fillRect(0, 0, cssW, cssH);
  ctx.restore();
}

function drawTitle(ctx) {
  overlayBackdrop(ctx, 0.55);
  ctx.save();
  const cx = cssW / 2, cy = cssH / 2;
  ctx.textAlign = 'center';
  ctx.fillStyle = '#f5c34a';
  ctx.font = '700 13px Trebuchet MS, Segoe UI, sans-serif';
  ctx.fillText('MAKE·FUN  BOUNTY  ·  BEST-CURLING-GAME-20261228-2125  ·  OFFLINE  ·  KEYBOARD + MOUSE', cx, 118);

  // Title with layered shadow.
  ctx.font = '700 104px Georgia, "Times New Roman", serif';
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.fillText('STONE & BRUSH', cx + 5, 238);
  const tg = ctx.createLinearGradient(0, 150, 0, 250);
  tg.addColorStop(0, '#f7fcff'); tg.addColorStop(0.55, '#bdd8f0'); tg.addColorStop(1, '#7098c4');
  ctx.fillStyle = tg;
  ctx.fillText('STONE & BRUSH', cx, 232);

  ctx.fillStyle = '#cfe2f5';
  ctx.font = '600 20px Trebuchet MS, Segoe UI, sans-serif';
  ctx.fillText('Four ends on the house  ·  four stones a side  ·  one try at the button', cx, 280);

  // Buttons.
  const items = [
    { label: 'PLAY MATCH', key: 'play', primary: true, hint: 'ENTER' },
    { label: 'HOW TO PLAY', key: 'howto', hint: 'H' },
    { label: `SOUND: ${isMuted() ? 'OFF' : 'ON'}`, key: 'sound', hint: 'M' },
  ];
  ctx.textBaseline = 'middle';
  items.forEach((it, i) => {
    const w = i === 0 ? 320 : 260, h = 52;
    const x = cx - w / 2, y = 330 + i * 66;
    ctx.fillStyle = it.primary ? '#d7263d' : 'rgba(24,44,72,0.96)';
    roundRect(ctx, x, y, w, h, 12); ctx.fill();
    ctx.strokeStyle = it.primary ? 'rgba(255,225,225,0.65)' : 'rgba(120,160,205,0.42)';
    ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = it.primary ? '#fff' : '#dbe9f8';
    ctx.font = '700 21px Trebuchet MS, Segoe UI, sans-serif';
    ctx.textAlign = 'center'; ctx.fillText(it.label, cx, y + h / 2 + 1);
    ctx.font = '700 11px Trebuchet MS, Segoe UI, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.72)';
    ctx.textAlign = 'right'; ctx.fillText(it.hint, x + w - 14, y + h / 2 + 1);
    ctx.textAlign = 'center';
  });
  ctx.textBaseline = 'alphabetic';

  ctx.fillStyle = 'rgba(200,220,240,0.85)';
  ctx.font = '600 15px Trebuchet MS, Segoe UI, sans-serif';
  ctx.fillText('You are RED — throw from the top, chase the button, sweep your stone home.', cx, 580);
  ctx.fillText('Tied after four ends? The last stone decides.', cx, 604);
  ctx.fillStyle = 'rgba(143,178,214,0.8)';
  ctx.font = '600 13px Trebuchet MS, Segoe UI, sans-serif';
  ctx.fillText('Click a button or press Enter  ·  only your mouse and keyboard  ·  runs fully offline', cx, 640);
  ctx.restore();
}

function drawHowTo(ctx) {
  overlayBackdrop(ctx, 0.72);
  ctx.save();
  const cx = cssW / 2;
  const x0 = cx - 440, y0 = 54, w = 880, h = cssH - 108;
  ctx.fillStyle = 'rgba(16,30,50,0.97)';
  roundRect(ctx, x0, y0, w, h, 20); ctx.fill();
  ctx.strokeStyle = 'rgba(120,160,205,0.35)'; ctx.lineWidth = 2; ctx.stroke();
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffe9a8';
  ctx.font = '700 32px Georgia, "Times New Roman", serif';
  ctx.fillText('How to play — Stone & Brush', x0 + 36, y0 + 52);

  const rows = [
    ['You are RED', 'You throw four stones from the top of the sheet; the AI (BLUE) throws from the bottom. Stones are thrown in strict rotation, RED first.'],
    ['Aim', 'Move the mouse left or right of the launch stone — the dotted line previews the path. Fine-tune with A / F or the arrow keys.'],
    ['Power', 'Hold the mouse button (or SPACE) — the gauge fills and swings. Release to throw. S / D nudge the power by 4%.'],
    ['Curl', 'Q curls left (↺), E curls right (↻), C flips the handle. A spinning stone bends more the faster it runs, and the bend grows as it slows.'],
    ['Sweep', 'While your stone slides, HOLD THE MOUSE BUTTON on the ice to sweep. The stone runs farther, curls less and leaves a white brush trail behind it.'],
    ['Collisions', 'Stones knock each other around: a heavy stone can push an opponent out of the house, or off the sheet altogether.'],
    ['Scoring', 'When all eight stones stop, the team with the closest stone to the button scores one point per stone that is nearer than the opponent\'s best. The other team takes the hammer (throws last). The hammer also passes on a blank end.'],
    ['Forms of the game', 'Four ends. Each side has four stones per end; each stone must cross the far hog line or it is removed. Bowls that finish outside the house do not count.'],
    ['Match result', 'Highest score after four ends wins. If tied, the team holding the hammer wins: the last stone decides.'],
    ['Restart / Mute', 'R starts a fresh match at any time. M toggles sound (all audio is synthesised: no audio files).'],
  ];
  let y = y0 + 96;
  const labelW = 150;                 // left column for the heading
  const bodyX = x0 + 36 + labelW;
  const maxW = w - 72 - labelW;
  for (const [head, body] of rows) {
    ctx.fillStyle = '#f5c34a';
    ctx.font = '700 15px Trebuchet MS, Segoe UI, sans-serif';
    ctx.fillText(head, x0 + 36, y);
    ctx.fillStyle = '#cfe2f5';
    ctx.font = '600 14px Trebuchet MS, Segoe UI, sans-serif';
    const words = body.split(' ');
    let line = '', ly = y;
    for (const wd of words) {
      const test = line ? line + ' ' + wd : wd;
      if (ctx.measureText(test).width > maxW && line) { ctx.fillText(line, bodyX, ly); line = wd; ly += 19; }
      else line = test;
    }
    ctx.fillText(line, bodyX, ly);
    y = ly + 34;
  }
  ctx.fillStyle = '#8fb2d6';
  ctx.font = '600 13px Trebuchet MS, Segoe UI, sans-serif';
  ctx.fillText('R = restart match  ·  M = mute  ·  Esc / H / click = back', x0 + 36, y0 + h - 22);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#ffe9a8';
  ctx.font = '700 14px Trebuchet MS, Segoe UI, sans-serif';
  ctx.fillText('Click or press Enter to return', x0 + w - 36, y0 + h - 22);
  ctx.restore();
}

function drawEndSummary(ctx) {
  overlayBackdrop(ctx, 0.5);
  ctx.save();
  const cx = cssW / 2;
  const x0 = cx - 390, y0 = 120, w = 780, h = 570;
  ctx.fillStyle = 'rgba(16,30,50,0.97)';
  roundRect(ctx, x0, y0, w, h, 20); ctx.fill();
  ctx.strokeStyle = 'rgba(120,160,205,0.35)'; ctx.lineWidth = 2; ctx.stroke();

  const last = state.endScores[state.endScores.length - 1] || { team: null, points: 0 };
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffe9a8';
  ctx.font = '700 28px Georgia, "Times New Roman", serif';
  ctx.fillText(`END ${state.end} COMPLETE`, cx, y0 + 50);

  ctx.font = '700 60px Georgia, "Times New Roman", serif';
  if (last.team) {
    ctx.fillStyle = R.TEAM[last.team].color;
    ctx.fillText(`${last.team === 'player' ? 'RED' : 'BLUE'} SCORES ${last.points}`, cx, y0 + 122);
    ctx.fillStyle = '#cfe2f5';
    ctx.font = '600 16px Trebuchet MS, Segoe UI, sans-serif';
    const nextH = R.TEAM[state.hammer].name;
    ctx.fillText(`Closest stone to the button — ${last.points} point${last.points === 1 ? '' : 's'}. ${nextH} takes the hammer to the next end.`, cx, y0 + 154);
  } else {
    ctx.fillStyle = '#cfe2f5';
    ctx.fillText('BLANK END', cx, y0 + 122);
    ctx.font = '600 16px Trebuchet MS, Segoe UI, sans-serif';
    ctx.fillText(`No stone finished in the house — ${R.TEAM[state.hammer].name} keeps the hammer.`, cx, y0 + 154);
  }

  ctx.font = '700 28px Trebuchet MS, Segoe UI, sans-serif';
  ctx.fillStyle = R.TEAM.player.color; ctx.fillText(`RED ${state.scores.player}`, cx - 130, y0 + 214);
  ctx.fillStyle = 'rgba(160,190,220,0.6)'; ctx.fillText('–', cx, y0 + 214);
  ctx.fillStyle = R.TEAM.ai.color; ctx.fillText(`BLUE ${state.scores.ai}`, cx + 130, y0 + 214);

  drawEndStripBig(ctx, x0 + 46, y0 + 244, w - 92, 112, state.endScores);

  // House close-up thumbnail: the sheet as it stands.
  ctx.fillStyle = '#cfe2f5';
  ctx.font = '600 14px Trebuchet MS, Segoe UI, sans-serif';
  const lastTag = state.end >= ENDS ? 'Click or press Enter for the match result' : 'Click or press Enter for the next end';
  ctx.fillStyle = '#ffe9a8';
  ctx.font = '700 18px Trebuchet MS, Segoe UI, sans-serif';
  ctx.fillText(lastTag, cx, y0 + h - 34);
  ctx.restore();
}

function drawEndStripBig(ctx, x, y, w, h, endScores) {
  const cellW = w / ENDS;
  for (let i = 0; i < ENDS; i++) {
    const done = i < endScores.length, e = endScores[i];
    ctx.fillStyle = i === state.end - 1 ? 'rgba(44,76,116,0.95)' : 'rgba(14,28,48,0.9)';
    roundRect(ctx, x + i * cellW + 4, y, cellW - 8, h, 12); ctx.fill();
    ctx.strokeStyle = 'rgba(120,160,205,0.35)'; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.textAlign = 'center';
    ctx.fillStyle = '#8fb2d6';
    ctx.font = '700 12px Trebuchet MS, Segoe UI, sans-serif';
    ctx.fillText(`END ${i + 1}`, x + i * cellW + cellW / 2, y + 24);
    ctx.font = '700 34px Trebuchet MS, Segoe UI, sans-serif';
    if (done) {
      ctx.fillStyle = R.TEAM.player.color; ctx.fillText(String(e.player), x + i * cellW + cellW / 2 - 28, y + 76);
      ctx.fillStyle = R.TEAM.ai.color; ctx.fillText(String(e.ai), x + i * cellW + cellW / 2 + 28, y + 76);
    } else {
      ctx.fillStyle = 'rgba(143,178,214,0.4)'; ctx.fillText('–', x + i * cellW + cellW / 2, y + 76);
    }
  }
  ctx.textAlign = 'left';
}

function drawMatchResult(ctx) {
  overlayBackdrop(ctx, 0.66);
  ctx.save();
  const cx = cssW / 2;
  const x0 = cx - 390, y0 = 105, w = 780, h = 590;
  ctx.fillStyle = 'rgba(16,30,50,0.97)';
  roundRect(ctx, x0, y0, w, h, 20); ctx.fill();
  ctx.strokeStyle = 'rgba(120,160,205,0.35)'; ctx.lineWidth = 2; ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffe9a8';
  ctx.font = '700 24px Georgia, "Times New Roman", serif';
  ctx.fillText('MATCH RESULT', cx, y0 + 46);

  const p = state.scores.player, a = state.scores.ai;
  let head, sub, col;
  if (p > a) { head = 'RED WINS'; sub = 'HOME ICE AND A STEADY HAND — THE HOUSE IS YOURS.'; col = R.TEAM.player.color; }
  else if (a > p) { head = 'BLUE WINS'; sub = 'THE AI OUT-DREW YOU THIS TIME — RUN IT BACK.'; col = R.TEAM.ai.color; }
  else { head = 'A TIE — HAMMER DECIDES'; sub = `LEVEL AT ${p}–${a}. ${R.TEAM[state.hammer].name} held the last stone and takes the match.`; col = '#ffe9a8'; }
  ctx.fillStyle = col;
  ctx.font = '700 62px Georgia, "Times New Roman", serif';
  ctx.fillText(head, cx, y0 + 122);
  ctx.fillStyle = '#cfe2f5';
  ctx.font = '600 15px Trebuchet MS, Segoe UI, sans-serif';
  ctx.fillText(sub, cx, y0 + 156);

  ctx.font = '700 42px Trebuchet MS, Segoe UI, sans-serif';
  ctx.fillStyle = R.TEAM.player.color; ctx.fillText(`RED ${p}`, cx - 120, y0 + 222);
  ctx.fillStyle = 'rgba(160,190,220,0.6)'; ctx.font = '700 28px Trebuchet MS, Segoe UI, sans-serif'; ctx.fillText('–', cx, y0 + 218);
  ctx.fillStyle = R.TEAM.ai.color; ctx.font = '700 42px Trebuchet MS, Segoe UI, sans-serif'; ctx.fillText(`BLUE ${a}`, cx + 120, y0 + 222);

  drawEndStripBig(ctx, x0 + 46, y0 + 252, w - 92, 112, state.endScores);

  const buttons = [{ label: 'PLAY AGAIN', key: 'restart', primary: true }, { label: 'HOW TO PLAY', key: 'howto' }, { label: 'MAIN MENU', key: 'menu' }];
  ctx.textBaseline = 'middle';
  buttons.forEach((b, i) => {
    const bw = 220, bh = 48, gap = 16;
    const bx = cx - (bw * 3 + gap * 2) / 2 + i * (bw + gap), by = y0 + h - 100;
    ctx.fillStyle = b.primary ? '#d7263d' : 'rgba(24,44,72,0.96)';
    roundRect(ctx, bx, by, bw, bh, 12); ctx.fill();
    ctx.strokeStyle = b.primary ? 'rgba(255,225,225,0.65)' : 'rgba(120,160,205,0.42)'; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = b.primary ? '#fff' : '#dbe9f8';
    ctx.font = '700 17px Trebuchet MS, Segoe UI, sans-serif';
    ctx.fillText(b.label, bx + bw / 2, by + bh / 2 + 1);
  });
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#8fb2d6'; ctx.font = '600 13px Trebuchet MS, Segoe UI, sans-serif';
  ctx.fillText('Enter = play again  ·  R = restart  ·  H = how to play', cx, y0 + h - 20);
  ctx.restore();
}

// ------------------------------------------------------------------ shot presets
function place(team, x, y, rest = true) {
  const s = makeStone(team, x, y, { inPlay: true, crossed: true, moving: !rest });
  if (rest) s.inPlay = true;
  state.stones.push(s);
  return s;
}
function addTrail(points, team = 'player', life = 6.5) {
  state.trails.push({ pts: points, life, maxLife: 6.5, team, age: 1 });
}
function sprayPoints(y0, y1, xFn, step = 5.5) {
  const pts = [];
  for (let y = y0; y <= y1; y += step) {
    const x = xFn(y);
    pts.push({ x: x + (Math.random() - 0.5) * 8, y: y + (Math.random() - 0.5) * 3 });
    pts.push({ x: x + 9 + (Math.random() - 0.5) * 8, y: y + 2 + (Math.random() - 0.5) * 3 });
  }
  return pts;
}

function shotPreset(n) {
  state.shot = n;
  const H = HOUSE;
  const baseAim = { x: H.x, y: THROW_Y, deg: 0, power: 0.6, spin: 1, dragging: false, chargeT: 0 };
  if (n === 1) {
    // Cover / aiming scene: mid-end, both teams on the sheet, brush trail, HUD live.
    state.screen = 'play'; state.phase = 'aim'; state.end = 2; state.hammer = 'player';
    state.scores = { player: 3, ai: 2 };
    state.endScores = [{ end: 1, player: 3, ai: 2, team: 'player', points: 3 }];
    // hammer = player -> BLUE throws first, then RED... index 5 is RED's 3rd stone.
    state.throwIndex = 5;
    state.stones = [];
    place('player', H.x - 28, H.y + 18);
    place('player', H.x + 84, H.y - 44);
    place('ai', H.x + 26, H.y - 22);
    place('ai', H.x - 74, H.y - 70);
    place('player', H.x + 8, H.y + 92);
    place('ai', H.x - 14, H.y - 128);
    // brush trail from the last RED draw, curving with curl.
    addTrail(sprayPoints(H.y - 300, H.y + 30, (y) => H.x - 158 + Math.sin((y - H.y + 300) / 46) * 16), 'player', 6.5);
    state.aim = { ...baseAim, deg: 1.8, power: 0.64, spin: 1 };
    state.mouse = { x: 560, y: 300, onSheet: true, down: false };
    state.message = ''; state.messageT = 0;
    return;
  }
  if (n === 2) {
    // Mid-slide: RED stone sliding with the broom working and a long trail behind it.
    state.screen = 'play'; state.phase = 'slide'; state.end = 2; state.hammer = 'ai';
    state.scores = { player: 3, ai: 2 };
    state.endScores = [{ end: 1, player: 3, ai: 0, team: 'player', points: 3 }];
    // hammer = ai -> RED throws first (indices 0,2,4,6); index 3 means RED is on its 2nd stone now.
    state.throwIndex = 3;
    state.stones = [];
    place('player', H.x - 30, H.y + 26); place('player', H.x + 80, H.y - 30);
    place('ai', H.x + 18, H.y - 16); place('ai', H.x - 72, H.y - 62); place('ai', H.x + 4, H.y - 124);
    const mover = place('player', 372, 330, false);
    mover.moving = true; mover.spin = 1; mover.swept = true; mover.vx = 30; mover.vy = 190;
    mover.launchAngle = Math.atan2(mover.vy, mover.vx);
    // Trails: the swath the broom has laid behind the sliding stone, drifting right with its curl.
    addTrail(sprayPoints(26, 318, (y) => 352 - Math.pow((318 - y) / 300, 2) * -0 + ((318 - y) / 300) * 22 + Math.sin(y / 44) * 9), 'player', 6.4);
    addTrail(sprayPoints(40, 210, (y) => 344 + ((300 - y) / 300) * 16 + Math.cos(y / 36) * 7), 'player', 5.2);
    state.trails[0].life = 6.0; state.trails[0].maxLife = 6.4;
    state.sweeping = true;
    state.mouse = { x: 350, y: 310, onSheet: true, down: true };
    state.message = ''; state.messageT = 0;
    return;
  }
  if (n === 3) {
    // House close-up: both teams around the button, score mid-match, final shot aiming.
    state.screen = 'play'; state.phase = 'aim'; state.end = 3; state.hammer = 'player';
    state.scores = { player: 4, ai: 3 };
    state.endScores = [{ end: 1, player: 3, ai: 0, team: 'player', points: 3 }, { end: 2, player: 1, ai: 3, team: 'ai', points: 3 }];
    // hammer = player -> RED throws last: index 7 is RED's final stone.
    state.throwIndex = 7;
    state.stones = [];
    place('player', H.x - 22, H.y + 16);
    place('player', H.x + 66, H.y - 46);
    place('player', H.x + 8, H.y + 86);
    place('player', H.x - 102, H.y + 10);
    place('ai', H.x + 28, H.y - 20);
    place('ai', H.x - 70, H.y - 68);
    place('ai', H.x + 46, H.y + 72);
    addTrail(sprayPoints(H.y + 120, H.y + 40, (y) => H.x - 20 + Math.sin(y / 40) * 10), 'player', 4.2);
    state.aim = { ...baseAim, deg: -1.4, power: 0.58, spin: 1 };
    state.mouse = { x: 470, y: 270, onSheet: true, down: false };
    state.message = ''; state.messageT = 0;
    return;
  }
  if (n === 4) {
    // End summary overlay after end 2 of 4. End 1: BLUE scored 2 while RED
    // held the hammer (hammer passes to BLUE). End 2: RED scored 2 while BLUE
    // held the hammer, so the hammer passes back to BLUE.
    state.screen = 'endSummary'; state.phase = 'endSummary'; state.end = 2; state.hammer = 'ai';
    state.scores = { player: 3, ai: 2 };
    state.endScores = [{ end: 1, player: 1, ai: 2, team: 'ai', points: 2 }, { end: 2, player: 2, ai: 0, team: 'player', points: 2 }];
    state.throwIndex = 8;
    state.stones = [];
    place('player', H.x - 4, H.y - 4);
    place('player', H.x + 48, H.y + 24);
    place('player', H.x - 60, H.y + 42);
    place('player', H.x + 14, H.y + 104);
    place('ai', H.x + 34, H.y - 38);
    place('ai', H.x - 86, H.y - 66);
    place('ai', H.x + 10, H.y - 100);
    state.trails = [];
    state.message = ''; state.messageT = 0;
    state.mouse = { x: -1, y: -1, onSheet: false, down: false };
    return;
  }
}

// ------------------------------------------------------------------ input
function hitTitle(mx, my) {
  const cx = cssW / 2;
  const items = [['play', 320], ['howto', 260], ['sound', 260]];
  for (let i = 0; i < items.length; i++) {
    const w = items[i][1], x = cx - w / 2, y = 330 + i * 66;
    if (mx >= x && mx <= x + w && my >= y && my <= y + 52) return items[i][0];
  }
  return null;
}

function hitResult(mx, my) {
  const cx = cssW / 2, y0 = 105, h = 590;
  const bw = 220, gap = 16;
  const bx0 = cx - (bw * 3 + gap * 2) / 2, by = y0 + h - 100;
  for (let i = 0; i < 3; i++) {
    const bx = bx0 + i * (bw + gap);
    if (mx >= bx && mx <= bx + bw && my >= by && my <= by + 48) return ['restart', 'howto', 'menu'][i];
  }
  return null;
}

function pointerDown(clientX, clientY) {
  const p = toLogical(clientX, clientY);
  if (state.screen === 'title') {
    const hit = hitTitle(p.x, p.y);
    if (hit === 'play') { sfx('click'); startMatch(); }
    else if (hit === 'howto') { sfx('click'); state.screen = 'howto'; }
    else if (hit === 'sound') { toggleMute(); sfx('click'); }
    return;
  }
  if (state.screen === 'endSummary' && nextEndSummary) {
    // An end-summary click is only live once its "settling" pause has passed.
    return;
  }
  if (state.screen === 'howto') { sfx('click'); state.screen = state.shot ? (state.shot === 4 ? 'endSummary' : 'play') : 'title'; return; }
  if (state.screen === 'endSummary') { sfx('click'); nextEnd(); return; }
  if (state.screen === 'matchResult') {
    const hit = hitResult(p.x, p.y);
    if (hit === 'restart' || hit === null) { sfx('click'); startMatch(); }
    else if (hit === 'howto') { sfx('click'); state.screen = 'howto'; }
    else if (hit === 'menu') { sfx('click'); state.screen = 'title'; }
    return;
  }
  if (state.screen === 'play') {
    const onSheet = p.x <= SHEET_W || !isWide();
    state.mouse.down = true;
    // Only a player throw can be charged; the AI's throw is not the player's to release.
    if (state.phase === 'aim' && playerThrow() && onSheet) {
      state.aim.dragging = true; state.aim.chargeT = 0; state.phase = 'charging';
    }
  }
}

function pointerUp() {
  state.mouse.down = false;
  if (state.screen === 'play' && state.phase === 'charging') {
    // Any release of the press (wherever the pointer is) throws the stone.
    state.aim.dragging = false;
    sfx('click');
    beginPlayerThrow();
  }
}

function pointerMove(clientX, clientY) {
  const p = toLogical(clientX, clientY);
  const { s, ox, oy } = sheetOrigin();
  const sx = (p.x - ox) / s, sy = (p.y - oy) / s;
  state.mouse.x = sx; state.mouse.y = sy;
  state.mouse.onSheet = sx >= -10 && sx <= SHEET_W + 14 && sy >= -10 && sy <= SHEET_H + 14;
  if (state.screen === 'play' && state.phase === 'aim' && playerThrow() && sy < THROW_Y + 120) {
    // Aim: the pointer's horizontal offset from the launch line steers the stone.
    const dx = p.x - (ox + state.aim.x * s);
    state.aim.deg = clamp(dx / (10 * s), AIM_MIN_DEG, AIM_MAX_DEG);
  }
}

function keyDown(e) {
  const k = e.key;
  if (k === 'm' || k === 'M') { toggleMute(); return; }
  if (k === 'r' || k === 'R') {
    if (state.screen === 'title') return;
    startMatch(); sfx('click'); return;
  }
  if (state.screen === 'title') {
    if (k === 'Enter' || k === ' ') { e.preventDefault(); startMatch(); sfx('click'); }
    else if (k === 'h' || k === 'H') { state.screen = 'howto'; sfx('click'); }
    return;
  }
  if (state.screen === 'howto') {
    if (k === 'Escape' || k === 'Enter' || k === ' ' || k === 'h' || k === 'H') { state.screen = state.shot ? (state.shot === 4 ? 'endSummary' : 'play') : 'title'; sfx('click'); }
    return;
  }
  if (state.screen === 'endSummary') {
    if (k === 'Enter' || k === ' ') { e.preventDefault(); sfx('click'); nextEnd(); }
    return;
  }
  if (state.screen === 'matchResult') {
    if (k === 'Enter' || k === ' ') { e.preventDefault(); sfx('click'); startMatch(); }
    else if (k === 'Escape') state.screen = 'title';
    else if (k === 'h' || k === 'H') { state.screen = 'howto'; sfx('click'); }
    return;
  }
  if (state.screen !== 'play') return;
  if (!playerThrow()) return; // AI stones: the player has no controls until the AI's throw is done

  const aim = state.aim;
  if (k === 'ArrowLeft' || k === 'a' || k === 'A') { aim.deg = clamp(aim.deg - 0.8, AIM_MIN_DEG, AIM_MAX_DEG); e.preventDefault(); }
  else if (k === 'ArrowRight' || k === 'f' || k === 'F') { aim.deg = clamp(aim.deg + 0.8, AIM_MIN_DEG, AIM_MAX_DEG); e.preventDefault(); }
  else if (k === 's' || k === 'S') { if (state.phase === 'aim') aim.power = clamp(aim.power - 0.04, 0.05, 1); }
  else if (k === 'd' || k === 'D') { if (state.phase === 'aim') aim.power = clamp(aim.power + 0.04, 0.05, 1); }
  else if (k === 'q' || k === 'Q') { if (state.phase === 'aim') aim.spin = -1; }
  else if (k === 'e' || k === 'E') { if (state.phase === 'aim') aim.spin = 1; }
  else if (k === 'c' || k === 'C') { if (state.phase === 'aim') aim.spin = -aim.spin; }
  else if (k === ' ' || k === 'Enter') {
    e.preventDefault();
    if (state.phase === 'aim') { aim.chargeT = 0; state.phase = 'charging'; }
    else if (state.phase === 'charging') { state.phase = 'aim'; }
  }
  else if (k === 'Escape' && state.phase === 'charging') { state.phase = 'aim'; }
}

// ------------------------------------------------------------------ boot
function resize() {
  dpr = Math.min(2, window.devicePixelRatio || 1);
  cssW = window.innerWidth; cssH = window.innerHeight;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  canvas.style.width = cssW + 'px';
  canvas.style.height = cssH + 'px';
}

let lastT = 0;
function frame(now) {
  const dt = Math.min(0.05, (now - lastT) / 1000 || 0);
  lastT = now;
  update(dt);
  draw();
  requestAnimationFrame(frame);
}

function boot() {
  canvas = document.getElementById('game');
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.id = 'game';
    document.body.appendChild(canvas);
  }
  ctx = canvas.getContext('2d');
  initAudio();
  resize();
  window.addEventListener('resize', resize);
  window.addEventListener('pointermove', (e) => pointerMove(e.clientX, e.clientY));
  window.addEventListener('pointerdown', (e) => { pointerMove(e.clientX, e.clientY); pointerDown(e.clientX, e.clientY); });
  // Releasing anywhere — inside or outside the canvas — completes a throw.
  window.addEventListener('pointerup', (e) => pointerUp(e.clientX, e.clientY));
  window.addEventListener('blur', () => { if (state.phase === 'charging') { state.phase = 'aim'; state.aim.dragging = false; } state.mouse.down = false; });
  window.addEventListener('keydown', keyDown);

  const q = new URLSearchParams(location.search);
  const shot = q.get('shot');
  const n = shot ? Number(shot) : 0;
  if (n >= 1 && n <= 4) shotPreset(n);
  else { newMatch(); state.screen = 'title'; }

  // Small read-only readout for automated checks (and curious players).
  window.__curling = () => ({
    screen: state.screen, phase: state.phase, end: state.end, hammer: state.hammer,
    throwIndex: state.throwIndex, scores: { ...state.scores }, endScores: state.endScores.map((e) => ({ ...e })),
    stones: state.stones.length, moving: state.stones.filter((s) => s.moving).length,
    inHouse: state.stones.filter(inHouse).length, trails: state.trails.length,
    power: state.aim.power, spin: state.aim.spin, deg: state.aim.deg, swept: state.sweeping,
  });

  requestAnimationFrame((t) => { lastT = t; frame(t); });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
