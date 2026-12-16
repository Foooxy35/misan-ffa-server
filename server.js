// Misan Authoritative 20Hz WebSocket FFA Arena Server
// Features: Drop-in/Drop-out rooms, Spatial Interest Management (1400px), Live Top 10 Leaderboard, Attack/Skill/PvP Broadcast

const http = require("http");
const { WebSocketServer } = require("ws");

const PORT = Number(process.env.PORT || 8787);
const TICK_HZ = 20;
const INTEREST_RADIUS_SQ = 1450 * 1450;
const ARENA_HALF = 3200;

let nextId = 1;
const players = new Map(); // id -> { ws, id, name, cls, x, y, aim, hp, maxHp, lvl, score, kills, wings, tagCol }

// HTTP Health-Check Server (mandatory for Render.com / Fly.io Free Web Service!)
const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end(`MISAN 20Hz FFA ARENA SERVER ONLINE | Players: ${players.size}\n`);
});

const wss = new WebSocketServer({ server });

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function broadcastEvent(evt, originX, originY, global = false) {
  const payload = JSON.stringify(evt);
  for (const p of players.values()) {
    if (p.ws.readyState !== 1) continue;
    if (!global) {
      const dx = p.x - originX;
      const dy = p.y - originY;
      if (dx * dx + dy * dy > INTEREST_RADIUS_SQ) continue;
    }
    p.ws.send(payload);
  }
}

wss.on("connection", (ws) => {
  const id = String(nextId++);
  const angle = Math.random() * Math.PI * 2;
  const dist = 400 + Math.random() * 1400;
  const state = {
    ws,
    id,
    name: `HERO_${id}`,
    cls: "WARRIOR",
    x: Math.round(Math.cos(angle) * dist),
    y: Math.round(Math.sin(angle) * dist),
    aim: 0,
    hp: 165,
    maxHp: 165,
    lvl: 1,
    score: 0,
    kills: 0,
    dead: false,
    wings: "wings_none",
    tagCol: "ff9868",
    lastSeen: Date.now(),
  };
  players.set(id, state);
  ws.send(JSON.stringify({ t: "welcome", id, spawn: { x: state.x, y: state.y }, arenaHalf: ARENA_HALF }));
  console.log(`[MISAN] Player ${id} joined. Online: ${players.size}`);

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    state.lastSeen = Date.now();
    switch (msg.t) {
      case "hello":
        state.name = String(msg.name || state.name).slice(0, 24);
        state.cls = String(msg.cls || "WARRIOR");
        state.wings = String(msg.wings || "wings_none");
        state.dead = false;
        if (msg.tagCol) state.tagCol = String(msg.tagCol).slice(0, 8);
        break;
      case "dead":
        state.dead = true;
        state.hp = 0;
        break;
      case "state":
        if (state.dead) break;
        state.x = clamp(Number(msg.x) || 0, -ARENA_HALF, ARENA_HALF);
        state.y = clamp(Number(msg.y) || 0, -ARENA_HALF, ARENA_HALF);
        state.aim = Number(msg.aim) || 0;
        state.hp = Math.max(0, Number(msg.hp) || 0);
        if (state.hp <= 0) state.dead = true;
        state.maxHp = Math.max(1, Number(msg.maxHp) || 100);
        state.lvl = clamp(Number(msg.lvl) || 1, 1, 45);
        state.score = Math.max(0, Number(msg.score) || 0);
        if (msg.cls) state.cls = String(msg.cls);
        if (msg.wings) state.wings = String(msg.wings);
        if (msg.tagCol) state.tagCol = String(msg.tagCol).slice(0, 8);
        break;
      case "atk":
        broadcastEvent({ t: "atk", id, cls: state.cls, x: state.x, y: state.y, dx: Number(msg.dx) || 1, dy: Number(msg.dy) || 0 }, state.x, state.y);
        break;
      case "skill":
        broadcastEvent({ t: "skill", id, cls: state.cls, slot: Number(msg.slot) || 0, x: state.x, y: state.y, tx: Number(msg.tx) || state.x, ty: Number(msg.ty) || state.y }, state.x, state.y);
        break;
      case "pvp_hit": {
        const target = players.get(String(msg.targetId));
        if (target && target.ws.readyState === 1) {
          const dmg = clamp(Number(msg.dmg) || 0, 0, 250);
          target.ws.send(JSON.stringify({ t: "take_dmg", fromId: id, fromName: state.name, dmg, dx: Number(msg.dx) || 0, dy: Number(msg.dy) || 0 }));
        }
        break;
      }
      case "died_to": {
        const killer = players.get(String(msg.killerId || ""));
        if (killer && killer.id !== id) {
          const vScore = Math.max(state.score, Number(msg.victimScore) || 300);
          const bounty = Math.max(120, Math.min(4500, Math.round(vScore * 0.42)));
          killer.kills += 1;
          killer.score += bounty;
          if (killer.ws.readyState === 1) {
            killer.ws.send(JSON.stringify({ t: "bounty_award", victim: state.name, bounty }));
          }
          broadcastEvent({ t: "kill_feed", killer: killer.name, victim: state.name, bounty }, 0, 0, true);
        }
        break;
      }
      case "pvp_kill": {
        const victim = players.get(String(msg.victimId || ""));
        const victimScore = victim ? victim.score : 300;
        const bounty = Math.max(120, Math.min(4500, Math.round(victimScore * 0.42)));
        state.kills += 1;
        state.score += bounty;
        broadcastEvent({ t: "kill_feed", killer: state.name, victim: String(msg.victim || "HERO"), bounty }, 0, 0, true);
        break;
      }
    }
  });

  ws.on("close", () => {
    players.delete(id);
    console.log(`[MISAN] Player ${id} left. Online: ${players.size}`);
  });
});

