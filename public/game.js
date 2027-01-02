const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');

canvas.width = 960;
canvas.height = 540;

// ─── Constants ───────────────────────────────────────────────────────────────
const GRAVITY      = 0.55;
const JUMP_FORCE   = -13;
const BOUNCE_FORCE = -18;
const MOVE_SPEED   = 5.5;
const FRICTION     = 0.82;
const MAX_JUMPS    = 3;
const JUMP_BUFFER  = 6; // steps an early jump press is remembered (a tenth of a second)

// ─── Sprite ──────────────────────────────────────────────────────────────────
const avatar = new Image();
avatar.src = 'avatar.png';

// avatar.png is a grid of equal cells, built by tools/sprites/pack.py.
// In every cell the body is centred and the ground is the bottom edge.
const CELL_W = 160, CELL_H = 176, CELL_COLS = 4;
const SPRITE_SCALE = 0.49; // cell pixels to game pixels
const RUN_FRAMES = 8;
const RUN_TICKS  = 4;      // steps each run frame is shown
const FRAMES = { run: 0, jump_l: 8, jump: 9, jump_f: 10, land: 11 }; // cell numbers

// ─── Input ───────────────────────────────────────────────────────────────────
const keys = {};
document.addEventListener('keydown', e => { keys[e.code] = true; });
document.addEventListener('keyup',   e => { keys[e.code] = false; });

// ─── Touch support ──────────────────────────────────────────────────────────
const isTouchDevice = 'ontouchstart' in window || navigator.maxTouchPoints > 0;

function resizeCanvas() {
  const ratio = 960 / 540;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let w, h;
  if (vw / vh > ratio) {
    h = vh;
    w = h * ratio;
  } else {
    w = vw;
    h = w / ratio;
  }
  if (!isTouchDevice && w > canvas.width) { // never enlarge on desktop
    w = canvas.width;
    h = canvas.height;
  }
  canvas.style.width  = Math.floor(w) + 'px';
  canvas.style.height = Math.floor(h) + 'px';
}

resizeCanvas();
window.addEventListener('resize', resizeCanvas);

if (isTouchDevice) {
  // Prevent scrolling / pull-to-refresh on the canvas and controls
  document.addEventListener('touchmove', e => e.preventDefault(), { passive: false });

  const btnLeft  = document.getElementById('btnLeft');
  const btnRight = document.getElementById('btnRight');
  const btnJump  = document.getElementById('btnJump');

  function bindHold(btn, keyCode) {
    btn.addEventListener('touchstart', e => {
      e.preventDefault();
      keys[keyCode] = true;
      btn.classList.add('active');
    }, { passive: false });

    btn.addEventListener('touchend', e => {
      e.preventDefault();
      keys[keyCode] = false;
      btn.classList.remove('active');
    }, { passive: false });

    btn.addEventListener('touchcancel', e => {
      keys[keyCode] = false;
      btn.classList.remove('active');
    });
  }

  bindHold(btnLeft,  'ArrowLeft');
  bindHold(btnRight, 'ArrowRight');

  // Jump button: trigger jump on touchstart (like keydown with !e.repeat)
  btnJump.addEventListener('touchstart', e => {
    e.preventDefault();
    btnJump.classList.add('active');
    if (gameState.phase === 'playing' && !menuOpen) player.jump();
  }, { passive: false });

  btnJump.addEventListener('touchend', e => {
    e.preventDefault();
    btnJump.classList.remove('active');
  }, { passive: false });

  btnJump.addEventListener('touchcancel', () => {
    btnJump.classList.remove('active');
  });

  // Tap canvas to restart when on allDone screen
  canvas.addEventListener('touchstart', e => {
    if (gameState.phase === 'allDone') {
      e.preventDefault();
      gameState.lives = 3;
      loadLevel(0);
    }
  }, { passive: false });
}

// ─── Particles ───────────────────────────────────────────────────────────────
const particles = [];

function spawnParticles(x, y, color, count = 8) {
  for (let i = 0; i < count; i++) {
    const angle = Math.PI + (Math.random() - 0.5) * Math.PI;
    const speed = 1.5 + Math.random() * 3;
    particles.push({
      x, y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      life: 1,
      color,
    });
  }
}

function updateParticles() {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.x  += p.vx;
    p.y  += p.vy;
    p.vy += 0.12;
    p.life -= 0.04;
    if (p.life <= 0) particles.splice(i, 1);
  }
}

function drawParticles() {
  for (const p of particles) {
    ctx.globalAlpha = p.life;
    ctx.fillStyle = p.color;
    ctx.fillRect(p.x - camera.x - 3, p.y - camera.y - 3, 6, 6);
  }
  ctx.globalAlpha = 1;
}

// ─── Levels ──────────────────────────────────────────────────────────────────
// Platform types:
//   normal   – standard solid platform
//   moving   – slides back and forth (axis: 'x'|'y', range, speed, phase)
//   crumble  – shakes then falls after being stood on
//   bouncy   – launches player up hard
//
// Each level: { startX, startY, finishX, checkpoints[], platforms[], spikes[] }
// Checkpoints: { x, y } — pole drawn at (x, y); player respawns at (x+10, y-h)

