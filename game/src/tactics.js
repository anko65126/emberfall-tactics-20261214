"use strict";
/* Emberfall Tactics — The Ashen Ford.
   A complete turn-based tactics battle on one river crossing:
   four heroes, five foes, terrain that matters, and an enemy
   phase that hunts the weakest hero it can reach. */

const COLS = 10;
const ROWS = 8;
const TILE = 76;

/* Terrain codes: . plain  F forest  H hill  ~ river  = bridge  + fort */
const MAP = [
  "..F....F..",
  ".F..HH..F.",
  "....HH....",
  "~~~~==~~~~",
  "....++....",
  ".F..++..F.",
  "..F....F..",
  "....HH....",
];
const TERRAIN = {
  ".": { name: "Plain", cost: 1, cover: 0, def: 0 },
  F: { name: "Forest", cost: 2, cover: 30, def: 1 },
  H: { name: "Hill", cost: 2, cover: 10, def: 1 },
  "~": { name: "River", cost: 99, cover: 0, def: 0 },
  "=": { name: "Bridge", cost: 1, cover: 0, def: 0 },
  "+": { name: "Fort", cost: 1, cover: 20, def: 2 },
};

function makeUnit(id, side, kind, name, title, x, y, hp, atk, def, move, minR, maxR, glyph, hue) {
  return {
    id, side, kind, name, title, x, y,
    hp, maxHp: hp, atk, def, move, minR, maxR, glyph, hue,
    acted: false, alive: true,
  };
}

function freshUnits() {
  return [
    makeUnit("knight", "player", "Knight", "Ser Branna", "Knight of the Ford", 4, 6, 27, 9, 3, 4, 1, 1, "♞", "#4fb3a9"),
    makeUnit("archer", "player", "Archer", "Wren", "Ashwood Archer", 2, 7, 18, 7, 1, 4, 2, 3, "➹", "#7fc24f"),
    makeUnit("mage", "player", "Mage", "Odile", "Ember Mage", 7, 7, 16, 10, 0, 3, 1, 2, "✦", "#b48ce8"),
    makeUnit("cleric", "player", "Cleric", "Father Anselm", "Lantern Cleric", 5, 7, 19, 4, 1, 4, 1, 2, "✚", "#e8d44b"),
    makeUnit("brute1", "enemy", "Brute", "Ghor", "Ashen Brute", 3, 1, 24, 8, 2, 4, 1, 1, "♟", "#e0653a"),
    makeUnit("brute2", "enemy", "Brute", "Makka", "Ashen Brute", 6, 1, 24, 8, 2, 4, 1, 1, "♟", "#e0653a"),
    makeUnit("raider", "enemy", "Raider", "Siv", "Ford Raider", 8, 2, 17, 7, 1, 5, 1, 1, "♜", "#d94f6a"),
    makeUnit("shaman", "enemy", "Shaman", "Old Vess", "Cinder Shaman", 1, 0, 15, 9, 0, 3, 1, 2, "☾", "#c2452e"),
    makeUnit("warlord", "enemy", "Warlord", "Kaizar the Ashen", "Warlord of the Ford", 4, 0, 34, 11, 3, 4, 1, 1, "♛", "#8f2d1e"),
  ];
}

const state = {
  units: freshUnits(),
  round: 1,
  phase: "player", // player | enemy | won | lost
  selected: null,
  cursor: { x: 4, y: 6 },
  reach: new Map(), // "x,y" -> movement cost left
  targets: [],
  hover: null,
  log: [],
  floaters: [],
  busy: false,
  seed: 7,
};

const canvas = document.getElementById("board");
const ctx = canvas.getContext("2d");
const els = {
  phase: document.getElementById("phase"),
  round: document.getElementById("round"),
  card: document.getElementById("unitCard"),
  order: document.getElementById("order"),
  log: document.getElementById("log"),
  wait: document.getElementById("waitBtn"),
  end: document.getElementById("endBtn"),
  restart: document.getElementById("restartBtn"),
};

/* Deterministic dice so a screenshot seed always tells the same story. */
function roll() {
  state.seed = (state.seed * 1103515245 + 12345) % 2147483648;
  return state.seed / 2147483648;
}