// 20Hz Authoritative Snapshot Tick with Spatial Interest Management + Top 10 Leaderboard
let tickCount = 0;
setInterval(() => {
  tickCount++;
  const all = Array.from(players.values());
  if (all.length === 0) return;

  // Only include alive players in leaderboard & snapshots!
  const alive = all.filter((p) => !p.dead);
  let leaderboard = null;
  if (tickCount % 10 === 0) {
    leaderboard = alive
      .slice()
      .sort((a, b) => b.score - a.score)
      .slice(0, 10)
      .map((p) => ({ id: p.id, name: p.name, cls: p.cls, lvl: p.lvl, score: Math.round(p.score) }));
  }

  let leaderId = "";
  if (alive.length > 0) {
    let topP = alive[0];
    for (const p of alive) {
      if (p.score > topP.score) topP = p;
    }
    leaderId = topP.id;
  }

  for (const viewer of all) {
    if (viewer.ws.readyState !== 1) continue;
    const nearby = [];
    for (const other of alive) {
      if (other.id === viewer.id) continue;
      const dx = other.x - viewer.x;
      const dy = other.y - viewer.y;
      if (dx * dx + dy * dy <= INTEREST_RADIUS_SQ) {
        nearby.push({
          id: other.id,
          n: other.name,
          c: other.cls,
          x: Math.round(other.x),
          y: Math.round(other.y),
          a: Number(other.aim.toFixed(2)),
          hp: Math.round(other.hp),
          mhp: Math.round(other.maxHp),
          lv: other.lvl,
          sc: Math.round(other.score),
          w: other.wings,
          tc: other.tagCol,
          king: other.id === leaderId,
        });
      }
    }
    const packet = { t: "snap", online: all.length, peers: nearby };
    if (leaderboard) packet.lb = leaderboard;
    viewer.ws.send(JSON.stringify(packet));
  }
}, Math.round(1000 / TICK_HZ));

server.listen(PORT, "0.0.0.0", () => {
  console.log(`[MISAN] Authoritative 20Hz FFA Arena Server listening on http/ws://0.0.0.0:${PORT}`);
});
