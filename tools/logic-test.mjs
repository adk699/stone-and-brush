// tools/logic-test.mjs — dev-only: drives the real page in headless Chrome via
// CDP. Plays a full 4-end match: player throws with mouse charge/release and
// sweeping, AI throws by itself, end summaries, hammer rotation, match result,
// then R restart. Prints a trace and fails on any console error or stuck state.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'game');
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const p = u.pathname === '/' ? '/index.html' : decodeURIComponent(u.pathname);
  const file = path.join(root, p);
  if (!file.startsWith(root)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, buf) => { if (err) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' }); res.end(buf); });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const chromePath = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p));
const profile = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'cdp-logic-'));
const dbgPort = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn(chromePath, ['--headless=new', '--disable-gpu', '--mute-audio', '--no-first-run', `--remote-debugging-port=${dbgPort}`, `--user-data-dir=${profile}`, '--window-size=1280,800', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getWs() { for (let i = 0; i < 80; i++) { try { const list = await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json(); const pg = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl); if (pg) return pg.webSocketDebuggerUrl; } catch {} await sleep(150); } throw new Error('no cdp'); }
let ws, id = 0; const pending = new Map(); const errors = [];
const send = (method, params = {}) => new Promise((res, rej) => { const n = ++id; pending.set(n, { res, rej }); ws.send(JSON.stringify({ id: n, method, params })); });
const evalJs = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
const key = async (k, code, keyCode) => { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, text: k.length === 1 ? k : undefined }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode }); };
const mouse = (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, buttons: type === 'mouseReleased' ? 0 : 1 });
const st = () => evalJs('window.__curling()');
try {
  ws = new WebSocket(await getWs());
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); return; } if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' ')); };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/index.html` });
  await sleep(700);
  let s = await st();
  console.log('boot:', JSON.stringify({ screen: s.screen, phase: s.phase, end: s.end, hammer: s.hammer }));
  if (s.screen !== 'title') throw new Error('expected title screen');

  await key('Enter', 'Enter', 13);
  await sleep(300);
  s = await st();
  if (s.screen !== 'play') throw new Error('expected play after Enter, got ' + JSON.stringify(s));
  // hammer = player -> BLUE (AI) throws first; wait for the AI's stone, then our aim turn.
  for (let i = 0; i < 120 && s.phase !== 'aim'; i++) { await sleep(100); s = await st(); }
  console.log('after Enter:', JSON.stringify({ screen: s.screen, phase: s.phase, throwIndex: s.throwIndex, hammer: s.hammer, stones: s.stones }));
  if (s.phase !== 'aim' || s.throwIndex !== 1) throw new Error('expected RED aim at throw 1, got ' + JSON.stringify(s));

  const endsSeen = [];
  let sweeps = 0, sweptSeen = 0, playerThrows = 0, aiThrowsSeen = 0, lastThrowIndex = 0, guard = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < 260000) {
    s = await st();
    if (s.screen === 'matchResult') { console.log('MATCH RESULT: scores', JSON.stringify(s.scores), 'ends', JSON.stringify(s.endScores.map(e => [e.player, e.ai]))); break; }
    if (s.screen === 'endSummary') {
      if (!endsSeen.includes(s.end)) { endsSeen.push(s.end); console.log(`end ${s.end} summary:`, JSON.stringify(s.endScores[s.endScores.length - 1]), 'totals', JSON.stringify(s.scores), 'next hammer', s.hammer); }
      await sleep(700); // let the settle pause expire
      await key('Enter', 'Enter', 13);
      await sleep(350);
      continue;
    }
    if (s.phase === 'aim') {
      // aim: random fine bump left/right, random curl flip
      for (let i = 0, n = Math.floor(Math.random() * 4); i < n; i++) { await key(Math.random() < 0.5 ? 'a' : 'f', 'KeyA', 65); await sleep(20); }
      if (Math.random() < 0.5) { await key('q', 'KeyQ', 81); await sleep(20); }
      if (Math.random() < 0.3) { await key('d', 'KeyD', 68); await sleep(20); }
      const hold = 450 + Math.random() * 900;
      const px = Math.round(430 + Math.random() * 120), py = 150;
      await mouse('mouseMoved', px, py);
      await sleep(40);
      await mouse('mousePressed', px, py);
      await sleep(hold);
      await mouse('mouseMoved', px, py);
      await mouse('mouseReleased', px, py);
      await sleep(80);
      const a = await st();
      // The stone may already be sliding, have finished, or the AI may already be next.
      const threw = a.throwIndex !== s.throwIndex || a.phase === 'slide' || a.screen === 'endSummary' || a.screen === 'matchResult';
      if (!threw) throw new Error('release did not throw: ' + JSON.stringify(a) + ' (was ' + JSON.stringify({ phase: s.phase, ti: s.throwIndex }) + ')');
      playerThrows++;
      // Sweep while the stone slides: hold on the ice and wiggle the broom.
      await mouse('mouseMoved', 300, 260);
      await mouse('mousePressed', 300, 260);
      let held = 0, sw = 0;
      for (let i = 0; i < 80; i++) {
        await sleep(25);
        const t = await st();
        if (t.screen !== 'play' || t.phase !== 'slide') break;
        if (t.swept) sw++;
        held += 25;
        await mouse('mouseMoved', 300 + (i % 2) * 22, 260 + (i % 3) * 5);
      }
      await mouse('mouseMoved', 300, 260);
      await mouse('mouseReleased', 300, 260);
      if (held > 75) sweeps++;
      if (sw > 0) sweptSeen++;
      // Let the slide and the AI's reply finish, then wait for our next aim turn.
      for (let i = 0; i < 220; i++) {
        await sleep(100);
        const t = await st();
        if (t.screen === 'endSummary' || t.screen === 'matchResult') break;
        if (t.phase === 'aim' && t.throwIndex > a.throwIndex) break;
      }
      continue;
    }
    await sleep(80);
    if (++guard > 4000) throw new Error('stuck in phase ' + s.phase);
  }
  if (!endsSeen.length) throw new Error('no end summary seen; last state ' + JSON.stringify(await st()));
  console.log(`ends: ${endsSeen.join(',')} | playerThrows: ${playerThrows} | sweeps: ${sweeps} | sweptFrames: ${sweptSeen} | console errors: ${errors.length}`);
  if (errors.length) throw new Error('console errors: ' + JSON.stringify(errors));

  // Restart with R from the match result.
  await key('r', 'KeyR', 82);
  await sleep(300);
  s = await st();
  console.log('after R:', JSON.stringify({ screen: s.screen, end: s.end, throwIndex: s.throwIndex, scores: s.scores, hammer: s.hammer }));
  if (s.screen !== 'play' || s.end !== 1 || s.throwIndex !== 0 || s.scores.player !== 0 || s.scores.ai !== 0) throw new Error('restart failed');
  console.log('OK');
} catch (e) {
  console.error('LOGIC TEST FAILED:', e.message, '| console errors:', JSON.stringify(errors));
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch {}
  try { chrome.kill(); } catch {}
  server.close();
  await sleep(150);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
