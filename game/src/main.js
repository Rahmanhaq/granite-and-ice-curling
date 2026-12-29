// Granite & Ice — a complete curling club championship in one canvas.
// You skip the red rink against the blue AI over 4 ends, 8 stones a side.
// Aim with the mouse, hold to charge the delivery weight, pick a handle
// (spin) with Q/E, release to slide, then sweep with the brush to carry
// the stone farther and hold its line. Real house scoring, hammer rules,
// guards, takeouts, hog-line removals and a shot-by-shot commentary line.

const cv = document.getElementById('game');
const ctx = cv.getContext('2d');
const statusEl = document.getElementById('status');
const W = 1280, H = 800;
let scale = 1, ox = 0, oy = 0;
function resize() {
  cv.width = innerWidth * devicePixelRatio;
  cv.height = innerHeight * devicePixelRatio;
  scale = Math.min(cv.width / W, cv.height / H);
  ox = (cv.width - W * scale) / 2;
  oy = (cv.height - H * scale) / 2;
}
addEventListener('resize', resize); resize();

// ---------- sheet geometry (logical px) ----------
const SHEET = { x: 390, w: 500, top: 46, bottom: 754 };
const CX = SHEET.x + SHEET.w / 2;          // centre line
const HOUSE_Y = 196;                        // tee line / button
const HOUSE_R = 118;                        // 12-foot ring radius
const HOG_Y = 330;                          // far hog line
const HACK_Y = 700;                         // delivery hack
const STONE_R = 17;
const FRICTION = 110;                       // px/s^2 on clean ice
const SWEEP_FRICTION = 62;                  // px/s^2 under the brush

// ---------- seeded rng for screenshot scenes ----------
const params = new URLSearchParams(location.search);
let seed = Number(params.get('seed') || 7) >>> 0;
function rnd() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }

// ---------- match state ----------
const ENDS = 4, STONES_PER_END = 8;
let stones = [];            // {x,y,vx,vy,team,spin,moving,dead,trail:[]}
let phase = 'title';        // title | aim | charge | slide | ai-wait | end-score | match-over
let end = 1, thrown = 0;    // stones thrown this end (both teams)
let hammer = 'red';         // team throwing last stone of the end
let score = { red: 0, blue: 0 };
let endScores = [];
let power = 0, powerDir = 1, spin = 1;   // spin: -1 in-turn, +1 out-turn
let aimX = CX, mouse = { x: CX, y: HOUSE_Y, down: false, px: CX, py: 0, speed: 0 };
let sweeping = false, brushTrail = [];
let message = 'Welcome to the club championship.';
let lastShotNote = '';
let aiTimer = 0, scoreTimer = 0, muted = false;
let shake = 0;

const teamName = t => t === 'red' ? 'You (Red)' : 'Blue AI';
const other = t => t === 'red' ? 'blue' : 'red';
// Hammer team throws stones 2,4,6.. of the end (last stone); other leads.
function turnTeam() {
  const first = other(hammer);
  return thrown % 2 === 0 ? first : hammer;
}
function stonesLeft(team) {
  let used = 0;
  for (let i = 0; i < thrown; i++) if ((i % 2 === 0 ? other(hammer) : hammer) === team) used++;
  return STONES_PER_END - used;
}

// ---------- audio (tiny synth, no assets) ----------
let AC = null;
function audio() { if (!AC) AC = new (window.AudioContext || window.webkitAudioContext)(); return AC; }
function blip(freq, dur, gain, type = 'sine') {
  if (muted) return;
  try {
    const ac = audio(), o = ac.createOscillator(), g = ac.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(gain, ac.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + dur);
    o.connect(g).connect(ac.destination); o.start(); o.stop(ac.currentTime + dur);
  } catch (e) { /* audio is decoration */ }
}
const clack = v => blip(140 + v * 160, 0.09, Math.min(0.25, 0.04 + v * 0.2), 'triangle');

