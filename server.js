// Misan Authoritative 20Hz WebSocket FFA Arena Server
// Features: Drop-in/Drop-out rooms, Spatial Interest Management (1400px), Live Top 10 Leaderboard, Attack/Skill/PvP Broadcast

const http = require("http");
const { WebSocketServer } = require("ws");

const PORT = Number(process.env.PORT || 8787);
const TICK_HZ = 20;
const INTEREST_RADIUS_SQ = 1450 * 1450;
const ARENA_HALF = 3200;

let nextId = 1;
const players = new Map(); // id -> { ws, id, name, cls, x, y, aim, hp, maxHp, lvl, score, kills, dead, wings, tagCol }

// --- SERVER-SIDE AUTHORITATIVE GLOBAL WORLD BOSS ---
const BOSS_TITLES = [
  "CEHENNEM LORDI MALAKOR",
  "KADIM ZINDAN HUKUMDARI",
  "KIZIL ABIS TITAN",
  "GOLGE IMPARATORU VEX",
];
let worldBoss = null; // { id, tier, title, x, y, hp, maxHp, speed, dmgByPlayer, atkCd }
let nextBossAt = Date.now() + 35000; // First Global Boss 35s after server start/join!
let bossTier = 0;

// --- SERVER-SIDE AUTHORITATIVE CRYSTALS (80 GLOBAL CRYSTALS) ---
const MAX_OUTER_CRYSTALS = 58;
const MAX_CORE_CRYSTALS = 22;
const CORE_RADIUS = 760;
const worldCrystals = new Map(); // cid -> { id, x, y, tier, hp, mhp, xp, inCore }
let nextCrystalId = 1;

function spawnServerCrystal(inCore) {
  const id = String(nextCrystalId++);
  const ang = Math.random() * Math.PI * 2;
  const dist = inCore ? (90 + Math.random() * (CORE_RADIUS - 90)) : (CORE_RADIUS + 140 + Math.random() * (ARENA_HALF - CORE_RADIUS - 340));
  let tier = 0, mhp = 48, xp = 25;
  if (inCore) {
    tier = 2; mhp = 230; xp = 140;
  } else if (Math.random() < 0.38) {
    tier = 1; mhp = 105; xp = 60;
  }
  worldCrystals.set(id, {
    id,
    x: Math.round(Math.cos(ang) * dist),
    y: Math.round(Math.sin(ang) * dist),
    tier,
    hp: mhp,
    mhp,
    xp,
    inCore,
  });
}

for (let i = 0; i < MAX_OUTER_CRYSTALS; i++) spawnServerCrystal(false);
for (let j = 0; j < MAX_CORE_CRYSTALS; j++) spawnServerCrystal(true);

// --- SERVER-SIDE AUTHORITATIVE GLOBAL GOLDEN RELIC CHEST ---
let worldChest = null; // { id, x, y, hp, mhp }
let nextChestAt = Date.now() + 25000;
let chestCounter = 0;

function spawnServerChest() {
  chestCounter += 1;
  const ang = Math.random() * Math.PI * 2;
  const dist = 350 + Math.random() * 1400;
  worldChest = {
    id: `chest_${chestCounter}`,
    x: Math.round(Math.cos(ang) * dist),
    y: Math.round(Math.sin(ang) * dist),
    hp: 360,
    mhp: 360,
  };
  broadcastEvent({ t: "chest_spawn", x: worldChest.x, y: worldChest.y }, 0, 0, true);
}