const LEVELS = [
  // ── Level 1: Warmup sampler (3550px) ──────────────────────────────────────
  {
    startX: 60, startY: 380,
    finishX: 3550,
    checkpoints: [
      { x: 740,  y: 270 },  // high ledge before the first moving platform
      { x: 1540, y: 340 },  // rest ledge after S2 moving platforms
      { x: 2420, y: 320 },  // safe landing after S3 crumbles
    ],
    platforms: [
      // S1: Warmup (normal)
      { type: 'normal',  x: -100, y: 460, width: 210,  height: 20 },
      { type: 'normal',  x: 200,  y: 450, width: 430,  height: 20 },
      { type: 'normal',  x: 730,  y: 270, width: 100,  height: 20 },  // too high for one jump
      // S2: Moving platforms, the first over safe ground (too far from S1 for one jump)
      { type: 'normal',  x: 900,  y: 350, width: 350, height: 20 },
      { type: 'moving',  x: 1030, y: 270, width: 90,  height: 20, axis: 'x', range: 30,  speed: 1.4, phase: 0 },
      { type: 'moving',  x: 1110, y: 210, width: 90,  height: 20, axis: 'y', range: 70,  speed: 2.0, phase: 1 },
      { type: 'moving',  x: 1290, y: 270, width: 100, height: 20, axis: 'x', range: 110, speed: 1.8, phase: 2 },
      { type: 'normal',  x: 1470, y: 340, width: 420, height: 20 },
      // S3: Crumbling platforms, the first over the rest ledge
      { type: 'crumble', x: 1700, y: 290, width: 100, height: 20 },
      { type: 'crumble', x: 1870, y: 240, width: 90,  height: 20 },
      { type: 'crumble', x: 2030, y: 190, width: 80,  height: 20 },
      { type: 'crumble', x: 2180, y: 250, width: 90,  height: 20 },
      { type: 'normal',  x: 2340, y: 320, width: 260, height: 20 },
      // S4: Bouncy over safe ground
      { type: 'normal',  x: 2570, y: 380, width: 100, height: 20 },
      { type: 'normal',  x: 2620, y: 500, width: 340, height: 20 },
      { type: 'bouncy',  x: 2740, y: 400, width: 90,  height: 20 },
      { type: 'normal',  x: 2920, y: 170, width: 130, height: 20 },
      // S5: Mix finale
      { type: 'moving',  x: 3120, y: 230, width: 90,  height: 20, axis: 'x', range: 90,  speed: 2.5, phase: 0.5 },
      { type: 'crumble', x: 3280, y: 170, width: 80,  height: 20 },
      { type: 'moving',  x: 3420, y: 200, width: 100, height: 20, axis: 'y', range: 55,  speed: 2.8, phase: 1.5 },
      // Finish
      { type: 'normal',  x: 3550, y: 260, width: 300, height: 20, isFinish: true },
    ],
    spikes: [
      { x: 395,  y: 433, width: 42,  height: 17 },
      { x: 1963, y: 218, width: 63,  height: 22 },
      { x: 2113, y: 168, width: 63,  height: 22 },
      { x: 3363, y: 175, width: 53,  height: 20 },
    ],
  },

  // ── Level 2: Moving focus (~4600px) ───────────────────────────────────────
  {
    startX: 60, startY: 400,
    finishX: 4600,
    checkpoints: [
      { x: 1660, y: 320 },  // rest ledge after S2 moving cluster
      { x: 3370, y: 175 },  // high platform after bouncy
    ],
    platforms: [
      // S1: Intro
      { type: 'normal',  x: -100, y: 440, width: 300, height: 20 },
      { type: 'normal',  x: 280,  y: 390, width: 120, height: 20 },
      { type: 'moving',  x: 500,  y: 350, width: 100, height: 20, axis: 'x', range: 90,  speed: 1.6, phase: 0 },
      { type: 'normal',  x: 700,  y: 300, width: 130, height: 20 },
      // S2: Moving cluster (faster than L1)
      { type: 'moving',  x: 920,  y: 280, width: 90,  height: 20, axis: 'x', range: 130, speed: 2.1, phase: 0 },
      { type: 'moving',  x: 1110, y: 240, width: 90,  height: 20, axis: 'y', range: 85,  speed: 2.3, phase: 1 },
      { type: 'moving',  x: 1300, y: 260, width: 90,  height: 20, axis: 'x', range: 115, speed: 1.9, phase: 2 },
      { type: 'moving',  x: 1490, y: 295, width: 85,  height: 20, axis: 'y', range: 95,  speed: 2.6, phase: 0.5 },
      { type: 'normal',  x: 1660, y: 320, width: 250, height: 20 },  // CP1 ledge
      // S3: Crumble + moving interleaved
      { type: 'crumble', x: 1900, y: 280, width: 90,  height: 20 },
      { type: 'moving',  x: 2060, y: 250, width: 85,  height: 20, axis: 'x', range: 100, speed: 2.0, phase: 0 },
      { type: 'crumble', x: 2245, y: 220, width: 85,  height: 20 },
      { type: 'moving',  x: 2410, y: 195, width: 85,  height: 20, axis: 'y', range: 65,  speed: 2.6, phase: 1 },
      { type: 'normal',  x: 2580, y: 260, width: 140, height: 20 },
      // S4: Wide gaps + bouncy launch
      { type: 'moving',  x: 2810, y: 300, width: 85,  height: 20, axis: 'x', range: 145, speed: 2.3, phase: 0 },
      { type: 'moving',  x: 3020, y: 255, width: 85,  height: 20, axis: 'y', range: 90,  speed: 2.9, phase: 0.5 },
      { type: 'bouncy',  x: 3200, y: 370, width: 85,  height: 20 },
      { type: 'normal',  x: 3370, y: 175, width: 230, height: 20 },  // CP2 high ledge
      // S5: Fast moving finale
      { type: 'moving',  x: 3590, y: 210, width: 75,  height: 20, axis: 'x', range: 125, speed: 3.1, phase: 0 },
      { type: 'crumble', x: 3800, y: 180, width: 75,  height: 20 },
      { type: 'moving',  x: 3950, y: 195, width: 75,  height: 20, axis: 'y', range: 70,  speed: 3.1, phase: 1 },
      { type: 'crumble', x: 4120, y: 160, width: 70,  height: 20 },
      { type: 'moving',  x: 4275, y: 185, width: 80,  height: 20, axis: 'x', range: 100, speed: 2.9, phase: 2 },
      { type: 'normal',  x: 4460, y: 255, width: 160, height: 20 },
      // Finish
      { type: 'normal',  x: 4600, y: 270, width: 300, height: 20, isFinish: true },
    ],
    spikes: [
      { x: 404,  y: 378, width: 92,  height: 22 },
      { x: 610,  y: 340, width: 86,  height: 22 },
      { x: 835,  y: 288, width: 81,  height: 22 },
      { x: 1993, y: 258, width: 63,  height: 22 },
      { x: 2148, y: 228, width: 93,  height: 22 },
      { x: 2330, y: 198, width: 75,  height: 22 },
      { x: 2724, y: 248, width: 81,  height: 22 },
      { x: 2909, y: 278, width: 107, height: 27 },
      { x: 3108, y: 333, width: 87,  height: 37 },
      { x: 3883, y: 163, width: 63,  height: 22 },
      { x: 4033, y: 163, width: 83,  height: 22 },
      { x: 4203, y: 143, width: 68,  height: 22 },
      { x: 4600, y: 253, width: 65,  height: 17 },
    ],
  },

  // ── Level 3: Crumble gauntlet (~5800px) ───────────────────────────────────
  {
    startX: 60, startY: 400,
    finishX: 5800,
    checkpoints: [
      { x: 1740, y: 290 },  // safe ledge after first crumble chains
      { x: 4030, y: 255 },  // safe ledge mid-level
    ],
    platforms: [
      // S1: Quick warmup into crumbles
      { type: 'normal',  x: -100, y: 440, width: 280, height: 20 },
      { type: 'normal',  x: 260,  y: 400, width: 110, height: 20 },
      { type: 'crumble', x: 450,  y: 360, width: 90,  height: 20 },
      { type: 'crumble', x: 610,  y: 320, width: 85,  height: 20 },
      { type: 'normal',  x: 775,  y: 270, width: 120, height: 20 },
      // S2: Long crumble chain
      { type: 'crumble', x: 975,  y: 270, width: 80,  height: 20 },
      { type: 'crumble', x: 1125, y: 240, width: 80,  height: 20 },
      { type: 'crumble', x: 1275, y: 210, width: 80,  height: 20 },
      { type: 'crumble', x: 1425, y: 240, width: 80,  height: 20 },
      { type: 'crumble', x: 1575, y: 270, width: 80,  height: 20 },
      { type: 'normal',  x: 1740, y: 290, width: 240, height: 20 },  // CP1 rest
      // S3: Crumbling climb (each ledge too high for one jump), over the spike wall, then steps down
      { type: 'crumble', x: 2000, y: 110, width: 90,  height: 20 },
      { type: 'crumble', x: 2130, y: -70, width: 90,  height: 20 },
      { type: 'crumble', x: 2050, y: -250, width: 100, height: 20 },
      { type: 'normal',  x: 2390, y: -75, width: 200, height: 20 },
      { type: 'normal',  x: 2650, y: 105, width: 140, height: 20 },
      { type: 'normal',  x: 2850, y: 285, width: 140, height: 20 },
      // S4: Dense crumble with bouncy
      { type: 'crumble', x: 3070, y: 265, width: 80,  height: 20 },
      { type: 'crumble', x: 3220, y: 235, width: 80,  height: 20 },
      { type: 'bouncy',  x: 3370, y: 370, width: 85,  height: 20 },
      { type: 'normal',  x: 3530, y: 165, width: 125, height: 20 },
      { type: 'crumble', x: 3735, y: 175, width: 80,  height: 20 },
      { type: 'crumble', x: 3885, y: 200, width: 80,  height: 20 },
      { type: 'normal',  x: 4030, y: 255, width: 250, height: 20 },  // CP2
      // S5: Crumble gauntlet finale
      { type: 'crumble', x: 4270, y: 245, width: 75,  height: 20 },
      { type: 'crumble', x: 4415, y: 215, width: 75,  height: 20 },
      { type: 'crumble', x: 4560, y: 185, width: 75,  height: 20 },
      { type: 'moving',  x: 4715, y: 205, width: 80,  height: 20, axis: 'x', range: 120, speed: 2.9, phase: 0 },
      { type: 'crumble', x: 4905, y: 185, width: 75,  height: 20 },
      { type: 'crumble', x: 5050, y: 215, width: 75,  height: 20 },
      { type: 'moving',  x: 5205, y: 235, width: 80,  height: 20, axis: 'y', range: 80,  speed: 3.1, phase: 1 },
      { type: 'crumble', x: 5375, y: 205, width: 75,  height: 20 },
      { type: 'normal',  x: 5540, y: 260, width: 150, height: 20 },
      // Finish
      { type: 'normal',  x: 5800, y: 270, width: 300, height: 20, isFinish: true },
    ],
    spikes: [
      { x: 374,  y: 388, width: 72,  height: 22 },
      { x: 544,  y: 348, width: 62,  height: 22 },
      { x: 699,  y: 308, width: 72,  height: 22 },
      { x: 899,  y: 258, width: 72,  height: 22 },
      { x: 1058, y: 228, width: 63,  height: 22 },
      { x: 1208, y: 198, width: 63,  height: 22 },
      { x: 1358, y: 218, width: 63,  height: 22 },
      { x: 1508, y: 248, width: 63,  height: 22 },
      // Wall beside the climb: its top is out of reach of three jumps from the first ledge,
      // and it is too far to run through while safe after a respawn
      ...Array.from({ length: 28 }, (_, i) => ({ x: 2285, y: -335 + i * 37, width: 42, height: 37 })),
      { x: 3000, y: 243, width: 66,  height: 27 },
      { x: 3155, y: 213, width: 61,  height: 27 },
      { x: 3530, y: 148, width: 65,  height: 17 },
      { x: 3659, y: 148, width: 72,  height: 27 },
      { x: 3818, y: 178, width: 63,  height: 27 },
      { x: 4348, y: 193, width: 63,  height: 27 },
      { x: 4493, y: 163, width: 63,  height: 27 },
      { x: 4638, y: 163, width: 73,  height: 27 },
      { x: 4828, y: 163, width: 73,  height: 27 },
      { x: 4983, y: 193, width: 63,  height: 27 },
      { x: 5128, y: 193, width: 73,  height: 27 },
      { x: 5293, y: 183, width: 78,  height: 27 },
      { x: 5463, y: 183, width: 73,  height: 27 },
      { x: 5800, y: 253, width: 65,  height: 17 },
    ],
  },

  // ── Level 4: Mixed chaos (~7000px) ────────────────────────────────────────
  {
    startX: 60, startY: 400,
    finishX: 7000,
    checkpoints: [
      { x: 2150, y: 290 },  // after S2 moving gauntlet
      { x: 4990, y: 265 },  // safe ledge mid-level
    ],
    platforms: [
      // S1: Immediate challenge
      { type: 'normal',  x: -100, y: 440, width: 270, height: 20 },
      { type: 'moving',  x: 255,  y: 400, width: 90,  height: 20, axis: 'x', range: 80,  speed: 2.1, phase: 0 },
      { type: 'crumble', x: 435,  y: 360, width: 85,  height: 20 },
      { type: 'moving',  x: 600,  y: 305, width: 85,  height: 20, axis: 'y', range: 75,  speed: 2.4, phase: 0.5 },
      { type: 'normal',  x: 770,  y: 265, width: 125, height: 20 },
      // S2: Moving gauntlet
      { type: 'moving',  x: 975,  y: 265, width: 85,  height: 20, axis: 'x', range: 130, speed: 2.5, phase: 0 },
      { type: 'moving',  x: 1165, y: 225, width: 85,  height: 20, axis: 'y', range: 85,  speed: 2.9, phase: 1 },
      { type: 'moving',  x: 1355, y: 245, width: 85,  height: 20, axis: 'x', range: 120, speed: 2.3, phase: 2 },
      { type: 'moving',  x: 1545, y: 205, width: 85,  height: 20, axis: 'y', range: 95,  speed: 3.1, phase: 0.5 },
      { type: 'bouncy',  x: 1730, y: 375, width: 85,  height: 20 },
      { type: 'normal',  x: 1910, y: 165, width: 130, height: 20 },
      { type: 'normal',  x: 2120, y: 290, width: 250, height: 20 },  // CP1
      // S3: Crumble chains
      { type: 'crumble', x: 2360, y: 270, width: 80,  height: 20 },
      { type: 'crumble', x: 2510, y: 240, width: 80,  height: 20 },
      { type: 'crumble', x: 2660, y: 210, width: 80,  height: 20 },
      { type: 'moving',  x: 2820, y: 230, width: 85,  height: 20, axis: 'x', range: 105, speed: 2.6, phase: 0 },
      { type: 'crumble', x: 3005, y: 200, width: 80,  height: 20 },
      { type: 'crumble', x: 3155, y: 230, width: 80,  height: 20 },
      { type: 'normal',  x: 3325, y: 280, width: 135, height: 20 },
      // S4: All types mixed
      { type: 'moving',  x: 3540, y: 270, width: 80,  height: 20, axis: 'x', range: 120, speed: 2.9, phase: 0 },
      { type: 'crumble', x: 3730, y: 240, width: 75,  height: 20 },
      { type: 'moving',  x: 3885, y: 200, width: 80,  height: 20, axis: 'y', range: 80,  speed: 3.1, phase: 1 },
      { type: 'bouncy',  x: 4070, y: 375, width: 85,  height: 20 },
      { type: 'crumble', x: 4250, y: 165, width: 75,  height: 20 },
      { type: 'moving',  x: 4405, y: 190, width: 80,  height: 20, axis: 'x', range: 110, speed: 3.3, phase: 0.5 },
      { type: 'normal',  x: 4600, y: 260, width: 155, height: 20 },
      { type: 'crumble', x: 4840, y: 260, width: 75,  height: 20 },
      { type: 'normal',  x: 4990, y: 265, width: 255, height: 20 },  // CP2
      // S5: Final sprint
      { type: 'moving',  x: 5230, y: 260, width: 80,  height: 20, axis: 'x', range: 130, speed: 3.1, phase: 0 },
      { type: 'crumble', x: 5425, y: 230, width: 75,  height: 20 },
      { type: 'moving',  x: 5575, y: 200, width: 80,  height: 20, axis: 'y', range: 80,  speed: 3.3, phase: 1 },
      { type: 'crumble', x: 5745, y: 220, width: 75,  height: 20 },
      { type: 'moving',  x: 5905, y: 240, width: 80,  height: 20, axis: 'x', range: 120, speed: 2.9, phase: 2 },
      { type: 'crumble', x: 6095, y: 210, width: 75,  height: 20 },
      { type: 'moving',  x: 6250, y: 230, width: 80,  height: 20, axis: 'y', range: 75,  speed: 3.5, phase: 0.5 },
      { type: 'normal',  x: 6430, y: 275, width: 130, height: 20 },
      { type: 'crumble', x: 6640, y: 245, width: 75,  height: 20 },
      { type: 'normal',  x: 6795, y: 265, width: 150, height: 20 },
      // Finish
      { type: 'normal',  x: 7000, y: 275, width: 300, height: 20, isFinish: true },
    ],
    spikes: [
      { x: 350,  y: 388, width: 81,  height: 27 },
      { x: 525,  y: 340, width: 71,  height: 25 },
      { x: 690,  y: 283, width: 76,  height: 27 },
      { x: 900,  y: 253, width: 71,  height: 22 },
      { x: 1055, y: 243, width: 106, height: 22 },
      { x: 1245, y: 223, width: 106, height: 22 },
      { x: 1440, y: 183, width: 101, height: 27 },
      { x: 1633, y: 343, width: 93,  height: 37 },
      { x: 1910, y: 148, width: 65,  height: 17 },
      { x: 2420, y: 218, width: 86,  height: 27 },
      { x: 2570, y: 188, width: 86,  height: 27 },
      { x: 2740, y: 208, width: 76,  height: 27 },
      { x: 2910, y: 178, width: 91,  height: 27 },
      { x: 3090, y: 208, width: 61,  height: 27 },
      { x: 3240, y: 208, width: 81,  height: 27 },
      { x: 3462, y: 248, width: 74,  height: 32 },
      { x: 3655, y: 218, width: 71,  height: 27 },
      { x: 3810, y: 178, width: 71,  height: 27 },
      { x: 3993, y: 343, width: 73,  height: 37 },
      { x: 4170, y: 143, width: 76,  height: 27 },
      { x: 4330, y: 168, width: 71,  height: 27 },
      { x: 4520, y: 238, width: 76,  height: 27 },
      { x: 4760, y: 238, width: 76,  height: 27 },
      { x: 5348, y: 208, width: 73,  height: 27 },
      { x: 5498, y: 178, width: 73,  height: 27 },
      { x: 5668, y: 198, width: 73,  height: 27 },
      { x: 5828, y: 218, width: 73,  height: 27 },
      { x: 6018, y: 188, width: 73,  height: 27 },
      { x: 6173, y: 208, width: 73,  height: 27 },
      { x: 6353, y: 253, width: 73,  height: 27 },
      { x: 6563, y: 223, width: 73,  height: 27 },
      { x: 6718, y: 243, width: 73,  height: 27 },
      { x: 7000, y: 258, width: 65,  height: 17 },
    ],
  },
];

