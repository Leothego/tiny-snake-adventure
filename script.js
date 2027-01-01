const $ = (id) => document.getElementById(id);
const canvas = $("game");
const ctx = canvas.getContext("2d");

const TILES = 20;
const MODES = {
  chill:   { start: 220, min: 130, step: 4, key: "tinySnakeBestChill" },
  classic: { start: 170, min: 80,  step: 5, key: "tinySnakeBest" },
  turbo:   { start: 120, min: 60,  step: 5, key: "tinySnakeBestTurbo" },
};
const DIRS = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };

// Storage can be blocked (private browsing), so never let it break the game.
const load = (k, fallback) => { try { return localStorage.getItem(k) ?? fallback; } catch { return fallback; } };
const save = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

let mode = load("tinySnakeMode", "classic");
if (!MODES[mode]) mode = "classic";
let musicOn = load("tinySnakeMusic", "1") === "1";
let sfxOn = load("tinySnakeSfx", "1") === "1";

let state = "ready"; // ready | playing | paused | over
let snake, prevTail, dir, queue, food, bonus, score, best, speed, eaten, newBest;
let acc = 0, last = 0, clock = 0, shake = 0, deadAt = 0;
let particles = [], popups = [];
let size = 400, cell = 20;

/* ---------- Sound (all synthesised, no files to download) ---------- */
let ac, master, sfxBus, musicBus, noiseBuf;
let musicStep = 0, musicTime = 0, musicTimer = null;

function initAudio() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  if (!ac) {
    ac = new AC();
    const comp = ac.createDynamicsCompressor();
    comp.connect(ac.destination);
    master = ac.createGain(); master.gain.value = 0.8; master.connect(comp);
    sfxBus = ac.createGain(); sfxBus.connect(master);
    musicBus = ac.createGain(); musicBus.gain.value = 0.5; musicBus.connect(master);
    noiseBuf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  if (ac.state !== "running") ac.resume();
}

function tone(freq, { at = 0, dur = 0.15, type = "sine", vol = 0.2, slide, bus = sfxBus } = {}) {
  const t = at || ac.currentTime;
  const o = ac.createOscillator(), g = ac.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(slide, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(bus);
  o.start(t); o.stop(t + dur + 0.02);
}

function noise({ at = 0, dur = 0.1, vol = 0.2, freq = 1500, type = "bandpass", bus = sfxBus } = {}) {
  const t = at || ac.currentTime;
  const src = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
  src.buffer = noiseBuf;
  f.type = type; f.frequency.value = freq;
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g).connect(bus);
  src.start(t); src.stop(t + dur);
}

function sound(name) {
  if (!sfxOn || !ac) return;
  const t = ac.currentTime;
  if (name === "eat") {
    // crunchy bite, then a "pop" that climbs in pitch as you keep eating
    noise({ dur: 0.07, vol: 0.5, freq: 2200 });
    noise({ at: t + 0.06, dur: 0.06, vol: 0.35, freq: 1400 });
    const f = 420 * Math.pow(2, (eaten % 8) / 12);
    tone(f, { dur: 0.16, type: "triangle", vol: 0.3, slide: f * 2 });
  } else if (name === "turn") {
    tone(300, { dur: 0.05, vol: 0.07, slide: 420 });
  } else if (name === "bonus") {
    [784, 988, 1175, 1568].forEach((f, i) => tone(f, { at: t + i * 0.06, dur: 0.22, type: "triangle", vol: 0.22 }));
  } else if (name === "appear") {
    tone(1319, { dur: 0.12, vol: 0.12 }); tone(1760, { at: t + 0.09, dur: 0.2, vol: 0.12 });
  } else if (name === "start") {
    [392, 523, 659].forEach((f, i) => tone(f, { at: t + i * 0.08, dur: 0.14, type: "triangle", vol: 0.2 }));
  } else if (name === "pause") {
    tone(520, { dur: 0.14, vol: 0.15, slide: 260 });
  } else if (name === "die") {
    noise({ dur: 0.3, vol: 0.6, freq: 500, type: "lowpass" });
    tone(130, { dur: 0.3, vol: 0.4, slide: 40 });
    [392, 330, 262, 196].forEach((f, i) => tone(f, { at: t + 0.18 + i * 0.14, dur: 0.22, type: "triangle", vol: 0.2, slide: f * 0.94 }));
  } else if (name === "record") {
    [523, 659, 784, 1047, 784, 1047].forEach((f, i) => tone(f, { at: t + 0.8 + i * 0.1, dur: 0.2, type: "square", vol: 0.08 }));
  }
}