function tileAt(x, y) {
  if (x < 0 || y < 0 || x >= COLS || y >= ROWS) return null;
  return MAP[y][x];
}
function unitAt(x, y) {
  return state.units.find((u) => u.alive && u.x === x && u.y === y) || null;
}
function dist(a, b) {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}
function key(x, y) {
  return x + "," + y;
}
function say(text) {
  state.log.unshift(text);
  state.log = state.log.slice(0, 7);
}

/* Breadth-first movement range honouring terrain cost and bodies. */
function movementRange(unit) {
  const best = new Map();
  const queue = [{ x: unit.x, y: unit.y, left: unit.move }];
  best.set(key(unit.x, unit.y), unit.move);
  while (queue.length) {
    const cur = queue.shift();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cur.x + dx;
      const ny = cur.y + dy;
      const t = tileAt(nx, ny);
      if (!t) continue;
      const cost = TERRAIN[t].cost;
      if (cost > cur.left) continue;
      const occupant = unitAt(nx, ny);
      if (occupant && occupant.side !== unit.side) continue;
      const left = cur.left - cost;
      if ((best.get(key(nx, ny)) ?? -1) >= left) continue;
      best.set(key(nx, ny), left);
      queue.push({ x: nx, y: ny, left });
    }
  }
  /* Allies may be passed through, never stood upon. */
  for (const u of state.units) {
    if (u.alive && u !== unit) best.delete(key(u.x, u.y));
  }
  return best;
}

function rangeBonus(unit) {
  return tileAt(unit.x, unit.y) === "H" && unit.maxR > 1 ? 1 : 0;
}
function canHit(attacker, defender) {
  const d = dist(attacker, defender);
  return d >= attacker.minR && d <= attacker.maxR + rangeBonus(attacker);
}
function targetsFrom(unit) {
  if (unit.kind === "Cleric") {
    return state.units.filter(
      (u) => u.alive && u.side === "player" && u !== unit && u.hp < u.maxHp && canHit(unit, u),
    );
  }
  return state.units.filter((u) => u.alive && u.side !== unit.side && canHit(unit, u));
}

function forecast(attacker, defender) {
  const ground = TERRAIN[tileAt(defender.x, defender.y)];
  const dmg = Math.max(1, attacker.atk - defender.def - ground.def);
  const hit = Math.max(35, Math.min(100, 92 - ground.cover));
  return { dmg, hit, crit: 10 };
}

function addFloater(x, y, text, color) {
  state.floaters.push({ x, y, text, color, born: performance.now() });
}

function strike(attacker, defender) {
  const f = forecast(attacker, defender);
  if (roll() * 100 >= f.hit) {
    say(`${attacker.name} swings at ${defender.name} — and misses.`);
    addFloater(defender.x, defender.y, "MISS", "#e8e0cc");
    return;
  }
  const crit = roll() * 100 < f.crit;
  const dmg = crit ? Math.round(f.dmg * 1.6) : f.dmg;
  defender.hp = Math.max(0, defender.hp - dmg);
  addFloater(defender.x, defender.y, (crit ? "CRIT " : "") + "-" + dmg, crit ? "#ffd94b" : "#ff9d7a");
  say(`${attacker.name} hits ${defender.name} for ${dmg}${crit ? " — a telling blow" : ""}.`);
  if (defender.hp === 0) {
    defender.alive = false;
    say(`${defender.name} falls at the ford.`);
    addFloater(defender.x, defender.y, "FALLEN", "#ff6a4b");
  }
}

function healUnit(cleric, ally) {
  const amount = Math.min(9, ally.maxHp - ally.hp);
  ally.hp += amount;
  addFloater(ally.x, ally.y, "+" + amount, "#9fe870");
  say(`${cleric.name} mends ${ally.name} for ${amount} HP.`);
}

function checkEnd() {
  const foes = state.units.filter((u) => u.side === "enemy" && u.alive).length;
  const heroes = state.units.filter((u) => u.side === "player" && u.alive).length;
  if (foes === 0) {
    state.phase = "won";
    say("The ford is yours. The lanterns stay lit tonight.");
  } else if (heroes === 0) {
    state.phase = "lost";
    say("The last lantern goes out at the Ashen Ford.");
  }
  return state.phase === "won" || state.phase === "lost";
}