// ---------- physics ----------
function launch(team, tx, weight, handle) {
  // weight 0..1 maps to initial speed; aim point tx at the house line.
  const speed = 248 + weight * 195;
  const dx = tx - CX, dy = HOUSE_Y - HACK_Y;
  const len = Math.hypot(dx, dy);
  const s = {
    x: CX, y: HACK_Y, vx: dx / len * speed, vy: dy / len * speed,
    team, spin: handle, moving: true, dead: false, trail: [], fresh: true,
  };
  stones.push(s);
  return s;
}
function stepPhysics(dt) {
  let anyMoving = false;
  for (const s of stones) {
    if (s.dead) continue;
    const sp = Math.hypot(s.vx, s.vy);
    if (sp > 0.5) {
      anyMoving = true;
      const underBrush = sweeping && s.fresh && s.team === 'red';
      const fric = underBrush ? SWEEP_FRICTION : FRICTION;
      // Curl: lateral acceleration grows as the stone slows.
      const curl = s.spin * Math.min(26, 2600 / (sp + 60)) * (underBrush ? 0.45 : 1);
      const px = -s.vy / sp, py = s.vx / sp;
      s.vx += px * curl * dt; s.vy += py * curl * dt;
      const nsp = Math.max(0, sp - fric * dt);
      const k = sp > 0 ? nsp / sp : 0;
      s.vx *= k; s.vy *= k;
      s.x += s.vx * dt; s.y += s.vy * dt;
      if (s.fresh) {
        s.trail.push({ x: s.x, y: s.y });
        if (s.trail.length > 90) s.trail.shift();
      }
      // side boards
      if (s.x < SHEET.x + STONE_R) { s.x = SHEET.x + STONE_R; s.vx = Math.abs(s.vx) * 0.55; }
      if (s.x > SHEET.x + SHEET.w - STONE_R) { s.x = SHEET.x + SHEET.w - STONE_R; s.vx = -Math.abs(s.vx) * 0.55; }
      if (Math.hypot(s.vx, s.vy) < 10) { s.vx = 0; s.vy = 0; }
    }
  }
  // stone-stone collisions (equal mass, near-elastic)
  for (let i = 0; i < stones.length; i++) for (let j = i + 1; j < stones.length; j++) {
    const a = stones[i], b = stones[j];
    if (a.dead || b.dead) continue;
    const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy), min = STONE_R * 2;
    if (d > 0 && d < min) {
      const nx = dx / d, ny = dy / d, overlap = (min - d) / 2;
      a.x -= nx * overlap; a.y -= ny * overlap;
      b.x += nx * overlap; b.y += ny * overlap;
      const rvx = b.vx - a.vx, rvy = b.vy - a.vy;
      const vn = rvx * nx + rvy * ny;
      if (vn < 0) {
        const imp = -vn * 0.92;
        a.vx -= imp * nx; a.vy -= imp * ny;
        b.vx += imp * nx; b.vy += imp * ny;
        clack(Math.min(1, Math.abs(vn) / 260));
        shake = Math.min(5, Math.abs(vn) / 60);
      }
    }
  }
  return anyMoving;
}
function settleStones() {
  // Remove stones out the back or short of the hog line without touching the house.
  for (const s of stones) {
    if (s.dead) continue;
    const inHouse = Math.hypot(s.x - CX, s.y - HOUSE_Y) <= HOUSE_R + STONE_R;
    if (s.y < SHEET.top - 6) { s.dead = true; }
    else if (s.fresh && s.y > HOG_Y && !inHouse && !stones.some(o => o !== s && !o.dead && Math.hypot(o.x - s.x, o.y - s.y) < STONE_R * 2 + 2)) {
      s.dead = true;
      lastShotNote = 'Hogged — stone removed short of the hog line.';
    }
    s.fresh = false;
  }
}
function houseStones() {
  return stones.filter(s => !s.dead && Math.hypot(s.x - CX, s.y - HOUSE_Y) <= HOUSE_R + STONE_R)
    .map(s => ({ s, d: Math.hypot(s.x - CX, s.y - HOUSE_Y) }))
    .sort((a, b) => a.d - b.d);
}
function currentCount() {
  const hs = houseStones();
  if (!hs.length) return { team: null, n: 0 };
  const lead = hs[0].s.team;
  let n = 0;
  for (const h of hs) { if (h.s.team === lead) n++; else break; }
  return { team: lead, n };
}

