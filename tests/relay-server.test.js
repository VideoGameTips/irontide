// The multiplayer relay takes packets from anyone who can open a socket. One packet it does not
// understand must never end the battle for everybody else.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createRequire } = require('node:module');

const SERVER = path.join(__dirname, '..', 'server', 'server.js');
let WebSocket = null;
try { WebSocket = createRequire(SERVER)('ws'); } catch { /* no npm ci in server/: skipped below */ }
const SKIP = WebSocket ? {} : { skip: 'run `npm ci` in server/ to exercise these' };
const PORT = 4229;

let child, dead = false;
test.before(async () => {
  if (!WebSocket) return;
  child = spawn(process.execPath, [SERVER], { env: { ...process.env, PORT }, stdio: 'ignore' });
  child.on('exit', () => { dead = true; });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/health`)).ok) return; } catch { /* still starting */ }
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error('the relay did not start');
});
test.after(() => child && child.kill());

const wait = ms => new Promise(r => setTimeout(r, ms));
async function captain(name, side = 'blue', server = 'Pacific One') {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/play`), got = [];
  ws.on('message', d => got.push(JSON.parse(d)));
  ws.on('error', () => {});
  await new Promise(r => ws.on('open', r));
  const next = async type => { for (let i = 0; i < 60; i++) { const m = got.find(x => x.type === type); if (m) return m; await wait(20); } return null; };
  ws.send(JSON.stringify({ type: 'join', server, side, name }));
  return { ws, got, next, joined: await next('joined') };
}
const alive = async () => { await wait(120); assert.equal(dead, false, 'the relay process stopped'); assert.ok((await fetch(`http://127.0.0.1:${PORT}/health`)).ok); };

test('packets that are not packets do not stop the relay', SKIP, async () => {
  const a = await captain('A');
  for (const junk of ['null', '5', '"x"', '[]', '{}', '{"type":null}', 'not json', '{"type":"join","server":{"a":1}}']) a.ws.send(junk);
  await alive(); a.ws.close();
});

test('a room made from nothing does not stop the relay', SKIP, async () => {
  const r = await fetch(`http://127.0.0.1:${PORT}/servers`, { method: 'POST', body: 'null' }).catch(() => null);
  assert.ok(r && r.status < 500);
  await alive();
});

test('a huge packet is refused, not copied to the whole room', SKIP, async () => {
  const a = await captain('A'), b = await captain('B', 'red');
  a.ws.send(JSON.stringify({ type: 'state', state: { x: 1, junk: 'x'.repeat(200000) } }));
  await wait(250);
  assert.equal(b.got.filter(m => m.type === 'state').length, 0);
  await alive(); a.ws.close(); b.ws.close();
});

test('only a ship\'s own numbers are passed on', SKIP, async () => {
  const a = await captain('A'), b = await captain('B', 'red');
  a.ws.send(JSON.stringify({ type: 'state', from: 'someone-else', state: { x: 12, z: '<b>', heading: 1e400, hp: 90, maxhp: 100, shipId: 'destroyer', extra: { deep: [1] } } }));
  const m = await b.next('state');
  assert.deepEqual(m.state, { x: 12, hp: 90, maxhp: 100, shipId: 'destroyer' });
  assert.equal(m.from, a.joined.id);
  a.ws.close(); b.ws.close();
});

test('someone who floods the room is slowed down', SKIP, async () => {
  const a = await captain('A'), b = await captain('B', 'red');
  for (let i = 0; i < 600; i++) a.ws.send(JSON.stringify({ type: 'state', state: { x: i } }));
  await wait(400);
  const n = b.got.filter(m => m.type === 'state').length;
  assert.ok(n > 0 && n < 120, `${n} of 600 got through`);
  await alive(); a.ws.close(); b.ws.close();
});

test('a Chinese name stays a name, and markup does not', SKIP, async () => {
  const a = await captain('小明 <b>1</b>');
  const b = await captain('B', 'red');
  assert.equal(b.joined.peers.find(p => p.id === a.joined.id).name, '小明 b1b');
  a.ws.close(); b.ws.close();
});

test('leaving tells the others, and the captain can come back', SKIP, async () => {
  const a = await captain('A'), b = await captain('B', 'red');
  a.ws.terminate();
  assert.equal((await b.next('playerLeft')).id, a.joined.id);
  const again = await captain('A');
  assert.ok(again.joined.peers.some(p => p.id === b.joined.id));
  again.ws.close(); b.ws.close();
});

test('a stranger cannot put a room of their own in everybody\'s list', SKIP, async () => {
  const a = await captain('A', 'blue', 'something rude');
  assert.equal(a.joined, null);
  assert.ok(await a.next('error'));
  const { servers } = await (await fetch(`http://127.0.0.1:${PORT}/servers`)).json();
  assert.ok(!servers.some(s => /rude/.test(s.name)));
  a.ws.close();
});

test('nothing but a ship is copied to the others', SKIP, async () => {
  const a = await captain('A'), b = await captain('B', 'red');
  for (const type of ['input', 'fire', 'event']) a.ws.send(JSON.stringify({ type, text: 'hello' }));
  await wait(200);
  assert.ok(!b.got.some(m => m.text));
  a.ws.close(); b.ws.close();
});

test('there is an end to how many can connect', SKIP, async () => {
  const all = Array.from({ length: 170 }, () => new WebSocket(`ws://127.0.0.1:${PORT}/play`));
  all.forEach(ws => ws.on('error', () => {}));
  await wait(700);
  const open = all.filter(ws => ws.readyState === 1).length;
  assert.ok(open > 100 && open <= 150, `${open} are in`);
  all.forEach(ws => ws.terminate());
  await wait(200);
  const later = await captain('A');
  assert.ok(later.joined, 'room again once they left');
  later.ws.close();
});
