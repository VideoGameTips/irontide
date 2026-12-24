import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || undefined;   // on the site: 127.0.0.1, so only the web server can reach it
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(HERE, '..');
const GAME_INDEX = path.join(REPO_ROOT, 'index.html');
const ROOM_IDLE_MS = 20 * 60 * 1000;
const CLIENT_IDLE_MS = 45 * 1000;
const MAX_ROOMS = 32;
const MAX_PLAYERS_PER_ROOM = 16;
const MAX_PACKET_BYTES = 4096;      // a ship's state is about 150
const PACKETS_PER_SECOND = 30;      // the game sends 7
const MAX_CONNECTIONS = 150;        // four full rooms, and people choosing one
const DEFAULT_ROOM_NAMES = [
  'Pacific One',
  'Iron Strait',
  'Storm Harbor',
  'Leviathan Sea',
];

/** @type {Map<string, Room>} */
const rooms = new Map();

class Room {
  constructor(name, mode = 'battle') {
    this.id = roomIdFrom(name);
    this.name = cleanText(name, 28) || 'Iron Tide Server';
    this.mode = cleanText(mode, 18) || 'battle';
    this.createdAt = Date.now();
    this.lastActiveAt = Date.now();
    this.clients = new Map();
    this.state = {
      seed: Math.floor(Math.random() * 1_000_000_000),
      weather: 'auto',
      allowBothSides: true,
      playerSpawns: {
        blue: { x: -1800, y: 0, z: 0, heading: Math.PI * 0.5 },
        red: { x: 1800, y: 0, z: 0, heading: -Math.PI * 0.5 },
        spectator: { x: 0, y: 450, z: 0, heading: 0 },
      },
    };
  }

  summary() {
    const sides = { blue: 0, red: 0, spectator: 0 };
    for (const c of this.clients.values()) sides[c.side] = (sides[c.side] || 0) + 1;
    return {
      id: this.id,
      name: this.name,
      mode: this.mode,
      players: this.clients.size,
      maxPlayers: MAX_PLAYERS_PER_ROOM,
      sides,
      seed: this.state.seed,
      ageSec: Math.round((Date.now() - this.createdAt) / 1000),
    };
  }
}

function roomIdFrom(name) {
  const base = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32);
  return base || `room-${randomUUID().slice(0, 8)}`;
}

function cleanText(value, max = 80) {
  // letters and digits of any language: a captain called 小明 is not "Captain 3f2a"
  return [...String(value ?? '').replace(/[^\p{L}\p{N}_ .:'-]/gu, '').trim()].slice(0, max).join('');
}

// What one ship may say about itself. Everything a stranger sends is copied to the whole room, so
// only the fields the game reads go through, and only when they are what they claim to be.
function shipState(raw) {
  const out = {};
  for (const key of ['x', 'z', 'heading', 'hp', 'maxhp']) {
    if (typeof raw[key] === 'number' && Number.isFinite(raw[key])) out[key] = raw[key];
  }
  if (typeof raw.shipId === 'string') out.shipId = cleanText(raw.shipId, 24);
  return out;
}

const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v);

function safeJson(data) {
  try {
    return JSON.stringify(data);
  } catch {
    return '{"type":"error","message":"Could not serialize packet"}';
  }
}

function send(ws, packet) {
  if (ws.readyState === ws.OPEN) ws.send(safeJson(packet));
}

function broadcast(room, packet, exceptWs = null) {
  const body = safeJson(packet);
  for (const client of room.clients.values()) {
    if (client.ws !== exceptWs && client.ws.readyState === client.ws.OPEN) client.ws.send(body);
  }
}

function getOrCreateRoom(name, mode) {
  if (rooms.size >= MAX_ROOMS && !rooms.has(roomIdFrom(name))) return null;
  const id = roomIdFrom(name || DEFAULT_ROOM_NAMES[0]);
  let room = rooms.get(id);
  if (!room) {
    room = new Room(name || DEFAULT_ROOM_NAMES[rooms.size % DEFAULT_ROOM_NAMES.length], mode);
    rooms.set(room.id, room);
  }
  return room;
}

function seedDefaultRooms() {
  for (const name of DEFAULT_ROOM_NAMES) getOrCreateRoom(name, 'battle');
}

function allRooms() {
  return [...rooms.values()].map(r => r.summary());
}

function parseBody(req) {
  return new Promise(resolve => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 8192) req.destroy();
    });
    req.on('end', () => {
      try { const parsed = body ? JSON.parse(body) : {}; resolve(isMap(parsed) ? parsed : {}); }
      catch { resolve({}); }
    });
    req.on('close', () => resolve({}));
    req.on('error', () => resolve({}));
  });
}