// ---------- AI skip ----------
function aiShoot() {
  const hs = houseStones();
  const count = currentCount();
  const lastStone = thrown === STONES_PER_END * 2 - 1;
  let tx = CX + (rnd() - 0.5) * 30, weight = 0.45, note = 'draw to the button';
  const err = () => (rnd() + rnd() - 1) * 26;
  if (count.team === 'red' && hs.length) {
    // Take out the counting red stone.
    tx = hs[0].s.x + err() * 0.7; weight = 0.8; note = 'takeout on the shot stone';
  } else if (count.team === 'blue' && count.n >= 1 && !lastStone) {
    // Guard the house.
    tx = CX + (rnd() < 0.5 ? -46 : 46) + err(); weight = 0.24; note = 'centre guard';
  } else if (hs.length && rnd() < 0.4) {
    tx = hs[0].s.x + (rnd() < 0.5 ? -34 : 34) + err(); weight = 0.47; note = 'freeze beside the shot stone';
  }
  weight = Math.max(0.18, Math.min(0.98, weight + (rnd() + rnd() - 1) * 0.045));
  launch('blue', tx, weight, rnd() < 0.5 ? -1 : 1);
  message = `Blue plays a ${note}.`;
  phase = 'slide';
}

// ---------- flow ----------
function startEnd() {
  stones = []; thrown = 0; brushTrail = [];
  message = `End ${end} of ${ENDS}. ${teamName(hammer)} has the hammer.`;
  beginTurn();
}
function beginTurn() {
  if (thrown >= STONES_PER_END * 2) { finishEnd(); return; }
  power = 0; powerDir = 1;
  if (turnTeam() === 'red') { phase = 'aim'; message = `Your stone — ${stonesLeft('red')} left this end. Aim, hold to charge.`; }
  else { phase = 'ai-wait'; aiTimer = 1.1; message = 'Blue skip is reading the ice…'; }
}
function finishEnd() {
  const c = currentCount();
  const pts = { red: 0, blue: 0 };
  if (c.team) { pts[c.team] = c.n; score[c.team] += c.n; }
  endScores.push(pts);
  message = c.team ? `${teamName(c.team)} scores ${c.n} in end ${end}.` : `Blank end ${end} — no score.`;
  if (c.team) hammer = other(c.team); // scoring team gives up hammer; blank keeps it
  phase = end >= ENDS ? 'match-over' : 'end-score';
  scoreTimer = 3.2;
  blip(c.team === 'red' ? 660 : 330, 0.35, 0.12);
}
function afterSlide() {
  settleStones();
  thrown++;
  const c = currentCount();
  lastShotNote = c.team ? `${teamName(c.team)} counting ${c.n}.` : 'House is empty.';
  beginTurn();
}
function newMatch() {
  score = { red: 0, blue: 0 }; endScores = []; end = 1; hammer = 'red';
  startEnd();
}

// ---------- input ----------
function toLogical(e) {
  const r = cv.getBoundingClientRect();
  return {
    x: ((e.clientX - r.left) * devicePixelRatio - ox) / scale,
    y: ((e.clientY - r.top) * devicePixelRatio - oy) / scale,
  };
}
cv.addEventListener('pointermove', e => {
  const p = toLogical(e);
  mouse.speed = Math.hypot(p.x - mouse.px, p.y - mouse.py);
  mouse.px = mouse.x; mouse.py = mouse.y;
  mouse.x = p.x; mouse.y = p.y;
  if (phase === 'aim' || phase === 'charge') aimX = Math.max(SHEET.x + 30, Math.min(SHEET.x + SHEET.w - 30, p.x));
  sweeping = phase === 'slide' && (mouse.down || mouse.speed > 14);
  if (sweeping) {
    const s = stones.find(s => s.fresh && !s.dead);
    if (s) brushTrail.push({ x: s.x + (rnd() - 0.5) * 26, y: s.y - 30 - rnd() * 16, life: 1 });
  }
});
cv.addEventListener('pointerdown', e => {
  mouse.down = true; audio();
  if (phase === 'title' || phase === 'match-over') { newMatch(); return; }
  if (phase === 'aim') { phase = 'charge'; power = 0; powerDir = 1; }
});
addEventListener('pointerup', () => {
  mouse.down = false;
  if (phase === 'charge') {
    launch('red', aimX, power, spin);
    message = 'Away she goes — sweep! Move the brush fast or hold S.';
    phase = 'slide'; blip(220, 0.15, 0.08, 'triangle');
  }
});
const keys = {};
addEventListener('keydown', e => {
  keys[e.key.toLowerCase()] = true;
  if (e.key === 'q' || e.key === 'Q') spin = -1;
  if (e.key === 'e' || e.key === 'E') spin = 1;
  if (e.key === 'm' || e.key === 'M') muted = !muted;
  if (e.key === ' ' && (phase === 'title' || phase === 'match-over')) newMatch();
  if (e.key === ' ' && phase === 'aim') { phase = 'charge'; power = 0; powerDir = 1; }
  if (['ArrowLeft', 'ArrowRight', ' '].includes(e.key)) e.preventDefault();
});
addEventListener('keyup', e => {
  keys[e.key.toLowerCase()] = false;
  if (e.key === ' ' && phase === 'charge') {
    launch('red', aimX, power, spin);
    phase = 'slide'; message = 'Away she goes — sweep!';
  }
});