// A little jungle loop: 4 bars of bass, marimba-like melody and shaker.
const ROOTS = [130.81, 110, 87.31, 98];
const MELODY = [
  523, 0, 659, 0, 784, 0, 659, 587,  440, 0, 523, 0, 659, 0, 523, 0,
  440, 0, 523, 587, 698, 0, 523, 0,  494, 0, 587, 0, 784, 0, 587, 0,
];

function scheduleMusic() {
  const beat = 0.19 - Math.min(0.035, (score || 0) * 0.001);
  while (musicTime < ac.currentTime + 0.25) {
    const s = musicStep % 32, root = ROOTS[Math.floor(s / 8)];
    if (s % 4 === 0) tone(root, { at: musicTime, dur: 0.32, type: "triangle", vol: 0.25, bus: musicBus });
    if (s % 8 === 6) tone(root * 1.5, { at: musicTime, dur: 0.18, type: "triangle", vol: 0.18, bus: musicBus });
    if (MELODY[s]) {
      tone(MELODY[s], { at: musicTime, dur: 0.22, vol: 0.14, bus: musicBus });
      tone(MELODY[s] * 4, { at: musicTime, dur: 0.05, vol: 0.02, bus: musicBus });
    }
    if (s % 2 === 1) noise({ at: musicTime, dur: 0.04, vol: 0.06, freq: 7000, type: "highpass", bus: musicBus });
    musicTime += beat;
    musicStep++;
  }
}

function syncMusic() {
  const want = ac && musicOn && state === "playing";
  if (want && !musicTimer) {
    musicTime = ac.currentTime + 0.3;
    musicBus.gain.setValueAtTime(0.5, ac.currentTime);
    musicTimer = setInterval(scheduleMusic, 60);
  } else if (!want && musicTimer) {
    clearInterval(musicTimer);
    musicTimer = null;
    musicBus.gain.setValueAtTime(0, ac.currentTime);
  }
}

const buzz = (pattern) => { if (sfxOn && navigator.vibrate) navigator.vibrate(pattern); };

/* ---------- Game rules ---------- */
function freeCell() {
  const free = [];
  for (let x = 0; x < TILES; x++) for (let y = 0; y < TILES; y++) {
    const taken = snake.some((s) => s.x === x && s.y === y) ||
      (food && food.x === x && food.y === y) || (bonus && bonus.x === x && bonus.y === y);
    if (!taken) free.push({ x, y });
  }
  return free[Math.floor(Math.random() * free.length)] || null;
}

function reset() {
  snake = [{ x: 10, y: 10 }, { x: 9, y: 10 }, { x: 8, y: 10 }];
  prevTail = { ...snake[2] };
  dir = { x: 1, y: 0 };
  queue = [];
  food = bonus = null;
  food = freeCell();
  score = eaten = acc = 0;
  newBest = false;
  speed = MODES[mode].start;
  best = Number(load(MODES[mode].key, 0)) || 0;
  particles = []; popups = [];
  updateHud();
}

function updateHud() {
  $("score").textContent = score;
  $("best").textContent = best;
}

function showOverlay(title, message, button, showModes) {
  $("title").textContent = title;
  $("message").textContent = message;
  $("playBtn").textContent = button;
  $("modes").hidden = !showModes;
  $("overlay").hidden = false;
}