function finishUnit(unit) {
  unit.acted = true;
  state.selected = null;
  state.reach = new Map();
  state.targets = [];
  if (checkEnd()) return;
  const ready = state.units.filter((u) => u.side === "player" && u.alive && !u.acted);
  if (ready.length === 0 && state.phase === "player") enemyPhase();
}

function select(unit) {
  state.selected = unit;
  state.cursor = { x: unit.x, y: unit.y };
  state.reach = movementRange(unit);
  state.targets = targetsFrom(unit);
  draw();
}

function deselect() {
  state.selected = null;
  state.reach = new Map();
  state.targets = [];
  draw();
}

/* One click: pick a hero, move her, or strike the foe in reach. */
function pressTile(x, y) {
  if (state.busy || state.phase !== "player") return;
  state.cursor = { x, y };
  const clicked = unitAt(x, y);
  const sel = state.selected;
  if (sel && state.targets.includes(clicked)) {
    if (sel.kind === "Cleric") healUnit(sel, clicked);
    else {
      strike(sel, clicked);
      if (clicked.alive && canHit(clicked, sel)) strike(clicked, sel);
    }
    finishUnit(sel);
    draw();
    return;
  }
  if (clicked && clicked.side === "player" && !clicked.acted) {
    select(clicked);
    return;
  }
  if (sel && state.reach.has(key(x, y)) && !(x === sel.x && y === sel.y)) {
    sel.x = x;
    sel.y = y;
    say(`${sel.name} takes position on the ${TERRAIN[tileAt(x, y)].name.toLowerCase()}.`);
    state.reach = new Map([[key(x, y), 0]]);
    state.targets = targetsFrom(sel);
    if (state.targets.length === 0) finishUnit(sel);
    draw();
    return;
  }
  if (clicked) {
    state.hover = clicked;
    draw();
  }
}

/* Enemy brain: advance on the weakest hero in reach, prefer kills. */
function enemyPlan(unit) {
  const heroes = state.units.filter((u) => u.side === "player" && u.alive);
  const reach = movementRange(unit);
  let best = null;
  for (const [k] of reach) {
    const [x, y] = k.split(",").map(Number);
    const ghost = { ...unit, x, y };
    for (const hero of heroes) {
      if (!canHit(ghost, hero)) continue;
      const f = forecast(ghost, hero);
      const score = f.dmg * 2 + (f.dmg >= hero.hp ? 60 : 0) + (20 - hero.hp) - dist(ghost, hero);
      if (!best || score > best.score) best = { x, y, hero, score };
    }
  }
  if (best) return best;
  let nearest = null;
  for (const [k] of reach) {
    const [x, y] = k.split(",").map(Number);
    const d = Math.min(...heroes.map((h) => Math.abs(h.x - x) + Math.abs(h.y - y)));
    const ground = TERRAIN[tileAt(x, y)].def;
    const score = -d * 3 + ground * 2;
    if (!nearest || score > nearest.score) nearest = { x, y, hero: null, score };
  }
  return nearest;
}

function enemyPhase() {
  state.phase = "enemy";
  state.busy = true;
  deselect();
  say("The Ashen Warband moves.");
  const foes = state.units.filter((u) => u.side === "enemy" && u.alive);
  let i = 0;
  const step = () => {
    if (i >= foes.length || checkEnd()) {
      state.busy = false;
      if (state.phase === "enemy") {
        state.phase = "player";
        state.round += 1;
        for (const u of state.units) {
          u.acted = false;
          if (u.alive && tileAt(u.x, u.y) === "+") {
            const mended = Math.min(4, u.maxHp - u.hp);
            if (mended > 0) {
              u.hp += mended;
              addFloater(u.x, u.y, "+" + mended, "#9fe870");
            }
          }
        }
        say(`Round ${state.round}. Your move, commander.`);
      }
      draw();
      return;
    }
    const foe = foes[i++];
    if (!foe.alive) return step();
    const plan = enemyPlan(foe);
    if (plan) {
      foe.x = plan.x;
      foe.y = plan.y;
      state.cursor = { x: foe.x, y: foe.y };
      if (plan.hero && plan.hero.alive) {
        strike(foe, plan.hero);
        if (plan.hero.alive && canHit(plan.hero, foe)) strike(plan.hero, foe);
      }
    }
    foe.acted = true;
    draw();
    setTimeout(step, 620);
  };
  draw();
  setTimeout(step, 520);
}