// ---------- drawing ----------
function stone(x, y, team, r = STONE_R, ghost = false) {
  ctx.save();
  ctx.globalAlpha = ghost ? 0.4 : 1;
  ctx.beginPath(); ctx.ellipse(x + 3, y + 5, r, r * 0.92, 0, 0, 7);
  ctx.fillStyle = 'rgba(20,40,60,.28)'; ctx.fill();
  const g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.2, x, y, r);
  g.addColorStop(0, '#f4f7f9'); g.addColorStop(0.65, '#c9d4dc'); g.addColorStop(1, '#8fa3b0');
  ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fillStyle = g; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = '#5d7180'; ctx.stroke();
  ctx.beginPath(); ctx.arc(x, y, r * 0.62, 0, 7);
  ctx.fillStyle = team === 'red' ? '#c62828' : '#1565c0'; ctx.fill();
  ctx.beginPath(); ctx.arc(x, y, r * 0.3, 0, 7);
  ctx.fillStyle = team === 'red' ? '#ef5350' : '#42a5f5'; ctx.fill();
  // handle
  ctx.strokeStyle = '#37474f'; ctx.lineWidth = 4; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(x - r * 0.42, y); ctx.lineTo(x + r * 0.42, y); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y - r * 0.34); ctx.stroke();
  ctx.restore();
}
function drawSheet() {
  // arena backdrop
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#10273c'); bg.addColorStop(1, '#0a1622');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  // crowd dots
  for (let i = 0; i < 130; i++) {
    const x = (i * 97) % W, y = 14 + ((i * 53) % 30);
    ctx.fillStyle = ['#ffd54f', '#90caf9', '#ef9a9a', '#a5d6a7'][i % 4];
    ctx.globalAlpha = 0.5; ctx.beginPath(); ctx.arc(x, y, 3, 0, 7); ctx.fill();
  }
  ctx.globalAlpha = 1;
  // ice
  const ice = ctx.createLinearGradient(SHEET.x, 0, SHEET.x + SHEET.w, 0);
  ice.addColorStop(0, '#dfeef7'); ice.addColorStop(0.5, '#f4fafd'); ice.addColorStop(1, '#d7e9f4');
  ctx.fillStyle = ice;
  ctx.beginPath(); ctx.roundRect(SHEET.x, SHEET.top, SHEET.w, SHEET.bottom - SHEET.top, 18); ctx.fill();
  ctx.strokeStyle = '#7fb2d9'; ctx.lineWidth = 3; ctx.stroke();
  // pebble sparkle
  ctx.fillStyle = 'rgba(140,180,210,.35)';
  for (let i = 0; i < 260; i++) {
    const x = SHEET.x + ((i * 173) % SHEET.w), y = SHEET.top + ((i * 269) % (SHEET.bottom - SHEET.top));
    ctx.fillRect(x, y, 2, 2);
  }
  // house rings
  const rings = [[HOUSE_R, '#1565c0'], [HOUSE_R * 0.66, '#ffffff'], [HOUSE_R * 0.36, '#c62828'], [HOUSE_R * 0.14, '#ffffff']];
  for (const [r, c] of rings) {
    ctx.beginPath(); ctx.arc(CX, HOUSE_Y, r, 0, 7); ctx.fillStyle = c; ctx.fill();
    ctx.strokeStyle = 'rgba(40,70,100,.35)'; ctx.lineWidth = 1.5; ctx.stroke();
  }
  // lines
  ctx.strokeStyle = 'rgba(198,40,40,.75)'; ctx.lineWidth = 4;
  ctx.beginPath(); ctx.moveTo(SHEET.x, HOG_Y); ctx.lineTo(SHEET.x + SHEET.w, HOG_Y); ctx.stroke();
  ctx.strokeStyle = 'rgba(60,90,120,.5)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(CX, SHEET.top); ctx.lineTo(CX, SHEET.bottom); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(SHEET.x, HOUSE_Y); ctx.lineTo(SHEET.x + SHEET.w, HOUSE_Y); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(SHEET.x, HACK_Y + 26); ctx.lineTo(SHEET.x + SHEET.w, HACK_Y + 26); ctx.stroke();
  ctx.fillStyle = '#456'; ctx.font = 'bold 13px system-ui';
  ctx.fillText('HOG LINE', SHEET.x + 8, HOG_Y - 8);
  ctx.fillText('TEE', SHEET.x + SHEET.w - 38, HOUSE_Y - 8);
  // hack
  ctx.fillStyle = '#37474f';
  ctx.beginPath(); ctx.roundRect(CX - 26, HACK_Y + 16, 52, 10, 4); ctx.fill();
}
function panel(x, y, w, h, title) {
  ctx.fillStyle = 'rgba(13,32,50,.88)';
  ctx.beginPath(); ctx.roundRect(x, y, w, h, 14); ctx.fill();
  ctx.strokeStyle = 'rgba(127,178,217,.5)'; ctx.lineWidth = 1.5; ctx.stroke();
  ctx.fillStyle = '#ffd54f'; ctx.font = 'bold 15px system-ui';
  ctx.fillText(title, x + 16, y + 26);
}
function drawHUD() {
  panel(28, 56, 322, 252, 'GRANITE & ICE');
  ctx.fillStyle = '#e8f2f9'; ctx.font = 'bold 30px system-ui';
  ctx.fillText(`End ${Math.min(end, ENDS)} / ${ENDS}`, 44, 120);
  ctx.font = 'bold 24px system-ui';
  ctx.fillStyle = '#ef5350'; ctx.fillText(`● You (Red)`, 44, 158);
  ctx.fillStyle = '#fff'; ctx.fillText(String(score.red), 286, 158);
  ctx.fillStyle = '#42a5f5'; ctx.fillText(`● Blue AI`, 44, 192);
  ctx.fillStyle = '#fff'; ctx.fillText(String(score.blue), 286, 192);
  ctx.font = '16px system-ui'; ctx.fillStyle = '#bcd6ea';
  ctx.fillText(`Hammer: ${hammer === 'red' ? 'You 🔨' : 'Blue AI 🔨'}`, 44, 224);
  const c = currentCount();
  ctx.fillText(c.team ? `Counting: ${teamName(c.team)} × ${c.n}` : 'Counting: —', 44, 248);
  // stones remaining pips
  for (const [team, y] of [['red', 266], ['blue', 292]]) {
    ctx.fillStyle = '#bcd6ea'; ctx.font = '13px system-ui';
    ctx.fillText(team === 'red' ? 'Your stones' : 'Blue stones', 44, y + 4);
    for (let i = 0; i < STONES_PER_END; i++) {
      ctx.beginPath(); ctx.arc(150 + i * 22, y, 8, 0, 7);
      ctx.fillStyle = i < stonesLeft(team) ? (team === 'red' ? '#c62828' : '#1565c0') : 'rgba(255,255,255,.18)';
      ctx.fill();
    }
  }
  // scorecard
  panel(28, 324, 322, 150, 'SCORECARD');
  ctx.font = '15px system-ui';
  for (let e = 0; e < ENDS; e++) {
    const s = endScores[e];
    ctx.fillStyle = e + 1 === end ? '#ffd54f' : '#bcd6ea';
    ctx.fillText(`End ${e + 1}`, 44, 372 + e * 26);
    ctx.fillStyle = '#ef9a9a'; ctx.fillText(s ? String(s.red) : '–', 200, 372 + e * 26);
    ctx.fillStyle = '#90caf9'; ctx.fillText(s ? String(s.blue) : '–', 280, 372 + e * 26);
  }
  // how to play
  panel(930, 56, 322, 252, 'HOW TO PLAY');
  ctx.fillStyle = '#dcebf6'; ctx.font = '15px system-ui';
  const lines = [
    'Mouse: aim the line', 'Hold mouse / Space: charge weight',
    'Release: deliver the stone', 'Q / E: in-turn / out-turn handle',
    'Sweep: brush fast, or hold S', '  (carries farther, holds line)',
    'M: mute', '', 'Closest stone scores. Every stone',
    'of yours nearer than their best', 'counts one. Hammer throws last.',
  ];
  lines.forEach((l, i) => ctx.fillText(l, 946, 104 + i * 18));
  // shot call
  panel(930, 324, 322, 150, 'SHOT CALL');
  ctx.fillStyle = '#fff'; ctx.font = '16px system-ui';
  wrap(message, 946, 374, 292, 21);
  ctx.fillStyle = '#ffd54f'; ctx.font = '15px system-ui';
  wrap(lastShotNote, 946, 448, 292, 20);
  // power + spin meter
  if (phase === 'aim' || phase === 'charge') {
    panel(930, 490, 322, 128, 'DELIVERY');
    ctx.fillStyle = 'rgba(255,255,255,.15)';
    ctx.beginPath(); ctx.roundRect(946, 532, 290, 22, 8); ctx.fill();
    const pg = ctx.createLinearGradient(946, 0, 1236, 0);
    pg.addColorStop(0, '#66bb6a'); pg.addColorStop(0.6, '#ffd54f'); pg.addColorStop(1, '#e53935');
    ctx.fillStyle = pg;
    ctx.beginPath(); ctx.roundRect(946, 532, 290 * power, 22, 8); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = 'bold 15px system-ui';
    ctx.fillText(power < 0.32 ? 'Guard weight' : power < 0.58 ? 'Draw weight' : power < 0.8 ? 'Hit weight' : 'Peel!', 946, 580);
    ctx.fillText(`Handle: ${spin < 0 ? '↩ in-turn (Q)' : '↪ out-turn (E)'}`, 946, 604);
  }
}
function wrap(text, x, y, maxW, lh) {
  const words = String(text).split(' '); let line = '', yy = y;
  for (const w of words) {
    if (ctx.measureText(line + w).width > maxW && line) { ctx.fillText(line, x, yy); line = ''; yy += lh; }
    line += w + ' ';
  }
  ctx.fillText(line, x, yy);
}
function drawAim() {
  if (phase !== 'aim' && phase !== 'charge') return;
  ctx.save();
  ctx.setLineDash([8, 8]); ctx.strokeStyle = 'rgba(198,40,40,.8)'; ctx.lineWidth = 2.5;
  ctx.beginPath(); ctx.moveTo(CX, HACK_Y); ctx.lineTo(aimX, HOUSE_Y); ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath(); ctx.arc(aimX, HOUSE_Y, 12, 0, 7);
  ctx.strokeStyle = '#c62828'; ctx.stroke();
  ctx.restore();
  stone(CX, HACK_Y, 'red');
}
function drawBrush() {
  // brush trail marks on the ice
  for (const b of brushTrail) {
    ctx.globalAlpha = b.life * 0.5;
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 5; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(b.x - 12, b.y); ctx.lineTo(b.x + 12, b.y + 3); ctx.stroke();
  }
  ctx.globalAlpha = 1;
  const s = stones.find(s => s.fresh && !s.dead);
  if (phase === 'slide' && s && s.team === 'red') {
    // two sweepers flanking the stone, brushes scrubbing
    const t = performance.now() / 60;
    for (const side of [-1, 1]) {
      const bx = s.x + side * 34, by = s.y - 34 + Math.sin(t + side) * 7;
      ctx.strokeStyle = '#6d4c41'; ctx.lineWidth = 5; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(bx + side * 16, by - 34); ctx.lineTo(bx, by); ctx.stroke();
      ctx.fillStyle = sweeping ? '#ffd54f' : '#90a4ae';
      ctx.beginPath(); ctx.roundRect(bx - 15, by - 5, 30, 11, 4); ctx.fill();
      // sweeper body
      ctx.fillStyle = '#c62828';
      ctx.beginPath(); ctx.arc(bx + side * 20, by - 46, 10, 0, 7); ctx.fill();
      ctx.fillStyle = '#37474f';
      ctx.beginPath(); ctx.roundRect(bx + side * 20 - 9, by - 38, 18, 30, 7); ctx.fill();
    }
    if (sweeping) {
      ctx.fillStyle = '#0d2032'; ctx.font = 'bold 19px system-ui'; ctx.textAlign = 'center';
      ctx.fillText('SWEEP!', s.x, s.y - 86); ctx.textAlign = 'left';
    }
  }
}
function drawTitle() {
  ctx.fillStyle = 'rgba(6,18,30,.55)'; ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffd54f'; ctx.font = 'bold 64px Georgia, serif';
  ctx.fillText('GRANITE & ICE', W / 2, 300);
  ctx.fillStyle = '#e8f2f9'; ctx.font = '24px system-ui';
  ctx.fillText('Curling Club Championship — 4 ends, 8 stones a side, hammer rules', W / 2, 344);
  ctx.font = '19px system-ui'; ctx.fillStyle = '#bcd6ea';
  ctx.fillText('Aim with the mouse · hold to charge · release to deliver · sweep to carry it home', W / 2, 388);
  ctx.fillStyle = '#fff'; ctx.font = 'bold 26px system-ui';
  ctx.fillText('Click or press Space to take the ice', W / 2, 452);
  ctx.textAlign = 'left';
}
function drawMatchOver() {
  ctx.fillStyle = 'rgba(6,18,30,.62)'; ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  const won = score.red > score.blue, tied = score.red === score.blue;
  ctx.fillStyle = '#ffd54f'; ctx.font = 'bold 56px Georgia, serif';
  ctx.fillText(tied ? 'A DRAWN MATCH' : won ? 'CHAMPION! 🏆' : 'BLUE TAKES THE CUP', W / 2, 290);
  ctx.fillStyle = '#fff'; ctx.font = 'bold 40px system-ui';
  ctx.fillText(`You ${score.red} — ${score.blue} Blue AI`, W / 2, 352);
  ctx.font = '20px system-ui'; ctx.fillStyle = '#bcd6ea';
  endScores.forEach((s, i) => ctx.fillText(`End ${i + 1}:  ${s.red} – ${s.blue}`, W / 2, 402 + i * 30));
  ctx.fillStyle = '#fff'; ctx.font = 'bold 24px system-ui';
  ctx.fillText('Click or press Space for a rematch', W / 2, 560);
  ctx.textAlign = 'left';
}