function start() {
  initAudio();
  if (state !== "paused") reset();
  state = "playing";
  last = 0;
  $("overlay").hidden = true;
  sound("start");
  syncMusic();
}

function pause() {
  if (state !== "playing") return;
  state = "paused";
  sound("pause");
  syncMusic();
  showOverlay("Paused", "Your snake is taking a nap.", "▶ Resume", false);
}

function togglePause() {
  if (state === "playing") pause();
  else if (state === "paused") start();
}

function restart() {
  state = "ready";
  start();
}

function turn(name) {
  if (state !== "playing") return;
  const [x, y] = DIRS[name];
  const from = queue.length ? queue[queue.length - 1] : dir;
  // ignore repeats and U-turns; remember up to two quick turns
  if ((x === from.x && y === from.y) || (x === -from.x && y === -from.y) || queue.length >= 2) return;
  queue.push({ x, y });
  sound("turn");
  buzz(8);
}

function burst(x, y, color, n) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, v = 2 + Math.random() * 6;
    particles.push({ x: x + 0.5, y: y + 0.5, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1, color });
  }
}

function gain(points, at, color) {
  score += points;
  eaten++;
  if (score > best) {
    best = score;
    newBest = true;
    save(MODES[mode].key, best);
  }
  burst(at.x, at.y, color, 18);
  popups.push({ x: at.x + 0.5, y: at.y, text: "+" + points, life: 1 });
  updateHud();
}

function die(won) {
  state = "over";
  deadAt = performance.now();
  shake = 1;
  burst(snake[0].x, snake[0].y, "#bef264", 30);
  sound(won ? "bonus" : "die");
  if (newBest) sound("record");
  buzz([80, 40, 160]);
  syncMusic();
  const title = won ? "You win! 🏆" : newBest ? "New best! 🎉" : "Game over";
  showOverlay(title, `You scored ${score}.`, "↻ Play again", true);
}

function step() {
  if (queue.length) dir = queue.shift();
  const head = { x: snake[0].x + dir.x, y: snake[0].y + dir.y };
  const eats = food && head.x === food.x && head.y === food.y;
  const golden = bonus && head.x === bonus.x && head.y === bonus.y;
  // the tail moves out of the way unless we're growing
  const body = eats ? snake : snake.slice(0, -1);
  if (head.x < 0 || head.y < 0 || head.x >= TILES || head.y >= TILES ||
      body.some((s) => s.x === head.x && s.y === head.y)) {
    prevTail = { ...snake[snake.length - 1] };
    die(false);
    return;
  }

  prevTail = { ...snake[snake.length - 1] };
  snake.unshift(head);

  if (eats) {
    food = null;
    gain(1, head, "#f87171");
    sound("eat");
    buzz(25);
    speed = Math.max(MODES[mode].min, speed - MODES[mode].step * (eaten % 2 === 0 ? 1 : 0));
    food = freeCell();
    if (!food) return die(true);
    if (eaten % 5 === 0 && !bonus) {
      const spot = freeCell();
      if (spot) { bonus = { ...spot, time: 7 }; sound("appear"); }
    }
  } else {
    snake.pop();
    if (golden) {
      bonus = null;
      gain(5, head, "#fde047");
      sound("bonus");
      buzz([20, 30, 40]);
    }
  }
}

/* ---------- Drawing ---------- */
const background = document.createElement("canvas");