// ─── Active level state ───────────────────────────────────────────────────────
let platforms   = [];
let spikes      = [];
let checkpoints = [];
let FINISH_X    = 0;
let gameTime    = 0; // simulated seconds; drives moving platforms, never the wall clock

const gameState = {
  level:      0,
  lives:      3,
  checkpoint: -1,        // index into checkpoints[] (-1 = none reached yet)
  phase:      'playing', // 'playing' | 'dying' | 'levelComplete' | 'allDone'
  phaseTimer: 0,
  cpFlash:    0,         // countdown frames for "Checkpoint!" flash text
  runStarted: false,     // the clock starts on the first move or jump
  runSteps:   0,         // steps played since then
  runResult:  '',        // shown under the time once the level is finished
};

// ─── Saved progress ───────────────────────────────────────────────────────────
// One number is saved: the furthest level reached, counting from 1.
const PROGRESS_KEY = 'parkour.furthestLevel';

const progress = {
  furthest: 0, // index into LEVELS; still works for this visit if storage is blocked

  load() {
    try {
      const saved = Number(localStorage.getItem(PROGRESS_KEY));
      if (Number.isInteger(saved) && saved >= 1 && saved <= LEVELS.length) {
        this.furthest = Math.max(this.furthest, saved - 1);
      }
    } catch { /* storage blocked */ }
  },

  unlock(index) {
    this.load(); // another tab may have got further
    if (index <= this.furthest || index >= LEVELS.length) return;
    this.furthest = index;
    try { localStorage.setItem(PROGRESS_KEY, index + 1); } catch { /* storage blocked */ }
  },
};

// ─── Best times ───────────────────────────────────────────────────────────────
// Saved as a list, one per level, in tenths of a second: the same precision as on screen.
const BEST_TIMES_KEY = 'parkour.bestTimes';

const toTenths   = steps => Math.round(steps / 6);
const formatTime = tenths => (tenths / 10).toFixed(1);

const bestTimes = {
  tenths: [], // by index into LEVELS; still works for this visit if storage is blocked

  load() {
    try {
      const saved = JSON.parse(localStorage.getItem(BEST_TIMES_KEY)) ?? [];
      for (let i = 0; i < LEVELS.length; i++) {
        const time = saved[i];
        if (Number.isInteger(time) && time > 0 && !(this.tenths[i] <= time)) this.tenths[i] = time;
      }
    } catch { /* storage blocked, or not a list */ }
  },

  // Keeps the time if it is the fastest, and returns the text to show with it
  record(index, time) {
    this.load(); // another tab may have a faster time
    const best = this.tenths[index];
    if (best <= time) return `Best ${formatTime(best)}`;
    this.tenths[index] = time;
    try { localStorage.setItem(BEST_TIMES_KEY, JSON.stringify(this.tenths)); } catch { /* storage blocked */ }
    return best === undefined ? 'First finish' : 'New best!';
  },
};

function loadLevel(index) {
  const levelChanged   = index !== gameState.level;
  gameState.level      = index;
  gameState.checkpoint = -1;
  gameState.phase      = 'playing';
  gameState.phaseTimer = 0;
  gameState.cpFlash    = 0;
  gameState.runStarted = false;
  gameState.runSteps   = 0;
  gameState.runResult  = '';
  gameTime             = 0; // moving platforms start in the same places every time
  if (levelChanged) music.select(index); // retrying a level leaves the music alone

  const lvl = LEVELS[index];
  FINISH_X = lvl.finishX;

  // Deep-copy so crumble/moving state never bleeds between resets
  platforms   = lvl.platforms.map(p => ({ ...p }));
  spikes      = lvl.spikes.map(s => ({ ...s }));
  checkpoints = lvl.checkpoints.map(cp => ({ ...cp, reached: false }));

  // Init platform state
  for (const p of platforms) {
    if (p.type === 'moving') {
      p.ox = p.x;
      p.oy = p.y;
      p.dx = 0;
      p.dy = 0;
      placeMovingPlatform(p);
    }
    if (p.type === 'crumble') {
      p.crumbleState = 'solid';
      p.crumbleTimer = 0;
      p.fallVy       = 0;
      p._origY       = p.y;
    }
  }

  // Reset player to level start
  player.x         = lvl.startX;
  player.y         = lvl.startY;
  player.vx        = 0;
  player.vy        = 0;
  player.jumpsLeft = MAX_JUMPS;
  player.jumpBuffer = 0;
  player.onGround  = false;
  player.finished  = false;
  player.runTimer  = 0;
  camera.x         = 0;
  camera.y         = lvl.startY - canvas.height * 0.55;
  camera.lookY     = 0;
  particles.length = 0;
}

// ─── Platform logic ───────────────────────────────────────────────────────────
function placeMovingPlatform(p) {
  const offset = Math.sin(gameTime * p.speed + p.phase) * p.range;
  if (p.axis === 'x') p.x = p.ox + offset;
  else                p.y = p.oy + offset;
}