function writeJson(res, status, payload) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'content-type',
  });
  res.end(JSON.stringify(payload, null, 2));
}

async function serveGame(res) {
  try {
    const html = await readFile(GAME_INDEX, 'utf8');
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(html);
  } catch (err) {
    writeJson(res, 500, {
      error: 'Game page missing from deployment.',
      expected: 'index.html (repo root)',
      detail: err.message,
    });
  }
}

// The game page loads a handful of local assets: scripts under vendor/ and js/, plus the
// PWA files (manifest.json, sw.js, icons/*.png). Serve only those shapes — resolved and
// prefix-checked so ../ traversal cannot escape the repo.
const STATIC_TYPES = {
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
};
async function serveStatic(res, urlPath) {
  const clean = path.normalize(urlPath).replace(/^([/\\])+/, '');
  const abs = path.resolve(REPO_ROOT, clean);
  const ext = path.extname(abs);
  const allowedRoots = [
    path.resolve(REPO_ROOT, 'vendor'),
    path.resolve(REPO_ROOT, 'js'),
    path.resolve(REPO_ROOT, 'icons'),
  ];
  const rootFile = abs === path.resolve(REPO_ROOT, 'manifest.json') || abs === path.resolve(REPO_ROOT, 'sw.js');
  const inRoots = allowedRoots.some((r) => abs.startsWith(r + path.sep));
  if (!STATIC_TYPES[ext] || (!inRoots && !rootFile)) {
    return writeJson(res, 404, { error: 'Not found.' });
  }
  try {
    const body = await readFile(abs);
    res.writeHead(200, {
      'content-type': STATIC_TYPES[ext],
      // sw.js must never be cached long — a stale worker pins a stale game
      'cache-control': rootFile ? 'no-cache' : 'public, max-age=86400',
    });
    res.end(body);
  } catch (err) {
    writeJson(res, 404, { error: clean + ' missing from deployment.', detail: err.message });
  }
}

const server = http.createServer((req, res) => {
  // a request that goes wrong is one bad answer, never the end of every battle on this server
  route(req, res).catch(() => { if (!res.headersSent) writeJson(res, 500, { error: 'Server error' }); else res.end(); });
});

async function route(req, res) {
  // Route on the PATH alone. req.url carries the query string, so every route below used
  // to miss on a documented debug flag — /?touch=1 and /?sw=1 both 404'd on this server.
  const path0 = (req.url || '/').split('?')[0];
  if (req.method === 'OPTIONS') return writeJson(res, 204, {});
  if (path0 === '/' || path0 === '/index.html') return serveGame(res);
  if (path0 === '/favicon.ico') { res.writeHead(204); return res.end(); }
  if ((path0.startsWith('/vendor/') || path0.startsWith('/js/')) && path0.endsWith('.js')) return serveStatic(res, path0);
  if (path0 === '/manifest.json' || path0 === '/sw.js' || (path0.startsWith('/icons/') && path0.endsWith('.png'))) return serveStatic(res, path0);
  if (path0 === '/health') {
    return writeJson(res, 200, {
      ok: true,
      service: 'iron-tide-relay',
      game: '/',
      rooms: rooms.size,
      players: [...rooms.values()].reduce((n, r) => n + r.clients.size, 0),
      websocket: '/play',
    });
  }
  if (path0 === '/servers' && req.method === 'GET') return writeJson(res, 200, { servers: allRooms() });
  if (path0 === '/servers' && req.method === 'POST') {
    const body = await parseBody(req);
    const room = getOrCreateRoom(body.name, body.mode);
    if (!room) return writeJson(res, 429, { error: 'Too many rooms are already active.' });
    return writeJson(res, 201, { server: room.summary() });
  }
  writeJson(res, 404, { error: 'Not found' });
}

const wss = new WebSocketServer({ server, path: '/play', maxPayload: MAX_PACKET_BYTES });

const connections = new Set();