// ---------- main loop ----------
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.033, (now - last) / 1000); last = now;
  if (phase === 'charge') {
    power += powerDir * dt * 0.85;
    if (power > 1) { power = 1; powerDir = -1; }
    if (power < 0) { power = 0; powerDir = 1; }
  }
  if (keys['arrowleft']) aimX = Math.max(SHEET.x + 30, aimX - 220 * dt);
  if (keys['arrowright']) aimX = Math.min(SHEET.x + SHEET.w - 30, aimX + 220 * dt);
  sweeping = phase === 'slide' && (keys['s'] || mouse.down || mouse.speed > 14);
  mouse.speed *= 0.8;
  if (phase === 'slide') {
    const moving = stepPhysics(dt);
    const fresh = stones.find(s => s.fresh && !s.dead);
    if (sweeping && fresh && fresh.team === 'red' && rnd() < 0.7)
      brushTrail.push({ x: fresh.x + (rnd() - 0.5) * 30, y: fresh.y - 32 - rnd() * 14, life: 1 });
    if (!moving) afterSlide();
  }
  if (phase === 'ai-wait') { aiTimer -= dt; if (aiTimer <= 0) aiShoot(); }
  if (phase === 'end-score') {
    scoreTimer -= dt;
    if (scoreTimer <= 0) { end++; startEnd(); }
  }
  for (const b of brushTrail) b.life -= dt * 0.25;
  brushTrail = brushTrail.filter(b => b.life > 0);
  shake *= 0.85;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#0a1622'; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.setTransform(scale, 0, 0, scale, ox + (rnd() - 0.5) * shake * scale, oy + (rnd() - 0.5) * shake * scale);
  drawSheet();
  // stone trails
  for (const s of stones) {
    if (s.dead || s.trail.length < 2) continue;
    ctx.strokeStyle = s.team === 'red' ? 'rgba(198,40,40,.35)' : 'rgba(21,101,192,.35)';
    ctx.lineWidth = 5; ctx.lineCap = 'round'; ctx.beginPath();
    ctx.moveTo(s.trail[0].x, s.trail[0].y);
    for (const p of s.trail) ctx.lineTo(p.x, p.y);
    ctx.stroke();
  }
  drawBrush();
  drawAim();
  for (const s of stones) if (!s.dead) stone(s.x, s.y, s.team);
  drawHUD();
  if (phase === 'title') drawTitle();
  if (phase === 'match-over') drawMatchOver();
  if (phase === 'end-score') {
    ctx.fillStyle = 'rgba(6,18,30,.45)'; ctx.fillRect(0, 0, W, H);
    ctx.textAlign = 'center'; ctx.fillStyle = '#ffd54f'; ctx.font = 'bold 44px Georgia, serif';
    ctx.fillText(message, W / 2, 400);
    ctx.fillStyle = '#fff'; ctx.font = 'bold 30px system-ui';
    ctx.fillText(`You ${score.red} — ${score.blue} Blue`, W / 2, 452);
    ctx.textAlign = 'left';
  }
  statusEl.textContent = message;
  requestAnimationFrame(frame);
}

