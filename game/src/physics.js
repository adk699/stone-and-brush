// physics.js — ice sheet geometry, stone motion and collision model.
// Units are "sheet pixels": the sheet is SHEET_W x SHEET_H (700x800) drawn
// 1:1 at the 1280x800 default viewport; the canvas scales with the window.
//
// Coordinates: the sheet spans x 0..700, y 0..800. The house sits toward the
// bottom (centre HOUSE.x, HOUSE.y = 350, 520). The player always throws from
// the top toward the house; the AI throws from the bottom toward the same
// house. A stone is only worth points if it finishes inside the house
// (the outer 12-foot ring).

export const SHEET_W = 700;
export const SHEET_H = 800;

export const HOUSE = { x: 350, y: 520 };
export const RING_RADII = [181.5, 121, 60.5]; // 12-foot, 8-foot, 4-foot
export const BUTTON_R = 15;

export const STONE_R = 20;       // drawn radius
export const COLLIDE_R = 42;     // physics radius for stone-on-stone contact

export const HOG_FRONT = 100;    // the hog line at the player's (top) end
export const HOG_BACK = 760;     // the hog line at the AI's (bottom) end

export const THROW_Y = 22;       // where the player's stone is set before release
export const THROW_Y_B = SHEET_H - 22; // where the AI's stone is set

// Speeds are calibrated to the sheet (800 px long, hack at y=22, button at
// y=520, so the hack-to-button carry is 498 px): carry = v^2 / (2 * FRICTION).
//   power 0.00 -> ~130 px (short of the house)
//   power 0.45 -> ~375 px (in front of the house)
//   power 0.62 -> ~497 px (the button)
//   power 0.75 -> ~600 px (8-foot ring, the back of the house)
//   power 0.90 -> ~740 px (through the house)
//   power 1.00 -> ~830 px (out the back past the hog line)
export const MAX_SPEED = 400;    // px/s at power 1
export const MIN_SPEED = 160;    // px/s at power 0
export const FRICTION = 96;      // px/s^2 deceleration on bare ice
export const SWEEP_FRICTION = 82; // deceleration while the team's brush works (+~70-90 px carry)
export const CURL_ACCEL = 9;     // sideways curl acceleration at full strength (bends ~10-25 px over a draw)
export const SWEEP_STRAIGHTEN = 0.55; // fraction of curl cancelled while swept
export const REST_SPEED = 8;     // below this a stone is at rest
export const RESTITUTION = 0.95;
export const AIM_MIN_DEG = -10;  // aim is clamped to the forward direction
export const AIM_MAX_DEG = 10;

let nextId = 1;
export function makeStone(team, x, y, extra) {
  return {
    id: nextId++, team, x, y, vx: 0, vy: 0, spin: 0, moving: false,
    inPlay: false, crossed: false, out: null, swept: false, launchAngle: 0,
    ...extra,
  };
}

export function speedOf(s) { return Math.hypot(s.vx, s.vy); }

export function isOnIce(s) { return s.inPlay && !s.out; }

/** Any stone still sliding (including stones knocked by a throw). */
export function anyMoving(stones) { return stones.some((s) => s.moving); }
/** Stones of a given team still sliding (used to steer sweeping). */
export function anyMovingOf(stones, team) { return stones.some((s) => s.team === team && s.moving); }

/** Put a stone in motion from the hack. dir = +1 (player, downward) or -1 (AI, upward). */
export function launchStone(s, aimDeg, power, spin, dir) {
  const speed = MIN_SPEED + (MAX_SPEED - MIN_SPEED) * power;
  const ang = (aimDeg * Math.PI) / 180;
  s.vx = Math.sin(ang) * speed;
  s.vy = Math.cos(ang) * speed * dir;
  s.spin = spin;
  s.moving = true;
  s.inPlay = true;
  s.crossed = false;
  s.out = null;
  s.launchAngle = Math.atan2(s.vy, s.vx);
  s.launchSpeed = speed;
}

/** Sweep-accelerated distance estimate (no collisions), used by the aim preview. */
export function estimateStop(x, y, aimDeg, power, spin, dir, swept) {
  const speed = MIN_SPEED + (MAX_SPEED - MIN_SPEED) * power;
  const drag = swept ? SWEEP_FRICTION : FRICTION;
  const dist = (speed * speed) / (2 * drag);
  const ang = (aimDeg * Math.PI) / 180;
  // Ignore curl in the readout; players learn to judge the handle themselves.
  return { x: x + Math.sin(ang) * dist, y: y + Math.cos(ang) * dist * dir, dist };
}