function updatePlatforms() {
  for (const p of platforms) {
    if (p.type === 'moving') {
      const prevX = p.x;
      const prevY = p.y;
      placeMovingPlatform(p);
      p.dx = p.x - prevX;
      p.dy = p.y - prevY;
    }

    if (p.type === 'crumble') {
      if (p.crumbleState === 'shaking') {
        p.crumbleTimer--;
        if (p.crumbleTimer <= 0) {
          p.crumbleState = 'falling';
          p.fallVy = 0;
        }
      }
      if (p.crumbleState === 'falling') {
        p.fallVy += 0.6;
        p.y += p.fallVy;
      }
    }
  }
}

// ─── Camera ──────────────────────────────────────────────────────────────────
const camera = { x: 0, y: 0, lookY: 0 }; // lookY: how far the view leads the player up or down

function updateCamera() {
  const targetX = player.x - canvas.width * 0.35;
  camera.x += (targetX - camera.x) * 0.1;
  if (camera.x < -80) camera.x = -80;

  // Vertical: keep player at ~55% down; the camera leads jumps and falls.
  // The lead is eased because vy drops to 0 in one step on landing, which would jolt the view.
  camera.lookY += (player.vy * 4 - camera.lookY) * 0.2;
  const targetY = player.y + camera.lookY - canvas.height * 0.55;
  camera.y += (targetY - camera.y) * 0.12;
}