// ---------- screenshot scenes (?shot=start|play|end) ----------
function shotScene(kind) {
  if (kind === 'start') { phase = 'title'; return; }
  score = { red: 3, blue: 2 }; end = 3; hammer = 'red';
  endScores = [{ red: 2, blue: 0 }, { red: 1, blue: 2 }];
  const placed = [
    ['red', CX - 8, HOUSE_Y + 6], ['blue', CX + 44, HOUSE_Y - 30],
    ['red', CX - 58, HOUSE_Y + 42], ['blue', CX + 12, HOUSE_Y + 74],
    ['red', CX - 20, 300], ['blue', CX + 66, 286],
  ];
  stones = placed.map(([team, x, y]) => ({ x, y, vx: 0, vy: 0, team, spin: 1, dead: false, fresh: false, trail: [] }));
  thrown = 6;
  if (kind === 'play') {
    const s = { x: CX - 26, y: 452, vx: 6, vy: -150, team: 'red', spin: 1, dead: false, fresh: true, trail: [] };
    for (let i = 0; i < 40; i++) s.trail.push({ x: CX - 6 - i * 0.5, y: 452 + i * 5.4 });
    stones.push(s);
    for (let i = 0; i < 26; i++) brushTrail.push({ x: s.x + (rnd() - 0.5) * 44, y: s.y - 26 - i * 3.4, life: 1 - i / 34 });
    phase = 'slide'; sweeping = true;
    message = 'Your draw is curling toward the button — sweep!';
    lastShotNote = 'You counting 1. Hammer stone still to come.';
  } else {
    endScores.push({ red: 0, blue: 0 }, { red: 0, blue: 0 });
    score = { red: 5, blue: 3 }; end = 4;
    phase = 'match-over';
  }
}
if (params.get('shot')) shotScene(params.get('shot'));
requestAnimationFrame(frame);

// Headless self-test hook: simulate a full end with scripted deliveries.
window.__curlingTest = () => {
  newMatch();
  let guard = 0;
  while (phase !== 'match-over' && guard++ < 20000) {
    if (phase === 'aim') { launch('red', CX + (rnd() - 0.5) * 60, 0.5 + rnd() * 0.2, 1); phase = 'slide'; }
    else if (phase === 'ai-wait') aiShoot();
    else if (phase === 'slide') { if (!stepPhysics(1 / 60)) afterSlide(); }
    else if (phase === 'end-score') { end++; startEnd(); }
    else break;
  }
  return { phase, score, endScores, stones: stones.filter(s => !s.dead).length };
};