/** Advance all moving stones by dt seconds. Returns sound/visual events. */
export function stepPhysics(stones, dt) {
  const events = [];
  for (const s of stones) {
    if (!s.moving) continue;
    const sp = Math.hypot(s.vx, s.vy);
    if (sp < REST_SPEED) { s.vx = 0; s.vy = 0; s.moving = false; s.swept = false; continue; }
    const drag = s.swept ? SWEEP_FRICTION : FRICTION;
    const nsp = Math.max(0, sp - drag * dt);
    const ux = s.vx / sp, uy = s.vy / sp;

    // Curl: a sideways acceleration toward the handle's side, growing with
    // speed so the path bends more the harder the stone runs. Sweeping
    // cancels most of it.
    if (s.spin !== 0) {
      const turn = s.spin * CURL_ACCEL * Math.min(1, sp / 420) * (s.swept ? 1 - SWEEP_STRAIGHTEN : 1);
      // Right-hand spin (spin>0) on a downward stone curves it to the left of
      // the thrower: perpendicular = (-uy, ux) points to the thrower's right.
      s.vx += -uy * turn * dt;
      s.vy += ux * turn * dt;
    }
    // Renormalise direction after the curl nudge.
    const m = Math.hypot(s.vx, s.vy) || 1;
    s.vx = (s.vx / m) * nsp;
    s.vy = (s.vy / m) * nsp;
    s.x += s.vx * dt;
    s.y += s.vy * dt;

    if (!s.crossed) {
      // Crossed the near (release) hog line: from here the stone is live.
      if ((s.team === 'player' && s.y > HOG_FRONT) || (s.team === 'ai' && s.y < HOG_BACK)) s.crossed = true;
    }
    // Boards: side cushions bounce with damping.
    if (s.x < STONE_R) { s.x = STONE_R; s.vx = Math.abs(s.vx) * 0.5; events.push({ type: 'board', x: s.x, y: s.y, strength: Math.min(1, Math.abs(s.vx) / 500) }); }
    if (s.x > SHEET_W - STONE_R) { s.x = SHEET_W - STONE_R; s.vx = -Math.abs(s.vx) * 0.5; events.push({ type: 'board', x: s.x, y: s.y, strength: Math.min(1, Math.abs(s.vx) / 500) }); }
    // Over the back of the sheet (past the far hog line and its 34px apron): the stone is out.
    // The near hog line is the release point — a stone leaving through the top of the
    // sheet (knocked back past its own hog) is out too, but only once it is fully past it.
    const outBack = s.y > HOG_BACK + 34;
    const outFront = s.y < HOG_FRONT - 34 && s.crossed;
    if (outBack || outFront) {
      s.out = 'hog';
      s.moving = false;
      s.vx = 0; s.vy = 0;
      events.push({ type: 'out', x: s.x, y: s.y });
    }
  }

  // Stone-on-stone collisions: equal-mass elastic response along the normal.
  for (let i = 0; i < stones.length; i++) {
    const a = stones[i];
    if (!isOnIce(a)) continue;
    for (let j = i + 1; j < stones.length; j++) {
      const b = stones[j];
      if (!isOnIce(b)) continue;
      if (!a.moving && !b.moving) continue;
      const dx = b.x - a.x, dy = b.y - a.y;
      let d = Math.hypot(dx, dy);
      const min = COLLIDE_R;
      if (d >= min) continue;
      if (d === 0) d = 0.001;
      const nx = dx / d, ny = dy / d;
      const overlap = (min - d) / 2;
      a.x -= nx * overlap; a.y -= ny * overlap;
      b.x += nx * overlap; b.y += ny * overlap;
      const rvx = b.vx - a.vx, rvy = b.vy - a.vy;
      const vn = rvx * nx + rvy * ny;
      if (vn > 0) continue; // already separating
      const imp = (-(1 + RESTITUTION) * vn) / 2;
      a.vx -= imp * nx; a.vy -= imp * ny;
      b.vx += imp * nx; b.vy += imp * ny;
      // A resting stone nudged by a slow one wakes up.
      if (!a.moving && speedOf(a) >= REST_SPEED) a.moving = true;
      if (!b.moving && speedOf(b) >= REST_SPEED) b.moving = true;
      if (Math.abs(vn) > 30) {
        events.push({ type: 'collide', strength: Math.min(1, Math.abs(vn) / 520), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
      }
    }
  }
  return events;
}

/** Distance from the button. */
export function distToButton(s) { return Math.hypot(s.x - HOUSE.x, s.y - HOUSE.y); }

/** A stone scores only if it is at rest, in play, and inside the house (outer ring). */
export function inHouse(s) {
  return isOnIce(s) && !s.moving && distToButton(s) <= RING_RADII[0];
}

/** Count the end: closest stone to the button decides who scores,
 *  and how many of that team's stones sit closer than the opponent's closest. */
export function scoreEnd(stones) {
  const live = stones.filter(inHouse).map((s) => ({ team: s.team, d: distToButton(s) })).sort((a, b) => a.d - b.d);
  if (live.length === 0) return { team: null, points: 0 };
  const team = live[0].team;
  let points = 0;
  for (const s of live) { if (s.team === team) points++; else break; }
  return { team, points };
}