function restart() {
  state.units = freshUnits();
  state.round = 1;
  state.phase = "player";
  state.selected = null;
  state.reach = new Map();
  state.targets = [];
  state.hover = null;
  state.busy = false;
  state.log = [];
  state.floaters = [];
  say("Dawn at the Ashen Ford. Kaizar holds the far bank.");
  say("Click a hero to see where she can go.");
  draw();
}

/* ---------- drawing ---------- */

const TILE_ART = {
  ".": ["#7a8a4a", "#6d7d42"],
  F: ["#4d6b38", "#425e30"],
  H: ["#9a8a5e", "#8a7a52"],
  "~": ["#2e6b8a", "#275e7a"],
  "=": ["#a07a4e", "#8f6c44"],
  "+": ["#8d8578", "#7c7568"],
};

function seededDots(x, y, n) {
  let s = (x * 31 + y * 57 + 11) % 997;
  const dots = [];
  for (let i = 0; i < n; i++) {
    s = (s * 73 + 41) % 997;
    dots.push([(s % 60) + 8, ((s >> 3) % 60) + 8]);
  }
  return dots;
}

function drawTile(x, y) {
  const t = MAP[y][x];
  const px = x * TILE;
  const py = y * TILE;
  const [base, alt] = TILE_ART[t];
  ctx.fillStyle = (x + y) % 2 ? base : alt;
  ctx.fillRect(px, py, TILE, TILE);
  ctx.strokeStyle = "rgba(30,22,14,.35)";
  ctx.strokeRect(px + .5, py + .5, TILE - 1, TILE - 1);
  ctx.fillStyle = "rgba(255,246,220,.16)";
  for (const [dx, dy] of seededDots(x, y, 5)) ctx.fillRect(px + dx, py + dy, 3, 2);
  if (t === "F") {
    for (const [dx, dy, s] of [[18, 44, 17], [40, 30, 21], [56, 48, 15]]) {
      ctx.fillStyle = "#2e4a22";
      ctx.beginPath();
      ctx.moveTo(px + dx, py + dy - s);
      ctx.lineTo(px + dx - s * .62, py + dy);
      ctx.lineTo(px + dx + s * .62, py + dy);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#5a3d22";
      ctx.fillRect(px + dx - 2, py + dy, 4, 7);
    }
  } else if (t === "H") {
    ctx.fillStyle = "rgba(70,58,38,.55)";
    ctx.beginPath();
    ctx.moveTo(px + 10, py + 58);
    ctx.lineTo(px + 38, py + 22);
    ctx.lineTo(px + 66, py + 58);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "rgba(255,250,235,.8)";
    ctx.beginPath();
    ctx.moveTo(px + 31, py + 31);
    ctx.lineTo(px + 38, py + 22);
    ctx.lineTo(px + 45, py + 31);
    ctx.lineTo(px + 38, py + 36);
    ctx.closePath();
    ctx.fill();
  } else if (t === "~") {
    ctx.strokeStyle = "rgba(190,230,245,.65)";
    ctx.lineWidth = 2;
    for (const dy of [20, 38, 56]) {
      ctx.beginPath();
      for (let i = 0; i <= 4; i++) {
        const wx = px + 6 + i * 16;
        const wy = py + dy + Math.sin(i * 1.7 + x) * 3;
        if (i === 0) ctx.moveTo(wx, wy); else ctx.lineTo(wx, wy);
      }
      ctx.stroke();
    }
    ctx.lineWidth = 1;
  } else if (t === "=") {
    ctx.fillStyle = "#6e5233";
    for (let i = 0; i < 4; i++) ctx.fillRect(px + 4, py + 8 + i * 17, TILE - 8, 11);
    ctx.fillStyle = "rgba(255,230,190,.35)";
    for (let i = 0; i < 4; i++) ctx.fillRect(px + 4, py + 8 + i * 17, TILE - 8, 2);
  } else if (t === "+") {
    ctx.strokeStyle = "rgba(50,44,36,.7)";
    ctx.lineWidth = 3;
    ctx.strokeRect(px + 9, py + 9, TILE - 18, TILE - 18);
    ctx.fillStyle = "#e8b34b";
    ctx.font = "bold 20px Georgia";
    ctx.textAlign = "center";
    ctx.fillText("✚", px + TILE / 2, py + 26);
    ctx.lineWidth = 1;
  }
}