wss.on('connection', ws => {
  if (connections.size >= MAX_CONNECTIONS) {
    send(ws, { type: 'error', message: 'No room slots available.' });
    return ws.close();
  }
  const client = {
    id: randomUUID().slice(0, 8),
    name: 'Captain',
    side: 'spectator',
    room: null,
    ws,
    lastSeenAt: Date.now(),
    state: {},
    allowance: PACKETS_PER_SECOND,
    allowanceAt: Date.now(),
  };

  connections.add(client);
  ws.on('pong', () => { client.lastSeenAt = Date.now(); });   // the browser answers these by itself
  send(ws, { type: 'welcome', id: client.id, servers: allRooms() });

  ws.on('message', raw => {
    const now = Date.now();
    client.lastSeenAt = now;
    client.allowance = Math.min(PACKETS_PER_SECOND, client.allowance + (now - client.allowanceAt) / 1000 * PACKETS_PER_SECOND);
    client.allowanceAt = now;
    if (client.allowance < 1) return;      // dropped without an answer: answering would double the flood
    client.allowance -= 1;
    let msg;
    try { msg = JSON.parse(raw.toString()); }
    catch { return send(ws, { type: 'error', message: 'Bad JSON packet.' }); }
    if (!isMap(msg)) return send(ws, { type: 'error', message: 'Bad JSON packet.' });

    if (msg.type === 'listServers') return send(ws, { type: 'servers', servers: allRooms() });

    if (msg.type === 'join') {
      const side = ['blue', 'red', 'spectator'].includes(msg.side) ? msg.side : 'spectator';
      // Only a room that is already there: every player reads the list, so a stranger does not get to
      // write a line in it.
      const room = rooms.get(roomIdFrom(msg.server || msg.room || DEFAULT_ROOM_NAMES[0]));
      if (!room) return send(ws, { type: 'error', message: 'No such room.' });
      if (client.room !== room && room.clients.size >= MAX_PLAYERS_PER_ROOM) {
        return send(ws, { type: 'error', message: 'That server is full.' });
      }
      leaveRoom(client);
      client.name = cleanText(msg.name, 24) || `Captain ${client.id}`;
      client.side = side;
      client.room = room;
      room.clients.set(client.id, client);
      room.lastActiveAt = Date.now();
      send(ws, {
        type: 'joined',
        id: client.id,
        server: room.summary(),
        side,
        spawn: room.state.playerSpawns[side],
        roomState: room.state,
        peers: [...room.clients.values()].filter(c => c.id !== client.id).map(peerPublic),
      });
      broadcast(room, { type: 'playerJoined', player: peerPublic(client), server: room.summary() }, ws);
      return;
    }

    if (!client.room) return send(ws, { type: 'error', message: 'Join a server before sending game packets.' });

    const room = client.room;
    room.lastActiveAt = Date.now();

    if (msg.type === 'switchSide') {
      if (!['blue', 'red', 'spectator'].includes(msg.side)) return;
      client.side = msg.side;
      send(ws, { type: 'sideChanged', side: client.side, spawn: room.state.playerSpawns[client.side] });
      return broadcast(room, { type: 'playerSideChanged', id: client.id, side: client.side }, ws);
    }

    if (msg.type === 'spawnPlayer') {
      const side = ['blue', 'red', 'spectator'].includes(msg.side) ? msg.side : client.side;
      client.side = side;
      const ship = cleanText(msg.ship || 'destroyer', 24);
      return broadcast(room, {
        type: 'spawnPlayer',
        id: client.id,
        name: client.name,
        side,
        ship,
        spawn: room.state.playerSpawns[side],
      });
    }

    if (msg.type === 'state') {
      if (!isMap(msg.state)) return;
      client.state = shipState(msg.state);
      return broadcast(room, { type: 'state', state: client.state, from: client.id, side: client.side, t: Date.now() }, ws);
    }

    send(ws, { type: 'error', message: `Unknown packet type: ${cleanText(msg.type, 32)}` });
  });

  const gone = () => { connections.delete(client); leaveRoom(client); };
  ws.on('close', gone);
  ws.on('error', gone);
});

function peerPublic(client) {
  return {
    id: client.id,
    name: client.name,
    side: client.side,
    state: client.state,
  };
}

function leaveRoom(client) {
  const room = client.room;
  if (!room) return;
  room.clients.delete(client.id);
  client.room = null;
  room.lastActiveAt = Date.now();
  broadcast(room, { type: 'playerLeft', id: client.id, server: room.summary() });
}

setInterval(() => {
  const now = Date.now();
  for (const client of connections) {      // also the ones still choosing a room
    if (now - client.lastSeenAt > CLIENT_IDLE_MS) client.ws.terminate();
    else if (client.ws.readyState === client.ws.OPEN) client.ws.ping();
  }
  for (const room of rooms.values()) {
    if (room.clients.size === 0 && now - room.lastActiveAt > ROOM_IDLE_MS && !DEFAULT_ROOM_NAMES.includes(room.name)) {
      rooms.delete(room.id);
    }
  }
}, 10_000).unref();

seedDefaultRooms();
server.listen(PORT, HOST, () => {
  console.log(`Iron Tide relay listening on :${PORT}`);
  console.log(`HTTP health: http://localhost:${PORT}/health`);
  console.log(`WebSocket: ws://localhost:${PORT}/play`);
});