// ─── Player ──────────────────────────────────────────────────────────────────
const player = {
  x: 60,
  y: 380,
  width:  28,
  height: 36,
  vx: 0,
  vy: 0,
  jumpsLeft: MAX_JUMPS,
  jumpBuffer: 0, // steps left for an early press to count on landing
  onGround: false,
  facingRight: true,
  finished: false,
  invincible: 0,
  runTimer: 0, // steps into the run cycle

  jump() {
    gameState.runStarted = true;
    if (this.jumpsLeft <= 0) {
      this.jumpBuffer = JUMP_BUFFER;
      return;
    }
    const isAirJump = !this.onGround;
    this.vy = JUMP_FORCE;
    this.jumpsLeft--;
    const color = isAirJump ? '#f59e0b' : '#818cf8';
    spawnParticles(this.x + this.width / 2, this.y + this.height, color);
  },

  update() {
    if (this.finished) return;

    // Horizontal input
    const left  = keys['ArrowLeft']  || keys['KeyA'];
    const right = keys['ArrowRight'] || keys['KeyD'];
    if (left)  { this.vx = -MOVE_SPEED; this.facingRight = false; }
    if (right) { this.vx =  MOVE_SPEED; this.facingRight = true;  }
    if (!left && !right) { this.vx *= FRICTION; }

    if (left || right) gameState.runStarted = true;
    if (gameState.runStarted) gameState.runSteps++;

    // Advance the run cycle while moving on the ground; start it over after standing still
    if (Math.abs(this.vx) <= 1) this.runTimer = 0;
    else if (this.onGround) this.runTimer = (this.runTimer + 1) % (RUN_FRAMES * RUN_TICKS);

    // Ride along with the moving platform underfoot, which has already moved this step
    if (this.onGround) {
      const ride = platforms.find(p => p.type === 'moving'
        && Math.abs(this.y + this.height - (p.y - p.dy)) < 0.01
        && this.x + this.width > p.x - p.dx && this.x < p.x - p.dx + p.width);
      if (ride) { this.x += ride.dx; this.y += ride.dy; }
    }

    // Gravity
    this.vy += GRAVITY;

    // Apply velocity
    this.x += this.vx;
    this.y += this.vy;

    // Platform collision
    this.onGround = false;
    for (const p of platforms) {
      if (p.type === 'crumble' && p.crumbleState === 'falling') continue;

      const prevBottom = this.y + this.height - this.vy;
      const overlapX   = this.x + this.width > p.x && this.x < p.x + p.width;

      // A rising platform can pass the player's feet within one step, so also
      // compare against where its top was before it moved.
      const prevTop    = Math.max(p.y, p.y - (p.dy || 0));

      if (overlapX && prevBottom <= prevTop + 2 && this.y + this.height >= p.y) {
        this.y = p.y - this.height;
        this.onGround = true;

        if (p.type === 'bouncy') {
          this.vy = BOUNCE_FORCE;
          spawnParticles(this.x + this.width / 2, this.y + this.height, '#10b981', 12);
        } else {
          this.vy = 0;
          this.jumpsLeft = MAX_JUMPS;
        }

        if (p.type === 'crumble' && p.crumbleState === 'solid') {
          p.crumbleState = 'shaking';
          p.crumbleTimer = 45; // ~0.75s at 60fps
        }
      }
    }

    // Checkpoint detection
    for (let i = 0; i < checkpoints.length; i++) {
      const cp = checkpoints[i];
      // Feet must be at or above the flag's base, so falling past does not count
      if (!cp.reached && this.x + this.width >= cp.x && this.y + this.height <= cp.y + 2) {
        cp.reached = true;
        gameState.checkpoint = i;
        gameState.cpFlash    = 90;
        spawnParticles(cp.x, cp.y, '#fbbf24', 20);
      }
    }

    // Tick down invulnerability
    if (this.invincible > 0) this.invincible--;

    // Spike collision → death (skip while invincible)
    if (this.invincible <= 0) {
      for (const s of spikes) {
        if (
          this.x + this.width  > s.x &&
          this.x               < s.x + s.width &&
          this.y + this.height > s.y &&
          this.y               < s.y + s.height
        ) {
          startDeath();
          return;
        }
      }
    }

    // Fell off the world → death
    if (this.y > canvas.height + 150) {
      startDeath();
      return;
    }

    // Reached finish
    const finish = platforms.find(p => p.isFinish);
    if (this.x >= FINISH_X + 50 && this.y + this.height <= finish.y + 2 && !this.finished) {
      this.finished        = true;
      gameState.phase      = 'levelComplete';
      gameState.phaseTimer = 120; // 2 seconds at 60fps
      progress.unlock(gameState.level + 1); // now, in case the tab is closed on the next screen
      gameState.runResult  = bestTimes.record(gameState.level, toTenths(gameState.runSteps));
      return;
    }

    // A jump pressed just before landing happens now
    if (this.jumpBuffer > 0) {
      if (this.jumpsLeft > 0) {
        this.jumpBuffer = 0;
        this.jump();
      } else {
        this.jumpBuffer--;
      }
    }
  },

  draw() {
    // Not rounded: platforms are not either, and a mismatch makes the feet jitter on them
    const px = this.x - camera.x;
    const py = this.y - camera.y;
    const w  = this.width;
    const h  = this.height;

    // Choose pose
    let frame;
    if (!this.onGround) {
      if (this.vy < -5)      frame = FRAMES.jump_l; // rising strongly → launch
      else if (this.vy < 5)  frame = FRAMES.jump;   // wide apex window
      else                   frame = FRAMES.jump_f;  // clearly falling
    } else if (Math.abs(this.vx) > 1) {
      frame = FRAMES.run + Math.floor(this.runTimer / RUN_TICKS);
    } else {
      frame = FRAMES.land;
    }

    const sx = frame % CELL_COLS * CELL_W;
    const sy = Math.floor(frame / CELL_COLS) * CELL_H;
    const drawW = CELL_W * SPRITE_SCALE;
    const drawH = CELL_H * SPRITE_SCALE;
    // Bottom-align to player feet, horizontally centered on collision box
    const drawX = px + (w - drawW) / 2;
    const drawY = py + h - drawH;

    // Flash while invincible (blink every 6 frames), but always show where you died
    if (gameState.phase !== 'dying' && this.invincible > 0 && Math.floor(this.invincible / 6) % 2 === 0) return;

    if (avatar.complete && avatar.naturalWidth > 0) { // complete is also true for a broken image
      ctx.save();
      if (!this.facingRight) {
        ctx.translate(drawX + drawW / 2, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(avatar, sx, sy, CELL_W, CELL_H, -drawW / 2, drawY, drawW, drawH);
      } else {
        ctx.drawImage(avatar, sx, sy, CELL_W, CELL_H, drawX, drawY, drawW, drawH);
      }
      ctx.restore();
    }

    // Jump dots – anchored to the tallest frame's visual top so position never shifts between states
    const dotSpacing = 11;
    const startDotX  = px + w / 2 - (MAX_JUMPS * dotSpacing) / 2 + 2;
    const spriteTopY = py + h - Math.round(h * 2.2); // just above the tallest pose
    const dotY       = spriteTopY - 10;
    for (let i = 0; i < MAX_JUMPS; i++) {
      ctx.fillStyle = i < this.jumpsLeft ? '#f59e0b' : '#374151';
      ctx.beginPath();
      ctx.arc(startDotX + i * dotSpacing, dotY, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};

// ─── Death & respawn ──────────────────────────────────────────────────────────
// Freeze the level briefly so the player sees the hit; handleDeath() runs when the pause ends.
function startDeath() {
  spawnParticles(player.x + player.width / 2, player.y + player.height / 2, '#ef4444', 14);
  gameState.phase      = 'dying';
  gameState.phaseTimer = gameState.lives <= 1 ? 90 : 30;
}

function handleDeath() {
  gameState.lives--;

  if (gameState.lives <= 0) {
    // Game over → same level from the beginning
    gameState.lives = 3;
    loadLevel(gameState.level);
  } else if (gameState.checkpoint >= 0) {
    // Respawn at last reached checkpoint
    respawnAtCheckpoint();
  } else {
    // No checkpoint yet → back to level start
    loadLevel(gameState.level);
  }
}

function respawnAtCheckpoint() {
  const cp = checkpoints[gameState.checkpoint];
  player.x         = cp.x + 10;
  player.y         = cp.y - player.height;
  player.vx        = 0;
  player.vy        = 0;
  player.jumpsLeft  = MAX_JUMPS;
  player.jumpBuffer = 0;
  player.onGround   = false;
  player.finished   = false;
  player.invincible = 90;  // ~1.5s grace period after respawn
  camera.x          = player.x - canvas.width * 0.35;
  camera.y          = player.y - canvas.height * 0.55;
  camera.lookY      = 0;
  particles.length = 0;

  // Bring back every crumbled platform, so each retry is the same
  for (const p of platforms) {
    if (p.type === 'crumble') {
      p.crumbleState = 'solid';
      p.crumbleTimer = 0;
      p.fallVy       = 0;
      p.y            = p._origY;
    }
  }
}

// ─── Level menu ───────────────────────────────────────────────────────────────
const levelMenu    = document.getElementById('levelMenu');
const levelBtns    = [...document.querySelectorAll('.level-btn')];
const closeMenuBtn = document.getElementById('closeMenuBtn');
let menuOpen = false; // while true, step() does nothing

function releaseKeys() {
  for (const code in keys) keys[code] = false;
}

function openMenu(selected = closeMenuBtn) {
  menuOpen = true;
  player.jumpBuffer = 0;
  releaseKeys();
  levelBtns.forEach((btn, i) => {
    const best = bestTimes.tenths[i];
    btn.disabled = i > progress.furthest;
    btn.querySelector('.best-time').textContent = best ? `Best ${formatTime(best)}` : '';
  });
  levelMenu.hidden = false;
  selected.focus();
}

function closeMenu() {
  menuOpen = false;
  releaseKeys();
  document.activeElement?.blur(); // or the next Space jump would press the button again
  levelMenu.hidden = true;
}

function startLevel(index) {
  closeMenu();
  gameState.lives   = 3;
  player.invincible = 0;
  loadLevel(index);
}

window.addEventListener('blur', releaseKeys); // or a held key sticks when you switch windows

// Keep the selection inside the menu, even when a locked level is clicked
levelMenu.addEventListener('focusout', e => {
  setTimeout(() => {
    if (menuOpen && !levelMenu.contains(document.activeElement)) e.target.focus();
  });
});

levelBtns.forEach((btn, i) => btn.addEventListener('click', () => startLevel(i)));
closeMenuBtn.addEventListener('click', closeMenu);
document.getElementById('levelsBtn').addEventListener('click', () => openMenu());
// Clicking beside the buttons must not lose the selection
levelMenu.addEventListener('mousedown', e => e.preventDefault());

// ─── Input ───────────────────────────────────────────────────────────────────
document.addEventListener('keydown', e => {
  if ((e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'KeyW') && !e.repeat) {
    if (gameState.phase === 'playing' && !menuOpen) player.jump();
  }
  if (e.code === 'KeyL' && !e.repeat && !e.metaKey && !e.ctrlKey) {
    if (menuOpen) closeMenu();
    else openMenu();
  }
  if (e.code === 'KeyR' && !menuOpen) {
    gameState.lives = 3;
    loadLevel(gameState.phase === 'allDone' ? 0 : gameState.level);
  }
  if (e.code === 'KeyM') music.toggle();
  if (e.code === 'KeyN') music.nextTrack();
});

// ─── Background ──────────────────────────────────────────────────────────────
const starLayers = [
  { stars: Array.from({ length: 60 }, () => ({ x: Math.random() * 4000, y: Math.random() * 540 })), speed: 0.02, size: 1   },
  { stars: Array.from({ length: 30 }, () => ({ x: Math.random() * 4000, y: Math.random() * 400 })), speed: 0.04, size: 1.5 },
];

// The city is painted once into wide strips that repeat sideways. Further rows are paler and
// slide more slowly. Everything here stays dim, so it never competes with the platforms.
const CITY_W = 1600;
const CITY_ROWS = [
  { top: 330, vary: 80, color: '#3C2980', window: '#8C6FD0', widths: [34, 70],  speed: 0.06, seed: 7,  from: 220, to: 450 },
  { top: 400, vary: 85, color: '#271B5B', window: '#9A78E0', widths: [46, 92],  speed: 0.14, seed: 23, from: 285, to: 530 },
  { top: 478, vary: 60, color: '#181243', window: '#B58BFF', widths: [70, 130], speed: 0.26, seed: 41, from: 388, to: 800 },
];
// Each row is only painted `from`-`to`: the rest is always hidden by nearer rows, and skipping it keeps cheap phones fast

function paintCityRow(row) {
  let seed = row.seed;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647; // same city every time
  random();
  const strip = document.createElement('canvas');
  strip.width  = CITY_W + 1; // the last column repeats the first, which hides the join
  strip.height = row.to - row.from;
  const c = strip.getContext('2d');
  c.translate(0, -row.from);

  for (let x = 0; x < CITY_W;) {
    let w = Math.round(row.widths[0] + random() * (row.widths[1] - row.widths[0]));
    if (CITY_W - x - w < row.widths[0]) w = CITY_W - x; // end exactly on the edge, so the strip repeats
    const top = Math.round(row.top - random() * row.vary);
    c.fillStyle = row.color;
    c.fillRect(x, top, w, row.to - top);

    const roof = random();
    if (roof < 0.25) {        // aerial
      c.fillRect(x + w / 2 - 1, top - 24, 2, 24);
    } else if (roof < 0.5) {  // stair hut
      c.fillRect(x + w * 0.2, top - 9, w * 0.45, 9);
    } else if (roof < 0.62) { // water tank
      c.fillRect(x + w * 0.3, top - 17, 18, 11);
      c.fillRect(x + w * 0.3 + 2, top - 6, 2, 6);
      c.fillRect(x + w * 0.3 + 14, top - 6, 2, 6);
    }

    c.fillStyle = row.window;
    for (let wy = top + 12; wy < row.to; wy += 15) {
      for (let wx = x + 8; wx < x + w - 9; wx += 12) {
        if (random() > 0.2) continue;
        c.globalAlpha = 0.13 + random() * 0.15;
        c.fillRect(wx, wy, 4, 6);
      }
    }
    c.globalAlpha = 1;
    x += w;
  }

  // Haze settling between the rows
  const haze = c.createLinearGradient(0, row.top - 60, 0, canvas.height);
  haze.addColorStop(0, 'rgba(120,60,170,0)');
  haze.addColorStop(1, 'rgba(120,60,170,0.2)');
  c.globalCompositeOperation = 'source-atop';
  c.fillStyle = haze;
  c.fillRect(0, row.from, CITY_W, strip.height);
  c.globalCompositeOperation = 'source-over';
  c.drawImage(strip, 0, 0, 1, strip.height, CITY_W, row.from, 1, strip.height);
  return strip;
}

function paintSky() {
  const sky = document.createElement('canvas');
  sky.width  = canvas.width;
  sky.height = canvas.height;
  const c = sky.getContext('2d');
  const grad = c.createLinearGradient(0, 0, 0, sky.height);
  grad.addColorStop(0,    '#0C0A2A');
  grad.addColorStop(0.45, '#1D1650');
  grad.addColorStop(0.78, '#40236F');
  grad.addColorStop(1,    '#5A2B78');
  c.fillStyle = grad;
  c.fillRect(0, 0, sky.width, sky.height);
  return sky;
}

const MOON_R = 54, MOON_GLOW = 210;
function paintMoon() {
  const moon = document.createElement('canvas');
  moon.width = moon.height = MOON_GLOW * 2;
  const c = moon.getContext('2d');
  c.translate(MOON_GLOW, MOON_GLOW);
  const disc = (x, y, r) => { c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill(); };

  const halo = c.createRadialGradient(0, 0, 40, 0, 0, MOON_GLOW);
  halo.addColorStop(0, 'rgba(150,130,255,0.18)');
  halo.addColorStop(1, 'rgba(150,130,255,0)');
  c.fillStyle = halo;
  disc(0, 0, MOON_GLOW);
  const face = c.createLinearGradient(0, -MOON_R, 0, MOON_R);
  face.addColorStop(0, '#6C62B2');
  face.addColorStop(1, '#4A3C8E');
  c.fillStyle = face;
  disc(0, 0, MOON_R);
  c.fillStyle = 'rgba(60,45,125,0.35)';
  disc(-20, -15, 11); disc(20, 15, 15); disc(12, -28, 6); disc(-22, 22, 7);
  return moon;
}

const sky       = paintSky();
const moon      = paintMoon();
const cityRows  = CITY_ROWS.map(row => ({ ...row, strip: paintCityRow(row) }));

function drawBackground() {
  ctx.drawImage(sky, 0, 0);

  ctx.fillStyle = 'rgba(207,214,255,0.6)';
  for (const layer of starLayers) {
    for (const s of layer.stars) {
      const sx = ((s.x - camera.x * layer.speed) % canvas.width + canvas.width) % canvas.width;
      ctx.fillRect(sx, s.y, layer.size, layer.size);
    }
  }
  ctx.drawImage(moon, 640 - camera.x * 0.01 - MOON_GLOW, 150 - MOON_GLOW);

  for (const { speed, strip, from } of cityRows) {
    const y = from - camera.y * speed * 0.7; // follow the camera up and down a little
    for (let x = -(((camera.x * speed) % CITY_W + CITY_W) % CITY_W); x < canvas.width; x += CITY_W) {
      ctx.drawImage(strip, x, y);
    }
  }
}

// ─── Draw helpers ─────────────────────────────────────────────────────────────
// Neon Rooftops: only things that matter to the player glow, and each has its own shape.
const NEON = {
  roof: '#C9D2FF', moving: '#2EE6A0', crumble: '#FFB02E', bouncy: '#22C7FF',
  spike: '#FF4D73', ink: '#0C0A26', white: '#FFFFFF',
};

function fillShape(color, ...points) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fill();
}

function fillRounded(color, x, y, w, h, radius) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.fill();
}

function withGlow(color, blur, draw) {
  ctx.shadowColor = color;
  ctx.shadowBlur  = blur;
  draw();
  ctx.shadowBlur  = 0;
}

// The art fills the whole deadly rectangle: points on top, a solid striped base below.
function drawSpikeRow(sx, sy, width, height) {
  const baseH = Math.min(7, height / 3);
  const baseY = sy + height - baseH;
  const count = Math.max(1, Math.floor(width / 14));
  const tipW  = width / count;
  const tipH  = height - baseH;

  withGlow(NEON.spike, 8, () => {
    ctx.fillStyle = NEON.spike;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      ctx.moveTo(sx + i * tipW, baseY);
      ctx.lineTo(sx + (i + 0.5) * tipW, sy);
      ctx.lineTo(sx + (i + 1) * tipW, baseY);
    }
    ctx.fill();
  });
  for (let i = 0; i < count; i++) {
    const mid = sx + (i + 0.5) * tipW;
    fillShape('#A3123F', [mid, sy], [mid + tipW / 2, baseY], [mid, baseY]);
    fillShape(NEON.white, [mid, sy], [mid + tipW * 0.21, sy + tipH * 0.42], [mid - tipW * 0.21, sy + tipH * 0.42]);
  }

  ctx.fillStyle = NEON.spike;
  ctx.fillRect(sx, baseY, width, baseH);
  for (let x = sx + 2; x + 10 <= sx + width; x += 12) {
    fillShape(NEON.ink, [x, sy + height - 1], [x + 5, sy + height - 1], [x + 10, baseY + 1], [x + 5, baseY + 1]);
  }
}

function drawCheckpoints() {
  for (const cp of checkpoints) {
    const cx = cp.x - camera.x;
    const cy = cp.y - camera.y;
    if (cx < -30 || cx > canvas.width + 30) continue;

    const poleH = 52;
    const poleW = 4;

    // Pole
    ctx.fillStyle = cp.reached ? '#fbbf24' : '#4b5563';
    if (cp.reached) { ctx.shadowColor = '#fbbf24'; ctx.shadowBlur = 12; }
    ctx.fillRect(cx - poleW / 2, cy - poleH, poleW, poleH);
    ctx.shadowBlur = 0;

    // Triangular flag pointing right
    ctx.fillStyle = cp.reached ? '#fbbf24' : '#4b5563';
    if (cp.reached) { ctx.shadowColor = '#fbbf24'; ctx.shadowBlur = 8; }
    ctx.beginPath();
    ctx.moveTo(cx + poleW / 2,      cy - poleH);
    ctx.lineTo(cx + poleW / 2 + 20, cy - poleH + 11);
    ctx.lineTo(cx + poleW / 2,      cy - poleH + 22);
    ctx.closePath();
    ctx.fill();
    ctx.shadowBlur = 0;
  }
}

const onScreen = (x, width) => x + width >= 0 && x <= canvas.width;

// Scenery that belongs to platforms. Drawn first, so it never covers anything you can touch.
function drawPlatformScenery() {
  platforms.filter(p => p.type === 'normal')
    .map((p, number) => ({ p, number })) // the number picks the design, so neighbours always differ
    .filter(({ p }) => onScreen(p.x - camera.x, p.width))
    .sort((a, b) => a.p.y - b.p.y)       // lower roofs stand in front of taller buildings
    .forEach(({ p, number }) => {
      drawBuilding(p.x - camera.x, p.y - camera.y, p.width, number + gameState.level, standsBehindRoof(p));
    });
  for (const p of platforms) if (p.type === 'moving') drawTrack(p);
}

// Would this tower look like a wall to someone running along a lower roof next to it?
const standsBehindRoof = tower => platforms.some(p => p.type === 'normal' && p.y - tower.y > 60
  && p.x < tower.x + tower.width + 30 && p.x + p.width > tower.x - 30);

// Building designs: wall colours (top, bottom), floor height, and how to draw one floor.
// `floor` gets the left edge, top and width of the floor, and lit(n): is window n's light on?
const WARM = '#FFD9A0', UNLIT = '#151246';
const windowRow = (x, width, step, size, draw) => {
  const count = Math.max(1, Math.floor((width - 16 + step - size) / step));
  const start = x + (width - (count * step - step + size)) / 2;
  for (let n = 0; n < count; n++) draw(start + n * step, n);
};
const BUILDINGS = [
  { // Flats: small square windows
    wall: ['#3A4596', '#252463'], floorH: 23,
    floor: (x, y, w, lit, pane) => windowRow(x, w, 26, 11, (wx, n) => pane(wx, y + 4, 11, 12, lit(n))),
  },
  { // Offices: long bands of glass
    wall: ['#24406F', '#1A2150'], floorH: 28,
    floor: (x, y, w, lit, pane) => {
      windowRow(x, w, 30, 28, (wx, n) => pane(wx, y + 5, 28, 11, lit(n)));
      ctx.fillStyle = 'rgba(150,190,255,0.12)';
      ctx.fillRect(x, y + 21, w, 2);
    },
  },
  { // Old brick block: tall arched windows on sills, a ledge at every floor
    wall: ['#6E3560', '#40204F'], floorH: 38,
    floor: (x, y, w, lit, pane) => {
      ctx.fillStyle = 'rgba(12,10,38,0.3)';
      ctx.fillRect(x, y, w, 3);
      windowRow(x, w, 28, 12, (wx, n) => {
        pane(wx, y + 9, 12, 20, lit(n), [6, 6, 0, 0]);
        ctx.fillStyle = 'rgba(200,170,255,0.18)';
        ctx.fillRect(wx - 2, y + 30, 16, 2);
      });
    },
  },
  { // Balconies: wide windows behind railings
    wall: ['#23506B', '#1A2A55'], floorH: 34,
    floor: (x, y, w, lit, pane) => windowRow(x, w, 44, 30, (wx, n) => {
      pane(wx + 3, y + 5, 11, 17, lit(n));
      pane(wx + 16, y + 5, 11, 17, lit(n));
      ctx.fillStyle = 'rgba(170,215,255,0.22)';
      ctx.fillRect(wx, y + 16, 30, 1.5);
      for (let bar = 0; bar <= 30; bar += 5) ctx.fillRect(wx + bar, y + 16, 1, 9);
      ctx.fillRect(wx, y + 24, 31, 2.5);
    }),
  },
  { // Glass tower: narrow windows between tall ribs
    wall: ['#33308A', '#1D1A58'], floorH: 30,
    floor: (x, y, w, lit, pane) => windowRow(x, w, 15, 8, (wx, n) => {
      pane(wx, y + 2, 8, 25, lit(n));
      ctx.fillStyle = 'rgba(170,175,255,0.13)';
      ctx.fillRect(wx + 10.5, y, 2, 30);
    }),
  },
];

// Only platforms that stay put have a building under them. It runs down past the bottom of the screen.
function drawBuilding(x, y, width, number, distant) {
  const top = y + 14;
  if (top >= canvas.height) return;
  const { wall, floorH, floor } = BUILDINGS[number % BUILDINGS.length];
  const left = x + 7, wallW = width - 14;
  const paint = ctx.createLinearGradient(0, top, 0, top + 320);
  paint.addColorStop(0, wall[0]);
  paint.addColorStop(1, wall[1]);
  ctx.fillStyle = paint;
  ctx.fillRect(left, top, wallW, canvas.height - top);

  for (let row = Math.max(0, Math.floor(-(y + 24) / floorH)); y + 24 + row * floorH < canvas.height; row++) {
    const lit  = n => (n * 5 + row * 3 + number * 2 + (n * row) % 3) % 7 < 2;
    const pane = (wx, wy, w, h, on, radius) => {
      ctx.globalAlpha = on ? Math.max(0.22, 0.5 - row * floorH * 0.002) : 0.4; // lights dim towards the street
      if (radius) fillRounded(on ? WARM : UNLIT, wx, wy, w, h, radius);
      else { ctx.fillStyle = on ? WARM : UNLIT; ctx.fillRect(wx, wy, w, h); }
      ctx.globalAlpha = 1;
    };
    floor(left, y + 24 + row * floorH, wallW - 6, lit, pane);
  }

  ctx.fillStyle = 'rgba(12,10,38,0.35)'; // shaded side, so neighbouring buildings stay separate
  ctx.fillRect(left + wallW - 6, top, 6, canvas.height - top);

  if (distant) { // tint it towards the city, so it reads as background and not as a wall
    ctx.fillStyle = 'rgba(36,24,84,0.6)';
    ctx.fillRect(left, top, wallW, canvas.height - top);
  }
}

// Dotted line showing everywhere a moving platform can reach
function drawTrack(p) {
  const vertical = p.axis === 'y';
  const x0 = p.ox - camera.x + (vertical ? p.width / 2  : -p.range);
  const x1 = p.ox - camera.x + (vertical ? p.width / 2  : p.width + p.range);
  const y0 = p.oy - camera.y + (vertical ? -p.range : p.height / 2);
  const y1 = p.oy - camera.y + (vertical ? p.height + p.range : p.height / 2);
  if (!onScreen(x0 - 6, x1 - x0 + 12)) return;

  ctx.strokeStyle = NEON.moving;
  ctx.lineWidth   = 2;
  ctx.globalAlpha = 0.45;
  ctx.setLineDash([3, 7]);
  ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalAlpha = 0.7;
  ctx.fillStyle = NEON.ink;
  for (const [x, y] of [[x0, y0], [x1, y1]]) {
    ctx.beginPath(); ctx.arc(x, y, 3.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

function drawRoof(x, y, width, isFinish) {
  ctx.fillStyle = '#5059B8';
  ctx.fillRect(x, y, width, 15);
  ctx.fillStyle = '#3B4299';
  ctx.fillRect(x, y + 12, width, 5);
  withGlow('#8E9CFF', 8, () => {
    ctx.fillStyle = NEON.roof;
    ctx.fillRect(x, y, width, 4);
  });
  if (!isFinish) return;

  const size = 6;
  for (let i = 0; i * size < width; i++) {
    for (let row = 0; row < 2; row++) {
      ctx.fillStyle = (i + row) % 2 ? NEON.ink : NEON.white;
      ctx.fillRect(x + i * size, y + 4 + row * size, Math.min(size, width - i * size), size);
    }
  }
  ctx.fillStyle = NEON.white;
  ctx.font      = 'bold 14px monospace';
  ctx.fillText('FINISH', x + width / 2 - 25, y - 10);
}

// Rounded hover pod with arrows along its track
function drawPod(x, y, width, vertical) {
  for (const jet of [x + 20, x + width - 20]) {
    ctx.globalAlpha = 0.35;
    fillShape(NEON.moving, [jet - 6, y + 20], [jet + 6, y + 20], [jet + 1, y + 32], [jet - 1, y + 32]);
    ctx.globalAlpha = 1;
  }
  withGlow(NEON.moving, 8, () => fillRounded('#0E5A4C', x, y, width, 20, [4, 4, 10, 10]));
  fillRounded(NEON.moving, x, y, width, 4, [4, 4, 0, 0]);
  ctx.strokeStyle = NEON.moving;
  ctx.lineWidth   = 1.5;
  ctx.beginPath();
  ctx.roundRect(x + 0.75, y + 0.75, width - 1.5, 18.5, [4, 4, 10, 10]);
  ctx.stroke();

  ctx.strokeStyle = '#D6FFEE';
  ctx.lineWidth   = 2;
  for (const dir of [-1, 1]) {
    const cx = x + width / 2 + dir * 13;
    const cy = y + 12;
    ctx.beginPath();
    if (vertical) { ctx.moveTo(cx - 5, cy - dir * 2); ctx.lineTo(cx, cy + dir * 3); ctx.lineTo(cx + 5, cy - dir * 2); }
    else          { ctx.moveTo(cx - dir * 2, cy - 4); ctx.lineTo(cx + dir * 3, cy); ctx.lineTo(cx - dir * 2, cy + 4); }
    ctx.stroke();
  }
}

// Slab already split by cracks, ragged underneath, dropping crumbs (faster once you land on it)
function drawCrumbling(x, y, width, state) {
  const top   = [0, 0.27, 0.52, 0.77, 1];
  const low   = [0.03, 0.22, 0.57, 0.72, 0.97];
  const depth = [14, 20, 16, 20, 13];
  withGlow(NEON.crumble, 8, () => {
    ctx.fillStyle = '#2B1410';
    ctx.fillRect(x, y, width, 11);
  });
  for (let i = 0; i < 4; i++) {
    const left  = x + top[i] * width + (i ? 1.2 : 0);
    const right = x + top[i + 1] * width - (i < 3 ? 1.2 : 0);
    const lowL  = x + low[i] * width + (i ? 1.2 : 0);
    const lowR  = x + low[i + 1] * width - (i < 3 ? 1.2 : 0);
    fillShape(i % 2 ? '#8A4A20' : '#A35A26',
      [left, y], [right, y], [lowR, y + depth[i + 1]], [(lowL + lowR) / 2 + 3, y + depth[i] - 3], [lowL, y + depth[i]]);
    ctx.fillStyle = NEON.crumble;
    ctx.fillRect(left, y, right - left, 4);
  }
  if (state === 'falling') return;

  const speed = state === 'shaking' ? 2.5 : 0.35;
  ctx.fillStyle = NEON.crumble;
  for (const [at, offset, size] of [[0.2, 0, 3.5], [0.48, 0.4, 3], [0.74, 0.7, 4]]) {
    const fall = (gameTime * speed + offset) % 1;
    ctx.globalAlpha = 0.9 * (1 - fall);
    ctx.fillRect(x + at * width, y + 20 + fall * 24, size, size);
  }
  ctx.globalAlpha = 1;
}

// Pad on two springs with arrows rising from it
function drawBouncy(x, y, width) {
  fillRounded('#123C66', x + 6, y + 27, width - 12, 6, 3);
  ctx.strokeStyle = '#9BE8FF';
  ctx.lineWidth   = 2;
  for (const mid of [x + 18, x + width - 18]) {
    ctx.beginPath();
    ctx.moveTo(mid - 7, y + 9);
    for (let i = 1; i <= 5; i++) ctx.lineTo(mid + (i % 2 ? 7 : -7), y + 9 + i * 3.7);
    ctx.stroke();
  }
  withGlow(NEON.bouncy, 10, () => fillRounded(NEON.bouncy, x, y, width, 10, 5));
  fillRounded('#D9F7FF', x + 5, y + 1.5, width - 10, 2.5, 1);

  ctx.strokeStyle = NEON.bouncy;
  ctx.lineWidth   = 3;
  for (let i = 0; i < 2; i++) {
    const rise = (gameTime * 0.8 + i * 0.5) % 1;
    const ay   = y - 8 - rise * 24;
    ctx.globalAlpha = 0.8 * (1 - rise);
    ctx.beginPath(); ctx.moveTo(x + width / 2 - 8, ay); ctx.lineTo(x + width / 2, ay - 6); ctx.lineTo(x + width / 2 + 8, ay); ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

// The top edge of every shape is exactly where the player lands
function drawPlatforms() {
  for (const p of platforms) {
    let sx = p.x - camera.x;
    let sy = p.y - camera.y;
    if (p.type === 'crumble' && p.crumbleState === 'shaking') {
      sx += (Math.random() - 0.5) * 4;
      sy += (Math.random() - 0.5) * 2;
    }
    if (p.type === 'crumble' && p.crumbleState === 'falling' && sy > canvas.height + 40) continue;
    if (!onScreen(sx, p.width)) continue;

    if (p.type === 'moving')       drawPod(sx, sy, p.width, p.axis === 'y');
    else if (p.type === 'crumble') drawCrumbling(sx, sy, p.width, p.crumbleState);
    else if (p.type === 'bouncy')  drawBouncy(sx, sy, p.width);
    else                           drawRoof(sx, sy, p.width, p.isFinish);
  }
}

function drawSpikes() {
  for (const s of spikes) {
    const sx = s.x - camera.x;
    const sy = s.y - camera.y;
    if (sx + s.width < 0 || sx > canvas.width) continue;
    drawSpikeRow(sx, sy, s.width, s.height);
  }
}

// ─── HUD ──────────────────────────────────────────────────────────────────────
function drawHUD() {
  // Bottom hint bar, on a dark strip so lit windows behind it do not hide the text
  ctx.fillStyle = 'rgba(12,10,38,0.7)';
  ctx.fillRect(0, canvas.height - 31, canvas.width, 31);
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.font      = '13px monospace';
  ctx.textAlign = 'left';
  if (!isTouchDevice) {
    ctx.fillText('Move: A/D or ←/→  |  Jump: Space/W/↑  |  Restart: R  |  Levels: L  |  M: Mute', 12, canvas.height - 12);
  }

  if (music.isMuted()) {
    ctx.fillStyle = 'rgba(239,68,68,0.85)';
    ctx.font      = 'bold 13px monospace';
    ctx.fillText('[MUTED]', canvas.width - 75, canvas.height - 12);
  }

  // Lives (top left) – heart icons; during the death pause the life is already shown as lost
  const dying      = gameState.phase === 'dying';
  const shownLives = dying ? gameState.lives - 1 : gameState.lives;
  ctx.font = 'bold 18px monospace';
  for (let i = 0; i < 3; i++) {
    ctx.fillStyle = i < shownLives ? '#ef4444' : '#374151';
    ctx.fillText('♥', 12 + i * 24, 28);
  }

  // Level indicator (top center)
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.font      = 'bold 14px monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`LEVEL ${gameState.level + 1} / ${LEVELS.length}`, canvas.width / 2, 24);
  ctx.textAlign = 'left';

  // Checkpoint flash text
  if (gameState.cpFlash > 0 && !dying) {
    const alpha     = Math.min(1, gameState.cpFlash / 30);
    ctx.globalAlpha = alpha;
    ctx.fillStyle   = '#fbbf24';
    ctx.font        = 'bold 22px monospace';
    ctx.textAlign   = 'center';
    ctx.fillText('Checkpoint!', canvas.width / 2, canvas.height / 2 - 80);
    ctx.textAlign   = 'left';
    ctx.globalAlpha = 1;
  }

  // Platform type legend: top right, or bottom middle on touch screens, clear of the buttons
  const legend = [
    { color: NEON.roof, label: 'Normal' },
    { color: NEON.moving, label: 'Moving' },
    { color: NEON.crumble, label: 'Crumbles' },
    { color: NEON.bouncy, label: 'Bouncy' },
    { color: NEON.spike, label: 'Spikes' },
  ];
  ctx.font = '12px monospace';
  const legendW = legend.reduce((sum, item) => sum + ctx.measureText(item.label).width + 22, 0);
  let   lx      = isTouchDevice ? (canvas.width + legendW) / 2 : canvas.width - 10;
  const ly      = isTouchDevice ? canvas.height - 24 : 10;
  for (let i = legend.length - 1; i >= 0; i--) {
    const item  = legend[i];
    const textW = ctx.measureText(item.label).width;
    lx -= textW + 22;
    ctx.fillStyle = item.color;
    ctx.fillRect(lx, ly, 12, 12);
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillText(item.label, lx + 16, ly + 11);
  }
}

// Where 'Lives left' goes: above the character's jump dots, kept inside the canvas.
// Returns null when there is nothing to show (not dying, or on the last life).
const LIVES_LEFT_SIZE = 34;
const LIVES_LEFT_FONT = `bold ${LIVES_LEFT_SIZE}px monospace`;

function livesLeftLayout() {
  const left = gameState.lives - 1;
  if (gameState.phase !== 'dying' || left <= 0) return null;
  const text = `Lives left: ${left}`;
  ctx.font = LIVES_LEFT_FONT;
  const w = ctx.measureText(text).width;
  const h = LIVES_LEFT_SIZE;
  const dotY = player.y - camera.y + player.height - Math.round(player.height * 2.2) - 10;
  let x = player.x - camera.x + player.width / 2 - w / 2;
  let y = dotY - 12 - h;
  x = Math.max(8, Math.min(canvas.width - 8 - w, x));
  y = Math.max(40, Math.min(canvas.height - 30 - h, y)); // clear of the top HUD and bottom hint bar
  return { text, x, y, w, h };
}

function drawLivesLeft() {
  const box = livesLeftLayout();
  if (!box) return;
  ctx.font         = LIVES_LEFT_FONT;
  ctx.textAlign    = 'left';
  ctx.textBaseline = 'top';
  ctx.lineJoin     = 'round';
  ctx.lineWidth    = 6;
  ctx.strokeStyle  = '#06060f';
  ctx.strokeText(box.text, box.x, box.y);
  ctx.fillStyle    = '#ef4444';
  ctx.fillText(box.text, box.x, box.y);
  ctx.textBaseline = 'alphabetic';
}

function drawOutOfLivesScreen() {
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle   = '#ef4444';
  ctx.shadowColor = '#ef4444';
  ctx.shadowBlur  = 20;
  ctx.font        = 'bold 56px monospace';
  ctx.textAlign   = 'center';
  ctx.fillText('Out of lives', canvas.width / 2, canvas.height / 2 - 20);
  ctx.shadowBlur  = 0;

  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.font      = 'bold 34px monospace';
  ctx.fillText(`Starting Level ${gameState.level + 1}`, canvas.width / 2, canvas.height / 2 + 36);
  ctx.textAlign = 'left';
}

function drawLevelCompleteScreen() {
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle   = '#10b981';
  ctx.shadowColor = '#10b981';
  ctx.shadowBlur  = 20;
  ctx.font        = 'bold 48px monospace';
  ctx.textAlign   = 'center';
  ctx.fillText('LEVEL COMPLETE!', canvas.width / 2, canvas.height / 2 - 20);
  ctx.shadowBlur  = 0;

  ctx.fillStyle = NEON.white;
  ctx.font      = 'bold 34px monospace'; // still readable on an upright phone
  ctx.fillText(`Time ${formatTime(toTenths(gameState.runSteps))}`, canvas.width / 2, canvas.height / 2 + 36);
  if (gameState.runResult === 'New best!') ctx.fillStyle = '#fbbf24';
  ctx.fillText(gameState.runResult, canvas.width / 2, canvas.height / 2 + 78);

  if (gameState.level + 1 < LEVELS.length) {
    ctx.fillStyle = 'rgba(255,255,255,0.65)';
    ctx.font      = '20px monospace';
    ctx.fillText(`Loading Level ${gameState.level + 2}…`, canvas.width / 2, canvas.height / 2 + 122);
  }
  ctx.textAlign = 'left';
}

function drawAllDoneScreen() {
  ctx.fillStyle = 'rgba(0,0,0,0.7)';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle   = '#f59e0b';
  ctx.shadowColor = '#f59e0b';
  ctx.shadowBlur  = 30;
  ctx.font        = 'bold 52px monospace';
  ctx.textAlign   = 'center';
  ctx.fillText('YOU WIN!', canvas.width / 2, canvas.height / 2 - 40);
  ctx.shadowBlur  = 0;

  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.font      = '20px monospace';
  ctx.fillText('All levels complete!', canvas.width / 2, canvas.height / 2 + 20);
  ctx.fillStyle = 'rgba(255,255,255,0.5)';
  ctx.font      = '16px monospace';
  ctx.fillText(isTouchDevice ? 'Tap to play again from Level 1' : 'Press R to play again from Level 1', canvas.width / 2, canvas.height / 2 + 52);
  ctx.textAlign = 'left';
}

// ─── Game Loop ────────────────────────────────────────────────────────────────
// The simulation always advances in 1/60s steps, however fast the screen refreshes.
const STEP_MS      = 1000 / 60;
const MAX_FRAME_MS = 100; // after a stall, slow down rather than skip ahead
let lastFrameTime  = null;
let accumulator    = 0;

function step() {
  if (menuOpen) return;

  // Death pause: the whole level stays frozen, only the red burst moves
  if (gameState.phase === 'dying') {
    updateParticles();
    if (--gameState.phaseTimer <= 0) {
      gameState.phase = 'playing';
      handleDeath();
    }
    return;
  }

  gameTime += STEP_MS / 1000;
  updatePlatforms();
  if (gameState.phase === 'playing') player.update();
  updateCamera();
  updateParticles();
  if (gameState.cpFlash > 0) gameState.cpFlash--;

  if (gameState.phase === 'levelComplete' && --gameState.phaseTimer <= 0) {
    if (gameState.level + 1 < LEVELS.length) {
      gameState.lives = 3;
      loadLevel(gameState.level + 1);
    } else {
      gameState.phase = 'allDone';
    }
  }
}

function render() {
  drawBackground();
  drawPlatformScenery();
  drawCheckpoints();
  drawPlatforms();
  drawSpikes(); // after platforms, so nothing can hide a deadly spike
  drawParticles();
  player.draw();
  drawLivesLeft();
  drawHUD();
  if (gameState.phase === 'dying' && gameState.lives <= 1) drawOutOfLivesScreen();
  if (gameState.phase === 'levelComplete') drawLevelCompleteScreen();
  if (gameState.phase === 'allDone')       drawAllDoneScreen();
}

function gameLoop(now) {
  if (lastFrameTime !== null) {
    accumulator += Math.min(now - lastFrameTime, MAX_FRAME_MS);
  }
  lastFrameTime = now;

  // The 0.5ms tolerance stops timer jitter on 60Hz screens causing uneven steps
  while (accumulator >= STEP_MS - 0.5) {
    step();
    accumulator -= STEP_MS;
  }
  render();
  requestAnimationFrame(gameLoop);
}

// ─── Bootstrap ────────────────────────────────────────────────────────────────
progress.load();
bestTimes.load();
// ─── Music ───────────────────────────────────────────────────────────────────
const music = (function () {
  // One song per level, in level order, getting faster. Each file holds half a second of extra
  // sound on both sides of the loop, so the join stays clean however a browser pads the file.
  const LOOP_START = 0.5;
  const SONGS = [
    { name: 'Rise of the New Dawn',         file: 'rise-of-the-new-dawn', loop: 51.606 },
    { name: 'Neon Reflections in the Rain', file: 'neon-reflections',     loop: 81.38 },
    { name: 'Neon Rooftop Pursuit',         file: 'neon-rooftop-pursuit', loop: 88.9195 },
    { name: 'Neon Rooftop',                 file: 'neon-rooftop',         loop: 54.39975 },
  ];
  const VOLUME = 0.5;
  const FADE   = 0.4; // seconds to fade between songs

  let actx = null;
  let masterGain = null;
  let songIdx = 0;
  let muted = false;
  let playing = null; // { idx, src, gain }
  let loading = -1;
  const files = []; // downloaded songs, still compressed

  async function download(idx) {
    const res = await fetch(`music/${SONGS[idx].file}.m4a`);
    if (!res.ok) throw new Error(`music: ${res.status}`);
    return res.arrayBuffer();
  }

  // Brings the sound in line with the chosen song. The old song plays on until the new one is ready.
  // Nothing is downloaded before the first key or tap, or while the music is off.
  async function update() {
    const idx = songIdx;
    if (!actx || muted || loading === idx || playing?.idx === idx) return;
    loading = idx;
    try {
      files[idx] ??= await download(idx);
      const buffer = await actx.decodeAudioData(files[idx].slice(0)); // decoding empties its input
      if (idx === songIdx && playing?.idx !== idx) start(idx, buffer);
    } catch {
      // No music is fine: the game goes on, and the next key or tap tries again
    } finally {
      if (loading === idx) loading = -1;
    }
  }

  function start(idx, buffer) {
    const now = actx.currentTime;
    if (playing) {
      playing.gain.gain.setTargetAtTime(0, now, FADE / 4);
      playing.src.stop(now + FADE * 2);
    }
    const src  = actx.createBufferSource();
    const gain = actx.createGain();
    src.buffer    = buffer;
    src.loop      = true;
    src.loopStart = LOOP_START;
    src.loopEnd   = LOOP_START + SONGS[idx].loop;
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(1, now + FADE);
    src.connect(gain); gain.connect(masterGain);
    src.start(now, LOOP_START);
    playing = { idx, src, gain };
  }

  function init() {
    if (!actx) {
      actx = new (window.AudioContext || window['webkitAudioContext'])();
      masterGain = actx.createGain();
      masterGain.gain.value = muted ? 0 : VOLUME;
      masterGain.connect(actx.destination);
    }
    if (actx.state !== 'running') actx.resume().catch(() => {});
    update();
  }

  function toggle() {
    muted = !muted;
    init();
    masterGain.gain.setTargetAtTime(muted ? 0 : VOLUME, actx.currentTime, 0.05);
  }

  function select(idx) {
    songIdx = idx % SONGS.length;
    update();
  }

  function nextTrack() {
    select(songIdx + 1);
    init();
  }

  // Browsers only allow sound once a key is pressed or a tap ends, so touchstart is too early
  for (const type of ['keydown', 'pointerup', 'touchend']) document.addEventListener(type, init);
  // Quiet when the phone is locked or another tab is open
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) actx?.suspend().catch(() => {});
    else actx?.resume().catch(() => {});
  });
  return {
    toggle, nextTrack, select, init, songs: SONGS, loopStart: LOOP_START,
    isMuted: () => muted, state: () => actx?.state,
    trackName: () => SONGS[songIdx].name, playingName: () => SONGS[playing?.idx]?.name,
  };
})();

const muteBtn      = document.getElementById('muteBtn');
const nextTrackBtn = document.getElementById('nextTrackBtn');
const trackNameEl  = document.getElementById('trackName');

function syncMusicUI() {
  muteBtn.textContent = music.isMuted() ? '♪ OFF' : '♪ ON';
  muteBtn.classList.toggle('muted', music.isMuted());
  trackNameEl.textContent = music.trackName();
}

// Drop focus after a click, or the next Space jump would press the button again
muteBtn.addEventListener('click', () => { music.toggle(); muteBtn.blur(); });
nextTrackBtn.addEventListener('click', () => { music.nextTrack(); nextTrackBtn.blur(); });

for (const name of ['toggle', 'nextTrack', 'select']) {
  const change = music[name];
  music[name] = (...args) => { change(...args); syncMusicUI(); };
}

loadLevel(progress.furthest);
if (progress.furthest > 0) openMenu(levelBtns[progress.furthest]);
music.select(gameState.level);

requestAnimationFrame(gameLoop);