function drawUnit(u) {
  const cx = u.x * TILE + TILE / 2;
  const cy = u.y * TILE + TILE / 2;
  ctx.fillStyle = "rgba(0,0,0,.35)";
  ctx.beginPath();
  ctx.ellipse(cx, cy + 24, 22, 7, 0, 0, Math.PI * 2);
  ctx.fill();
  const grad = ctx.createRadialGradient(cx - 8, cy - 14, 6, cx, cy, 30);
  grad.addColorStop(0, "#fff4dc");
  grad.addColorStop(.35, u.hue);
  grad.addColorStop(1, u.side === "player" ? "#173b3a" : "#4a170d");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, 26, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = u === state.selected ? 4 : 2.5;
  ctx.strokeStyle = u === state.selected ? "#ffd94b" : u.side === "player" ? "#bfe3de" : "#ffb59d";
  ctx.stroke();
  ctx.lineWidth = 1;
  ctx.fillStyle = "#fff8e8";
  ctx.font = "30px Georgia";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(u.glyph, cx, cy + 1);
  ctx.textBaseline = "alphabetic";
  if (u.acted && state.phase === "player" && u.side === "player") {
    ctx.fillStyle = "rgba(20,14,10,.45)";
    ctx.beginPath();
    ctx.arc(cx, cy, 26, 0, Math.PI * 2);
    ctx.fill();
  }
  /* HP bar */
  const w = 52;
  ctx.fillStyle = "rgba(10,8,6,.75)";
  ctx.fillRect(cx - w / 2, cy + 29, w, 7);
  ctx.fillStyle = u.hp / u.maxHp > .35 ? "#8fd14f" : "#e0653a";
  ctx.fillRect(cx - w / 2 + 1, cy + 30, (w - 2) * (u.hp / u.maxHp), 5);
  ctx.fillStyle = "#fff8e8";
  ctx.font = "bold 11px Georgia";
  ctx.fillText(u.hp + "", cx, cy + 35.5);
}

function draw() {
  for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) drawTile(x, y);
  /* movement + target highlights */
  for (const [k] of state.reach) {
    const [x, y] = k.split(",").map(Number);
    ctx.fillStyle = "rgba(79,179,169,.42)";
    ctx.fillRect(x * TILE + 3, y * TILE + 3, TILE - 6, TILE - 6);
    ctx.strokeStyle = "rgba(191,227,222,.9)";
    ctx.strokeRect(x * TILE + 3.5, y * TILE + 3.5, TILE - 7, TILE - 7);
  }
  for (const t of state.targets) {
    ctx.fillStyle = t.side === "enemy" ? "rgba(224,60,40,.4)" : "rgba(120,220,110,.4)";
    ctx.fillRect(t.x * TILE + 3, t.y * TILE + 3, TILE - 6, TILE - 6);
    ctx.strokeStyle = t.side === "enemy" ? "#ff7a5c" : "#9fe870";
    ctx.lineWidth = 3;
    ctx.strokeRect(t.x * TILE + 4, t.y * TILE + 4, TILE - 8, TILE - 8);
    ctx.lineWidth = 1;
  }
  for (const u of state.units) if (u.alive) drawUnit(u);
  /* keyboard cursor */
  ctx.strokeStyle = "#ffd94b";
  ctx.lineWidth = 3;
  const cx = state.cursor.x * TILE;
  const cy = state.cursor.y * TILE;
  for (const [ox, oy, dx, dy] of [[2, 2, 1, 1], [TILE - 2, 2, -1, 1], [2, TILE - 2, 1, -1], [TILE - 2, TILE - 2, -1, -1]]) {
    ctx.beginPath();
    ctx.moveTo(cx + ox + dx * 14, cy + oy);
    ctx.lineTo(cx + ox, cy + oy);
    ctx.lineTo(cx + ox, cy + oy + dy * 14);
    ctx.stroke();
  }
  ctx.lineWidth = 1;
  /* floating combat text */
  const now = performance.now();
  state.floaters = state.floaters.filter((f) => now - f.born < 1500);
  for (const f of state.floaters) {
    const age = (now - f.born) / 1500;
    ctx.globalAlpha = 1 - age;
    ctx.fillStyle = f.color;
    ctx.font = "bold 21px Georgia";
    ctx.textAlign = "center";
    ctx.fillText(f.text, f.x * TILE + TILE / 2, f.y * TILE + 16 - age * 26);
    ctx.globalAlpha = 1;
  }
  if (state.phase === "won" || state.phase === "lost") {
    ctx.fillStyle = "rgba(14,10,8,.62)";
    ctx.fillRect(0, 0, COLS * TILE, ROWS * TILE);
    ctx.fillStyle = state.phase === "won" ? "#ffd94b" : "#ff8a6a";
    ctx.font = "small-caps bold 64px Georgia";
    ctx.textAlign = "center";
    ctx.fillText(state.phase === "won" ? "Victory" : "Defeat", COLS * TILE / 2, ROWS * TILE / 2 - 8);
    ctx.fillStyle = "#f3e9d2";
    ctx.font = "22px Georgia";
    ctx.fillText(
      state.phase === "won" ? "The Ashen Ford is free again." : "The warband keeps the crossing.",
      COLS * TILE / 2, ROWS * TILE / 2 + 34,
    );
  }
  renderPanel();
}

