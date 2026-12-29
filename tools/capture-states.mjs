// tools/capture-states.mjs — dev-only: capture the title screen, how-to and
// match-result overlays by driving the page through its own UI (not shot presets).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'game');
const outDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '.state-shots');
fs.mkdirSync(outDir, { recursive: true });
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const p = u.pathname === '/' ? '/index.html' : decodeURIComponent(u.pathname);
  fs.readFile(path.join(root, p), (err, buf) => { if (err) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'Content-Type': p.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8' }); res.end(buf); });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const chromePath = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const profile = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'cdp-states-'));
const dbgPort = 9600 + Math.floor(Math.random() * 300);
const chrome = spawn(chromePath, ['--headless=new', '--disable-gpu', '--mute-audio', `--remote-debugging-port=${dbgPort}`, `--user-data-dir=${profile}`, '--window-size=1280,800', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws, id = 0; const pending = new Map(); const errors = [];
const send = (m, p = {}) => new Promise((res, rej) => { const n = ++id; pending.set(n, { res, rej }); ws.send(JSON.stringify({ id: n, method: m, params: p })); });
const evalJs = async (e) => (await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true })).result?.value;
const key = async (k, code, keyCode) => { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode }); };
const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'jpeg', quality: 86 }); const f = path.join(outDir, name); fs.writeFileSync(f, Buffer.from(r.data, 'base64')); console.log('saved', f, fs.statSync(f).size); };
for (let i = 0; i < 80; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json(); const p = l.find((t) => t.type === 'page' && t.webSocketDebuggerUrl); if (p) { ws = new WebSocket(p.webSocketDebuggerUrl); break; } } catch {} await sleep(150); }
await new Promise((r) => { ws.onopen = r; });
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); return; } if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' ')); };
await send('Page.enable'); await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: `http://127.0.0.1:${port}/index.html` });
await sleep(900);
await shot('title.jpg');
await key('h', 'KeyH', 72); await sleep(300); await shot('howto.jpg');
await key('Enter', 'Enter', 13); await sleep(300);
console.log('after howto->?', JSON.stringify(await evalJs('window.__curling()')));
await key('Enter', 'Enter', 13); await sleep(300);
console.log('after enter:', JSON.stringify(await evalJs('({screen: window.__curling().screen, phase: window.__curling().phase})')));
console.log('errors:', JSON.stringify(errors));
ws.close(); chrome.kill(); server.close(); await sleep(150); try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