function resize() {
  const stage = $("stage");
  size = Math.max(160, Math.floor(Math.min(stage.clientWidth, stage.clientHeight) - 8));
  $("board").style.width = $("board").style.height = size + "px";
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  canvas.width = canvas.height = background.width = background.height = Math.round(size * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  cell = size / TILES;

  const b = background.getContext("2d");
  b.setTransform(dpr, 0, 0, dpr, 0, 0);
  for (let x = 0; x < TILES; x++) for (let y = 0; y < TILES; y++) {
    b.fillStyle = (x + y) % 2 ? "#a7d948" : "#b2e053";
    b.fillRect(x * cell, y * cell, cell + 0.5, cell + 0.5);
  }
  // scattered flowers so the lawn doesn't look flat
  [[2, 3], [15, 2], [17, 14], [4, 16], [9, 5], [12, 17], [1, 10]].forEach(([x, y], i) => {
    const cx = (x + 0.5) * cell, cy = (y + 0.5) * cell;
    b.fillStyle = i % 2 ? "#fff9" : "#fef08acc";
    for (let p = 0; p < 5; p++) {
      const a = (p / 5) * Math.PI * 2;
      circle(b, cx + Math.cos(a) * cell * 0.14, cy + Math.sin(a) * cell * 0.14, cell * 0.11);
    }
    b.fillStyle = "#f59e0b99";
    circle(b, cx, cy, cell * 0.09);
  });
}

function circle(c, x, y, r) {
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();
}

function drawApple(item, golden) {
  const pulse = 1 + Math.sin(clock * (golden ? 9 : 4)) * 0.07;
  const x = (item.x + 0.5) * cell, y = (item.y + 0.5) * cell, r = cell * 0.46 * pulse;
  ctx.fillStyle = "#0002";
  ctx.beginPath(); ctx.ellipse(x, y + cell * 0.42, r * 0.8, r * 0.28, 0, 0, Math.PI * 2); ctx.fill();
  const g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.35, r * 0.1, x, y, r * 1.1);
  g.addColorStop(0, golden ? "#fffbeb" : "#fca5a5");
  g.addColorStop(0.4, golden ? "#facc15" : "#ef4444");
  g.addColorStop(1, golden ? "#b45309" : "#991b1b");
  ctx.fillStyle = g;
  circle(ctx, x, y + r * 0.05, r);
  ctx.strokeStyle = "#713f12"; ctx.lineWidth = cell * 0.1; ctx.lineCap = "round";
  ctx.beginPath(); ctx.moveTo(x, y - r * 0.7); ctx.lineTo(x + r * 0.15, y - r * 1.3); ctx.stroke();
  ctx.fillStyle = "#15803d";
  ctx.beginPath(); ctx.ellipse(x + r * 0.55, y - r * 1.05, r * 0.42, r * 0.22, -0.5, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#fff9";
  circle(ctx, x - r * 0.38, y - r * 0.3, r * 0.17);
  if (golden) {
    // countdown ring
    ctx.strokeStyle = "#fff"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x, y, cell * 0.8, -Math.PI / 2, -Math.PI / 2 + (item.time / 7) * Math.PI * 2); ctx.stroke();
  }
}

const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