function spawnGlobalBoss(aliveCount) {
  bossTier += 1;
  const ang = Math.random() * Math.PI * 2;
  const dist = 120 + Math.random() * 320;
  const maxHp = 3200 + bossTier * 1400 + Math.max(1, aliveCount) * 750;
  const title = BOSS_TITLES[(bossTier - 1) % BOSS_TITLES.length] + ` (T${bossTier})`;
  worldBoss = {
    id: `boss_${bossTier}`,
    tier: bossTier,
    title,
    x: Math.round(Math.cos(ang) * dist),
    y: Math.round(Math.sin(ang) * dist),
    hp: maxHp,
    maxHp,
    speed: 132 + Math.min(bossTier * 8, 40),
    dmgByPlayer: new Map(),
    atkCd: 0,
  };
  broadcastEvent({ t: "boss_spawn", title, x: worldBoss.x, y: worldBoss.y, hp: maxHp, mhp: maxHp }, 0, 0, true);
  console.log(`[MISAN] Global Boss Spawned: ${title} (${maxHp} HP)`);
}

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
      case "c_hit": {
        if (state.dead) break;
        const cid = String(msg.cid || "");
        const c = worldCrystals.get(cid);
        if (!c || c.hp <= 0) break;
        const dmg = clamp(Number(msg.dmg) || 0, 0, 450);
        c.hp = Math.max(0, c.hp - dmg);
        if (c.hp <= 0) {
          const inCore = c.inCore;
          const xp = c.xp;
          const cx = c.x, cy = c.y, tier = c.tier;
          worldCrystals.delete(cid);
          state.score += xp;
          if (state.ws.readyState === 1) {
            state.ws.send(JSON.stringify({ t: "c_xp", xp }));
          }
          broadcastEvent({ t: "c_break", x: cx, y: cy, tier }, cx, cy);
          setTimeout(() => spawnServerCrystal(inCore), 4000);
        }
        break;
      }
      case "chest_hit": {
        if (state.dead || !worldChest || worldChest.hp <= 0) break;
        const dmg = clamp(Number(msg.dmg) || 0, 0, 450);
        worldChest.hp = Math.max(0, worldChest.hp - dmg);
        if (worldChest.hp <= 0) {
          const cx = worldChest.x, cy = worldChest.y;
          worldChest = null;
          nextChestAt = Date.now() + 75000;
          if (state.ws.readyState === 1) {
            state.ws.send(JSON.stringify({ t: "chest_won" }));
          }
          broadcastEvent({ t: "chest_broken", killer: state.name, x: cx, y: cy }, 0, 0, true);
        }
        break;
      }
      case "boss_hit": {
        if (!worldBoss || worldBoss.hp <= 0 || state.dead) break;
        const dmg = clamp(Number(msg.dmg) || 0, 0, 450);
        if (dmg <= 0) break;
        worldBoss.hp = Math.max(0, worldBoss.hp - dmg);
        worldBoss.dmgByPlayer.set(id, (worldBoss.dmgByPlayer.get(id) || 0) + dmg);
        if (worldBoss.hp <= 0) {
          const killerBounty = 1200 + worldBoss.tier * 350;
          state.score += killerBounty;
          state.kills += 1;
          const bTitle = worldBoss.title;
          const bx = worldBoss.x;
          const by = worldBoss.y;
          // Reward killer + assist players who dealt >= 10% damage!
          if (state.ws.readyState === 1) {
            state.ws.send(JSON.stringify({ t: "bounty_award", victim: bTitle, bounty: killerBounty }));
          }
          for (const [pid, dealt] of worldBoss.dmgByPlayer.entries()) {
            if (pid === id) continue;
            if (dealt >= worldBoss.maxHp * 0.10) {
              const helper = players.get(pid);
              if (helper && helper.ws.readyState === 1 && !helper.dead) {
                const assistXp = Math.round(killerBounty * 0.35);
                helper.score += assistXp;
                helper.ws.send(JSON.stringify({ t: "bounty_award", victim: `${bTitle} (ASIST)`, bounty: assistXp }));
              }
            }
          }
          broadcastEvent({ t: "boss_killed", killer: state.name, title: bTitle, x: bx, y: by }, 0, 0, true);
          broadcastEvent({ t: "kill_feed", killer: state.name, victim: `[BOSS] ${bTitle}`, bounty: killerBounty }, 0, 0, true);
          console.log(`[MISAN] Global Boss Defeated by ${state.name}!`);
          worldBoss = null;
          nextBossAt = Date.now() + 90000; // Next Global Boss in 90s!
        }
        break;
      }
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

  // --- GLOBAL BOSS & RELIC CHEST SERVER AI & SPAWN TICK (20 Hz) ---
  const now = Date.now();
  if (!worldChest && alive.length > 0 && now >= nextChestAt) {
    spawnServerChest();
  }
  if (!worldBoss && alive.length > 0 && now >= nextBossAt) {
    spawnGlobalBoss(alive.length);
  }
  if (worldBoss && worldBoss.hp > 0 && alive.length > 0) {
    // Chase nearest alive player within arena
    let nearest = null;
    let bestD2 = Infinity;
    for (const p of alive) {
      const dx = p.x - worldBoss.x;
      const dy = p.y - worldBoss.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        nearest = p;
      }
    }
    if (nearest) {
      const dist = Math.sqrt(bestD2);
      if (dist > 65) {
        const step = worldBoss.speed / TICK_HZ;
        worldBoss.x = clamp(worldBoss.x + ((nearest.x - worldBoss.x) / dist) * step, -ARENA_HALF + 160, ARENA_HALF - 160);
        worldBoss.y = clamp(worldBoss.y + ((nearest.y - worldBoss.y) / dist) * step, -ARENA_HALF + 160, ARENA_HALF - 160);
      }
      // Boss Heavy Cleave AoE every 1.15s to nearby players!
      worldBoss.atkCd -= 1 / TICK_HZ;
      if (dist <= 135 && worldBoss.atkCd <= 0) {
        worldBoss.atkCd = 1.15;
        const bossDmg = 28 + worldBoss.tier * 6;
        for (const p of alive) {
          const pdx = p.x - worldBoss.x;
          const pdy = p.y - worldBoss.y;
          const pd = Math.sqrt(pdx * pdx + pdy * pdy);
          if (pd <= 145 && p.ws.readyState === 1) {
            p.ws.send(JSON.stringify({
              t: "take_dmg",
              fromId: "",
              fromName: worldBoss.title,
              dmg: bossDmg,
              dx: pd > 1 ? pdx / pd : 1,
              dy: pd > 1 ? pdy / pd : 0,
            }));
          }
        }
      }
    }
  }

  const bossSnap = worldBoss && worldBoss.hp > 0
    ? { id: worldBoss.id, tier: worldBoss.tier, title: worldBoss.title, x: Math.round(worldBoss.x), y: Math.round(worldBoss.y), hp: Math.round(worldBoss.hp), mhp: Math.round(worldBoss.maxHp) }
    : null;

  const chestSnap = worldChest && worldChest.hp > 0
    ? { id: worldChest.id, x: worldChest.x, y: worldChest.y, hp: Math.round(worldChest.hp), mhp: worldChest.mhp }
    : null;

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
    const nearCrystals = [];
    for (const c of worldCrystals.values()) {
      const dx = c.x - viewer.x;
      const dy = c.y - viewer.y;
      if (dx * dx + dy * dy <= INTEREST_RADIUS_SQ) {
        nearCrystals.push({ id: c.id, x: c.x, y: c.y, tr: c.tier, hp: Math.round(c.hp), mhp: c.mhp });
      }
    }
    const packet = { t: "snap", online: alive.length, peers: nearby, crystals: nearCrystals, boss: bossSnap, chest: chestSnap };
    if (leaderboard) packet.lb = leaderboard;
    viewer.ws.send(JSON.stringify(packet));
  }
}, Math.round(1000 / TICK_HZ));

server.listen(PORT, "0.0.0.0", () => {
  console.log(`[MISAN] Authoritative 20Hz FFA Arena Server listening on http/ws://0.0.0.0:${PORT}`);
});