function unitCardHtml(u) {
  if (!u) return "No unit selected.<br>Click a hero — or a foe, to size them up.";
  const ground = TERRAIN[tileAt(u.x, u.y)];
  const range = u.minR === u.maxR ? u.minR : u.minR + "–" + (u.maxR + rangeBonus(u));
  let html = `<div class="name">${u.glyph} ${u.name}</div>`;
  html += `<div>${u.title} · on ${ground.name}</div>`;
  html += `<div class="hpbar ${u.side}"><div style="width:${(u.hp / u.maxHp) * 100}%"></div></div>`;
  html += `<div>HP ${u.hp}/${u.maxHp} · ATK ${u.atk} · DEF ${u.def} · MOVE ${u.move} · RNG ${range}</div>`;
  if (ground.cover) html += `<div>Cover here: ${ground.cover}% harder to hit, +${ground.def} DEF.</div>`;
  if (tileAt(u.x, u.y) === "+") html += `<div>The fort mends 4 HP at each round's start.</div>`;
  const sel = state.selected;
  if (sel && sel !== u && state.targets.includes(u)) {
    if (sel.kind === "Cleric") html += `<div class="forecast">Heal ${Math.min(9, u.maxHp - u.hp)} HP — click to mend.</div>`;
    else {
      const f = forecast(sel, u);
      html += `<div class="forecast">Forecast: ${f.dmg} dmg · ${f.hit}% hit · ${f.crit}% crit</div>`;
    }
  } else if (sel === u && state.targets.length) {
    html += `<div class="forecast">${state.targets.length} target${state.targets.length > 1 ? "s" : ""} in reach — click one.</div>`;
  }
  return html;
}

function renderPanel() {
  els.phase.textContent =
    state.phase === "player" ? "Your move"
    : state.phase === "enemy" ? "Enemy phase"
    : state.phase === "won" ? "Victory" : "Defeat";
  els.round.textContent = "Round " + state.round;
  const shown = state.selected || state.hover || unitAt(state.cursor.x, state.cursor.y);
  els.card.innerHTML = unitCardHtml(shown);
  const ordered = [...state.units].sort((a, b) =>
    (a.side === b.side ? 0 : a.side === "player" ? -1 : 1) || b.move - a.move);
  els.order.innerHTML = ordered.map((u) => {
    const cls = ["orderRow", u.side,
      u === state.selected ? "active" : "",
      !u.alive ? "dead" : u.acted ? "done" : ""].join(" ");
    return `<div class="${cls}"><span>${u.glyph} ${u.name}</span><span>${u.alive ? u.hp + "/" + u.maxHp : "fallen"}</span></div>`;
  }).join("");
  els.log.innerHTML = state.log.map((l) => `<div>${l}</div>`).join("");
  els.wait.disabled = !state.selected || state.busy;
  els.end.disabled = state.phase !== "player" || state.busy;
}

/* ---------- input ---------- */