function drawSnake(t) {
  const n = snake.length;
  // glide the head and tail between cells; the middle follows the grid path
  const pts = [lerp(snake[1], snake[0], t), ...snake.slice(1, n - 1), snake[n - 1], lerp(prevTail, snake[n - 1], t)]
    .map((p) => ({ x: (p.x + 0.5) * cell, y: (p.y + 0.5) * cell }));

  // sample evenly along the path, then stamp circles to get a smooth tapered body
  const dots = [];
  for (let i = 0; i < pts.length - 1; i++) {
    for (let s = 0; s < 5; s++) dots.push(lerp(pts[i], pts[i + 1], s / 5));
  }
  dots.push(pts[pts.length - 1]);
  const radius = (i) => cell * (0.47 - 0.27 * Math.pow(i / dots.length, 2));
  const layer = (color, grow, dy) => {
    ctx.fillStyle = color;
    for (let i = dots.length - 1; i >= 0; i--) circle(ctx, dots[i].x, dots[i].y + dy, radius(i) + grow);
  };
  layer("#0002", 1, cell * 0.22);
  layer("#14532d", 1.5, 0);
  layer("#22a34a", 0, 0);
  ctx.fillStyle = "#fde047";
  for (let i = 10; i < dots.length - 2; i += 8) circle(ctx, dots[i].x, dots[i].y, radius(i) * 0.38);

  // head
  const h = pts[0];
  ctx.save();
  ctx.translate(h.x, h.y);
  ctx.rotate(Math.atan2(dir.y, dir.x));
  ctx.scale(1.25, 1.25);
  if (state !== "over" && Math.sin(clock * 5) > 0.5) {
    ctx.strokeStyle = "#e11d48"; ctx.lineWidth = cell * 0.1; ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(cell * 0.6, 0); ctx.lineTo(cell * 0.95, 0);
    ctx.lineTo(cell * 1.15, -cell * 0.18);
    ctx.moveTo(cell * 0.95, 0); ctx.lineTo(cell * 1.15, cell * 0.18);
    ctx.stroke();
  }
  ctx.fillStyle = "#14532d";
  ctx.beginPath(); ctx.ellipse(cell * 0.08, 0, cell * 0.68, cell * 0.58, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#2fbb57";
  ctx.beginPath(); ctx.ellipse(cell * 0.08, 0, cell * 0.6, cell * 0.5, 0, 0, Math.PI * 2); ctx.fill();
  [-1, 1].forEach((side) => {
    const ex = cell * 0.18, ey = side * cell * 0.27;
    ctx.fillStyle = "#fff"; circle(ctx, ex, ey, cell * 0.22);
    if (state === "over") {
      const r = cell * 0.11;
      ctx.strokeStyle = "#111"; ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(ex - r, ey - r); ctx.lineTo(ex + r, ey + r);
      ctx.moveTo(ex + r, ey - r); ctx.lineTo(ex - r, ey + r);
      ctx.stroke();
    } else {
      ctx.fillStyle = "#111"; circle(ctx, ex + cell * 0.07, ey, cell * 0.12);
    }
  });
  ctx.restore();
}

function draw(dt) {
  ctx.save();
  if (shake > 0) {
    shake = Math.max(0, shake - dt * 3);
    ctx.translate((Math.random() - 0.5) * shake * 14, (Math.random() - 0.5) * shake * 14);
  }
  ctx.drawImage(background, 0, 0, size, size);
  if (food) drawApple(food, false);
  if (bonus) drawApple(bonus, true);
  drawSnake(state === "ready" || state === "over" ? 1 : Math.min(1, acc / speed));

  const moving = state === "paused" ? 0 : dt;
  particles = particles.filter((p) => (p.life -= moving * 2) > 0);
  particles.forEach((p) => {
    p.x += p.vx * moving; p.y += p.vy * moving;
    ctx.globalAlpha = p.life;
    ctx.fillStyle = p.color;
    circle(ctx, p.x * cell, p.y * cell, cell * 0.18 * p.life);
  });
  popups = popups.filter((p) => (p.life -= moving * 1.4) > 0);
  ctx.font = `800 ${cell * 1.1}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  popups.forEach((p) => {
    ctx.globalAlpha = p.life;
    const y = Math.max(cell, (p.y - (1 - p.life) * 1.5) * cell);
    ctx.lineWidth = 3; ctx.strokeStyle = "#14532d"; ctx.strokeText(p.text, p.x * cell, y);
    ctx.fillStyle = "#fff"; ctx.fillText(p.text, p.x * cell, y);
  });
  ctx.restore();
}

function frame(now) {
  const elapsed = last ? Math.min(100, now - last) : 0;
  last = now;
  clock += elapsed / 1000;
  if (state === "playing") {
    acc += elapsed;
    while (acc >= speed && state === "playing") {
      acc -= speed;
      step();
    }
    if (bonus && (bonus.time -= elapsed / 1000) <= 0) bonus = null;
  }
  draw(elapsed / 1000);
  requestAnimationFrame(frame);
}

/* ---------- Controls ---------- */
// D-pad: reacts the instant you touch, and you can slide your thumb between arrows.
const dpad = $("dpad");
const padButtons = [...dpad.querySelectorAll("button")];
let padPointer = null, padDir = null;

function pressPad(e) {
  const r = dpad.getBoundingClientRect();
  const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
  if (Math.hypot(dx, dy) < r.width * 0.09) return;
  const name = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : (dy > 0 ? "down" : "up");
  if (name === padDir) return;
  padDir = name;
  padButtons.forEach((b) => b.classList.toggle("pressed", b.dataset.dir === name));
  turn(name);
}
function releasePad(e) {
  if (e.pointerId !== padPointer) return;
  padPointer = padDir = null;
  padButtons.forEach((b) => b.classList.remove("pressed"));
}
dpad.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  initAudio();
  padPointer = e.pointerId;
  padDir = null;
  dpad.setPointerCapture(e.pointerId);
  pressPad(e);
});
dpad.addEventListener("pointermove", (e) => { if (e.pointerId === padPointer) pressPad(e); });
dpad.addEventListener("pointerup", releasePad);
dpad.addEventListener("pointercancel", releasePad);
// keyboard / screen reader activation
padButtons.forEach((b) => b.addEventListener("click", (e) => { if (e.detail === 0) turn(b.dataset.dir); }));

// Swipe anywhere on the board; one long drag can make several turns.
let swipe = null;
canvas.addEventListener("pointerdown", (e) => {
  swipe = { x: e.clientX, y: e.clientY };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener("pointermove", (e) => {
  if (!swipe) return;
  const dx = e.clientX - swipe.x, dy = e.clientY - swipe.y;
  if (Math.max(Math.abs(dx), Math.abs(dy)) < 22) return;
  turn(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : (dy > 0 ? "down" : "up"));
  swipe = { x: e.clientX, y: e.clientY };
});
["pointerup", "pointercancel"].forEach((n) => canvas.addEventListener(n, () => (swipe = null)));

const KEYS = { arrowup: "up", w: "up", arrowdown: "down", s: "down", arrowleft: "left", a: "left", arrowright: "right", d: "right" };
document.addEventListener("keydown", (e) => {
  const key = e.key.toLowerCase();
  initAudio();
  if (KEYS[key]) { e.preventDefault(); turn(KEYS[key]); }
  else if (key === "p" || key === "escape") togglePause();
  else if (key === " " && e.target.tagName !== "BUTTON") {
    e.preventDefault();
    if (state !== "playing") start();
  }
});

$("playBtn").addEventListener("click", start);
$("pauseBtn").addEventListener("click", togglePause);
$("restartBtn").addEventListener("click", restart);

function syncToggles() {
  $("musicBtn").setAttribute("aria-pressed", musicOn);
  $("sfxBtn").setAttribute("aria-pressed", sfxOn);
  document.querySelectorAll("[data-mode]").forEach((b) => b.classList.toggle("on", b.dataset.mode === mode));
}
$("musicBtn").addEventListener("click", () => {
  musicOn = !musicOn;
  save("tinySnakeMusic", musicOn ? "1" : "0");
  initAudio(); syncMusic(); syncToggles();
});
$("sfxBtn").addEventListener("click", () => {
  sfxOn = !sfxOn;
  save("tinySnakeSfx", sfxOn ? "1" : "0");
  initAudio(); syncToggles();
});
document.querySelectorAll("[data-mode]").forEach((button) => {
  button.addEventListener("click", () => {
    mode = button.dataset.mode;
    save("tinySnakeMode", mode);
    syncToggles();
    // keep the final score on screen after a game over
    if (state === "ready") reset();
    else { best = Number(load(MODES[mode].key, 0)) || 0; $("best").textContent = best; }
  });
});

// Pause by itself if you switch apps or a call comes in.
document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });
document.addEventListener("contextmenu", (e) => e.preventDefault());
new ResizeObserver(resize).observe($("stage"));

reset();
resize();
syncToggles();
requestAnimationFrame(frame);