canvas.addEventListener("click", (ev) => {
  const rect = canvas.getBoundingClientRect();
  const x = Math.floor((ev.clientX - rect.left) / TILE);
  const y = Math.floor((ev.clientY - rect.top) / TILE);
  pressTile(x, y);
});
canvas.addEventListener("mousemove", (ev) => {
  const rect = canvas.getBoundingClientRect();
  const x = Math.floor((ev.clientX - rect.left) / TILE);
  const y = Math.floor((ev.clientY - rect.top) / TILE);
  const u = unitAt(x, y);
  if (u !== state.hover) {
    state.hover = u;
    draw();
  }
});
document.addEventListener("keydown", (ev) => {
  const c = state.cursor;
  if (ev.key === "ArrowLeft") c.x = Math.max(0, c.x - 1);
  else if (ev.key === "ArrowRight") c.x = Math.min(COLS - 1, c.x + 1);
  else if (ev.key === "ArrowUp") c.y = Math.max(0, c.y - 1);
  else if (ev.key === "ArrowDown") c.y = Math.min(ROWS - 1, c.y + 1);
  else if (ev.key === "Enter" || ev.key === " ") pressTile(c.x, c.y);
  else if (ev.key === "Escape") deselect();
  else if (ev.key === "e" || ev.key === "E") endTurn();
  else if (ev.key === "r" || ev.key === "R") restart();
  else return;
  ev.preventDefault();
  draw();
});
function endTurn() {
  if (state.phase !== "player" || state.busy) return;
  for (const u of state.units) if (u.side === "player") u.acted = true;
  enemyPhase();
}
els.end.addEventListener("click", endTurn);
els.restart.addEventListener("click", restart);
els.wait.addEventListener("click", () => {
  if (state.selected) {
    say(`${state.selected.name} holds position.`);
    finishUnit(state.selected);
    draw();
  }
});

/* Screenshot poses: ?shot=1..4 stages the battle for the cover sheet. */
function stageShot(n) {
  const byId = (id) => state.units.find((u) => u.id === id);
  if (n === 1) {
    select(byId("knight"));
  } else if (n === 2) {
    state.round = 3;
    const archer = byId("archer");
    archer.x = 4; archer.y = 4;
    byId("warlord").x = 4; byId("warlord").y = 1;
    byId("warlord").hp = 21;
    byId("knight").x = 4; byId("knight").y = 3; byId("knight").hp = 19;
    byId("brute1").x = 3; byId("brute1").y = 2; byId("brute1").hp = 13;
    byId("mage").x = 6; byId("mage").y = 5;
    byId("cleric").x = 5; byId("cleric").y = 6;
    say("Wren draws on Kaizar across the bridge.");
    select(archer);
    state.hover = byId("warlord");
  } else if (n === 3) {
    state.round = 4;
    state.phase = "enemy";
    byId("knight").x = 4; byId("knight").y = 3; byId("knight").hp = 14;
    byId("brute1").x = 4; byId("brute1").y = 2;
    byId("warlord").x = 5; byId("warlord").y = 2; byId("warlord").hp = 26;
    byId("archer").x = 3; byId("archer").y = 5; byId("archer").hp = 11;
    byId("raider").x = 3; byId("raider").y = 4;
    byId("mage").x = 7; byId("mage").y = 6;
    byId("shaman").alive = false;
    say("Ghor hits Ser Branna for 5.");
    say("The Ashen Warband moves.");
    state.cursor = { x: 4, y: 2 };
    addFloater(4, 3, "-5", "#ff9d7a");
  } else if (n === 4) {
    state.round = 7;
    for (const u of state.units) if (u.side === "enemy") u.alive = false;
    byId("knight").x = 4; byId("knight").y = 2; byId("knight").hp = 12;
    byId("archer").x = 3; byId("archer").y = 3;
    byId("mage").x = 6; byId("mage").y = 3; byId("mage").hp = 9;
    byId("cleric").x = 5; byId("cleric").y = 4;
    state.phase = "won";
    say("Kaizar falls. The ford is yours.");
  }
  draw();
}

restart();
const shot = new URLSearchParams(location.search).get("shot");
if (shot) stageShot(Number(shot));
setInterval(() => { if (state.floaters.length) draw(); }, 120);
