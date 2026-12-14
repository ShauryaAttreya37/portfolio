/**
 * Live 2D lattice Boltzmann flow (D2Q9, BGK collision), drawn with tracer
 * particles in the style of a wind map.
 *
 *   <canvas data-fluid="text" data-fluid-target="#hero-name">  flow around the
 *     letters of the target element, which act as solid obstacles.
 *   <canvas data-fluid="cylinder">  flow past a cylinder (Kármán vortex street).
 *
 * Flow enters on the left at a fixed speed, leaves on the right, and wraps top
 * to bottom. Tracer particles ride the simulated velocity field and leave
 * fading 1 px trails; each is tinted by local vorticity, warm for
 * counter-clockwise swirl and cool for clockwise. Pointer movement stirs the
 * fluid.
 */
(function () {
  'use strict';

  var EX = [0, 1, 0, -1, 0, 1, -1, -1, 1];
  var EY = [0, 0, 1, 0, -1, 1, 1, -1, -1];
  var WEIGHT = [4 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 36, 1 / 36, 1 / 36, 1 / 36];
  var OPPOSITE = [0, 3, 4, 1, 2, 7, 8, 5, 6];

  var INFLOW_SPEED = 0.09; // lattice units; Mach ≈ 0.16
  var VISCOSITY = 0.018;
  var OMEGA = 1 / (3 * VISCOSITY + 0.5);
  var MAX_SPEED_SQ = 0.2 * 0.2;

  var PIXELS_PER_PARTICLE = 1300;
  var LOW_POWER_PIXELS_PER_PARTICLE = 2400; // trail drawing is the main cost on phones
  var PARTICLE_LIFE_MIN = 120;
  var PARTICLE_LIFE_SPREAD = 240;
  var TRAIL_POINTS = 14; // history kept per particle; trails are redrawn each frame
  var FRAMES_PER_TRAIL_POINT = 2;
  var CURL_GAIN = 24;
  var TINT_THRESHOLD = 0.3;
  var TINTS = ['236, 236, 240', '255, 159, 10', '100, 210, 255']; // neutral, CCW, CW
  var TINT_ALPHA = [0.42, 0.8, 0.8];
  var AGE_ALPHA = [0.18, 0.5, 1]; // oldest third of a trail to newest

  var STIR_RADIUS = 7;
  var STIR_GAIN = 0.35;
  // Phones and tablets get a coarser lattice, a smaller per-frame budget and a
  // gentler off-screen warm-up, so scrolling stays smooth on mobile CPUs.
  var LOW_POWER = window.matchMedia('(max-width: 700px), (pointer: coarse)').matches;
  var MAX_STEPS_PER_FRAME = LOW_POWER ? 3 : 4;
  var STEP_BUDGET_MS = LOW_POWER ? 6 : 11; // drop a step per frame above this
  var BOOST_FRAMES = LOW_POWER ? 0 : 150; // extra steps while the hero first fades in
  var BOOST_STEPS_PER_FRAME = 7;
  var OFFSCREEN_WARMUP_STEPS = LOW_POWER ? 1800 : 6000;
  var WARMUP_SLICE_MS = LOW_POWER ? 4 : 8;
  var WARMUP_PAUSE_MS = LOW_POWER ? 60 : 24;
  var WARMUP_IDLE_TIMEOUT_MS = 500; // still warm up, slowly, on a page that is never idle
  var MAX_DPR = LOW_POWER ? 1.5 : 2;
  var LOW_POWER_CELLS = 8000;
  var STILL_WARMUP_STEPS = 1500;
  var STILL_TRACE_STEPS = 60;
  // Screens up to about 100 Hz advance every frame. Faster ones (120 Hz and up)
  // call requestAnimationFrame more often, so they are held to 60 updates a
  // second: the flow keeps its designed pace and a 60 Hz screen's CPU cost.
  var TICK_MS = 1000 / 60;
  var FAST_FRAME_MS = 9.5;
  var TICK_SLACK_MS = 3; // absorbs frame jitter on a high-refresh screen

  // Set in <head>: the system setting, overridden by the hero's play/pause button.
  var prefersReducedMotion = document.documentElement.getAttribute('data-motion') === 'off';

  function equilibrium(out, offset, stride, rho, ux, uy) {
    var usq = 1.5 * (ux * ux + uy * uy);
    for (var i = 0; i < 9; i++) {
      var eu = 3 * (EX[i] * ux + EY[i] * uy);
      out[i * stride + offset] = WEIGHT[i] * rho * (1 + eu + 0.5 * eu * eu - usq);
    }
  }

  function createFlow(canvas) {
    var ctx = canvas.getContext('2d');
    if (!ctx) return;

    var mode = canvas.getAttribute('data-fluid');
    var targetSelector = canvas.getAttribute('data-fluid-target');
    var host = canvas.parentElement;
    var figure = canvas.closest('figure');
    var reynoldsLabel = figure ? figure.querySelector('[data-fluid-re]') : null;

    var cssW = 0;
    var cssH = 0;
    var dpr = 1;
    var cell = 4;
    var nx = 0;
    var ny = 0;
    var n = 0;
    var f;
    var g;
    var ux;
    var uy;
    var solid;
    var particles; // x, y, life per particle, in cell units
    var trails; // ring buffer of past positions per particle
    var trailHead; // next write slot per particle
    var trailLength; // valid points per particle
    var tint; // vorticity bucket per particle
    var particleCount = 0;
    var frameCount = 0;
    var inflow = new Float32Array(9);
    equilibrium(inflow, 0, 1, 1, INFLOW_SPEED, 0);

    var cylinder = null;
    var stir = null;
    var lastPointer = null;
    var running = false;
    var visible = false;
    var frameId = 0;
    var stepsPerFrame = 2;
    var boostFrames = 0;
    var warmupLeft = 0;
    var tickDebt = 0;
    var previousFrame = 0;

    /* ----- Geometry ----- */

    function markTextObstacle() {
      var target = targetSelector ? document.querySelector(targetSelector) : null;
      if (!target) return;
      var words = target.querySelectorAll('[data-word]');
      if (!words.length) words = [target];

      var mask = document.createElement('canvas');
      mask.width = Math.ceil(cssW);
      mask.height = Math.ceil(cssH);
      var m = mask.getContext('2d');
      var style = window.getComputedStyle(target);
      m.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
      if ('letterSpacing' in m && style.letterSpacing !== 'normal') m.letterSpacing = style.letterSpacing;
      m.textBaseline = 'alphabetic';
      m.fillStyle = '#000';

      var origin = canvas.getBoundingClientRect();
      Array.prototype.forEach.call(words, function (word) {
        var rect = word.getBoundingClientRect();
        var metrics = m.measureText(word.textContent);
        var ascent = metrics.fontBoundingBoxAscent || parseFloat(style.fontSize) * 0.93;
        m.fillText(word.textContent, rect.left - origin.left, rect.top - origin.top + ascent);
      });

      var pixels = m.getImageData(0, 0, mask.width, mask.height).data;
      for (var y = 0; y < ny; y++) {
        var py = Math.min(mask.height - 1, Math.floor((y + 0.5) * cell));
        for (var x = 0; x < nx; x++) {
          var px = Math.min(mask.width - 1, Math.floor((x + 0.5) * cell));
          if (pixels[(py * mask.width + px) * 4 + 3] > 110) solid[y * nx + x] = 1;
        }
      }
    }

    function markCylinder() {
      var radius = ny * 0.11;
      var cx = nx * 0.2;
      var cy = ny * 0.5 + 0.7; // a hair off-centre so shedding starts promptly
      cylinder = { x: cx, y: cy, r: radius };
      for (var y = 0; y < ny; y++) {
        for (var x = 0; x < nx; x++) {
          var dx = x - cx;
          var dy = y - cy;
          if (dx * dx + dy * dy <= radius * radius) solid[y * nx + x] = 1;
        }
      }
      if (reynoldsLabel) {
        var reynolds = (INFLOW_SPEED * 2 * radius) / VISCOSITY;
        reynoldsLabel.textContent = String(Math.round(reynolds / 5) * 5);
      }
    }

    function reset() {
      for (var y = 0; y < ny; y++) {
        for (var x = 0; x < nx; x++) {
          var k = y * nx + x;
          var isSolid = solid[k] === 1;
          var speed = isSolid ? 0 : INFLOW_SPEED;
          var nudge = isSolid ? 0 : 0.01 * Math.sin((y / ny) * Math.PI * 6);
          // An asymmetric kick in the near wake starts vortex shedding sooner.
          if (cylinder && !isSolid && x > cylinder.x && x < cylinder.x + cylinder.r * 5) {
            nudge += y < cylinder.y ? 0.03 : 0.015;
          }
          equilibrium(f, k, n, 1, speed, nudge);
          ux[k] = speed;
          uy[k] = 0;
        }
      }
    }

    function resize() {
      var rect = canvas.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return false;
      cssW = rect.width;
      cssH = rect.height;

      var targetCells = LOW_POWER ? LOW_POWER_CELLS : cssW < 700 ? 14000 : mode === 'text' ? 32000 : 24000;
      cell = Math.max(3, Math.sqrt((cssW * cssH) / targetCells));
      nx = Math.ceil(cssW / cell);
      ny = Math.ceil(cssH / cell);
      n = nx * ny;

      f = new Float32Array(9 * n);
      g = new Float32Array(9 * n);
      ux = new Float32Array(n);
      uy = new Float32Array(n);
      solid = new Uint8Array(n);

      dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);

      if (mode === 'text') markTextObstacle();
      else markCylinder();
      reset();

      particleCount = Math.round((cssW * cssH) / (LOW_POWER ? LOW_POWER_PIXELS_PER_PARTICLE : PIXELS_PER_PARTICLE));
      particles = new Float32Array(particleCount * 3);
      trails = new Float32Array(particleCount * TRAIL_POINTS * 2);
      trailHead = new Uint8Array(particleCount);
      trailLength = new Uint8Array(particleCount);
      tint = new Uint8Array(particleCount);
      for (var i = 0; i < particleCount; i++) spawn(i, true);
      return true;
    }

    /* ----- Physics ----- */

    // Moments, optional stirring and BGK relaxation, unrolled over the nine
    // directions (EX = [0, 1, 0, -1, 0, 1, -1, -1, 1], EY = [0, 0, 1, 0, -1, 1, 1, -1, -1]).
    function collide() {
      var s = stir;
      var r2 = STIR_RADIUS * STIR_RADIUS;
      var cells = f; // locals: typed arrays read through the closure are slower
      var wall = solid;
      var velX = ux;
      var velY = uy;
      var n2 = 2 * n, n3 = 3 * n, n4 = 4 * n, n5 = 5 * n, n6 = 6 * n, n7 = 7 * n, n8 = 8 * n;
      for (var k = 0; k < n; k++) {
        if (wall[k]) continue;
        var f0 = cells[k], f1 = cells[n + k], f2 = cells[n2 + k], f3 = cells[n3 + k], f4 = cells[n4 + k];
        var f5 = cells[n5 + k], f6 = cells[n6 + k], f7 = cells[n7 + k], f8 = cells[n8 + k];
        var rho = f0 + f1 + f2 + f3 + f4 + f5 + f6 + f7 + f8;
        var u = (f1 - f3 + f5 - f6 - f7 + f8) / rho;
        var v = (f2 - f4 + f5 + f6 - f7 - f8) / rho;

        if (s) {
          var dx = (k % nx) - s.x;
          var dy = ((k / nx) | 0) - s.y;
          var d2 = dx * dx + dy * dy;
          if (d2 < r2) {
            var pull = (1 - d2 / r2) * STIR_GAIN * s.strength;
            u += (s.vx - u) * pull;
            v += (s.vy - v) * pull;
          }
        }

        var speedSq = u * u + v * v;
        if (speedSq > MAX_SPEED_SQ) {
          var scale = Math.sqrt(MAX_SPEED_SQ / speedSq);
          u *= scale;
          v *= scale;
          speedSq = MAX_SPEED_SQ;
        }
        velX[k] = u;
        velY[k] = v;

        // feq = w ρ (1 + e·u·3 + (e·u·3)² / 2 − 1.5 |u|²)
        var base = 1 - 1.5 * speedSq;
        var axial = rho / 9;
        var diagonal = rho / 36;
        var a = 3 * u;
        var b = 3 * v;
        var c = a + b;
        var d = a - b;
        cells[k] = f0 + OMEGA * ((4 / 9) * rho * base - f0);
        cells[n + k] = f1 + OMEGA * (axial * (base + a + 0.5 * a * a) - f1);
        cells[n2 + k] = f2 + OMEGA * (axial * (base + b + 0.5 * b * b) - f2);
        cells[n3 + k] = f3 + OMEGA * (axial * (base - a + 0.5 * a * a) - f3);
        cells[n4 + k] = f4 + OMEGA * (axial * (base - b + 0.5 * b * b) - f4);
        cells[n5 + k] = f5 + OMEGA * (diagonal * (base + c + 0.5 * c * c) - f5);
        cells[n6 + k] = f6 + OMEGA * (diagonal * (base - d + 0.5 * d * d) - f6);
        cells[n7 + k] = f7 + OMEGA * (diagonal * (base - c + 0.5 * c * c) - f7);
        cells[n8 + k] = f8 + OMEGA * (diagonal * (base + d + 0.5 * d * d) - f8);
      }
    }

    // Pull-scheme streaming with half-way bounce-back on solid cells, one
    // direction at a time so reads and writes run along memory. The first and
    // last columns take the inflow and the zero-gradient outflow.
    function stream() {
      var from = f; // locals: typed arrays read through the closure are slower
      var to = g;
      var wall = solid;
      for (var i = 0; i < 9; i++) {
        var ex = EX[i];
        var ey = EY[i];
        var plane = i * n;
        var bounce = OPPOSITE[i] * n;
        var entering = inflow[i];
        var xFrom = ex > 0 ? 1 : 0;
        var xTo = ex < 0 ? nx - 1 : nx;
        for (var y = 0; y < ny; y++) {
          var sy = y - ey;
          if (sy < 0) sy = ny - 1;
          else if (sy >= ny) sy = 0;
          var row = y * nx;
          var shift = (sy - y) * nx - ex; // source cell = k + shift
          if (ex > 0 && !wall[row]) to[plane + row] = entering;
          if (ex < 0 && !wall[row + nx - 1]) to[plane + row + nx - 1] = from[plane + row + nx - 1];
          for (var k = row + xFrom, end = row + xTo; k < end; k++) {
            if (wall[k]) continue;
            var source = k + shift;
            to[plane + k] = wall[source] ? from[bounce + k] : from[plane + source];
          }
        }
      }
      f = to;
      g = from;
    }

    function step() {
      collide();
      stream();
    }

    // Probe fluid cells near the inflow and the outflow; a blow-up turns them
    // NaN or wildly out of range within a few steps.
    function isStable() {
      var probes = [2 * nx + 2, n - 2 * nx - 3];
      for (var i = 0; i < probes.length; i++) {
        var value = f[probes[i]];
        if (!(value > 0 && value < 2)) return false;
      }
      return true;
    }

    /* ----- Tracer particles ----- */

    function spawn(i, anywhere) {
      for (var tries = 0; tries < 8; tries++) {
        var x = anywhere || Math.random() < 0.8 ? Math.random() * (nx - 1) : Math.random() * 3;
        var y = Math.random() * (ny - 1);
        if (!solid[(y | 0) * nx + (x | 0)]) {
          particles[i * 3] = x;
          particles[i * 3 + 1] = y;
          particles[i * 3 + 2] = PARTICLE_LIFE_MIN + Math.random() * PARTICLE_LIFE_SPREAD;
          trailHead[i] = 0;
          trailLength[i] = 0;
          recordTrailPoint(i);
          return;
        }
      }
    }

    // Bilinear velocity at a point, in cells per step.
    function sample(field, x, y) {
      var x0 = x | 0;
      var y0 = y | 0;
      var tx = x - x0;
      var ty = y - y0;
      var k = y0 * nx + x0;
      var a = field[k] * (1 - tx) + field[k + 1] * tx;
      var b = field[k + nx] * (1 - tx) + field[k + nx + 1] * tx;
      return a * (1 - ty) + b * ty;
    }

    function curlAt(x, y) {
      var cx = Math.min(nx - 2, Math.max(1, x | 0));
      var cy = Math.min(ny - 2, Math.max(1, y | 0));
      var k = cy * nx + cx;
      return (uy[k + 1] - uy[k - 1]) - (ux[k + nx] - ux[k - nx]);
    }

    function recordTrailPoint(i) {
      var slot = (i * TRAIL_POINTS + trailHead[i]) * 2;
      trails[slot] = particles[i * 3];
      trails[slot + 1] = particles[i * 3 + 1];
      trailHead[i] = (trailHead[i] + 1) % TRAIL_POINTS;
      if (trailLength[i] < TRAIL_POINTS) trailLength[i]++;
    }

    // Move every particle by `steps` simulation steps.
    function advanceParticles(steps, record) {
      for (var i = 0; i < particleCount; i++) {
        var o = i * 3;
        var x = particles[o];
        var y = particles[o + 1];
        var nextX = x + sample(ux, x, y) * steps;
        var nextY = y + sample(uy, x, y) * steps;
        particles[o + 2] -= 1;
        if (
          particles[o + 2] <= 0 ||
          nextX < 0 || nextX >= nx - 1 || nextY < 0 || nextY >= ny - 1 ||
          solid[(nextY | 0) * nx + (nextX | 0)]
        ) {
          spawn(i, false);
          continue;
        }
        particles[o] = nextX;
        particles[o + 1] = nextY;
        var swirl = curlAt(nextX, nextY) * CURL_GAIN;
        tint[i] = swirl > TINT_THRESHOLD ? 1 : swirl < -TINT_THRESHOLD ? 2 : 0;
        if (record) recordTrailPoint(i);
      }
    }

    // Redraw every trail from its history: 3 tints × 3 age bands = 9 strokes.
    // Clearing and redrawing avoids the grey residue of fade-by-erasing.
    // Each band of a trail is one continuous polyline. Strokes are 1 device
    // pixel wide: GPUs draw such hairlines cheaply, while a wider translucent
    // stroke over the whole canvas is very slow on high-density screens. There
    // a second hairline, offset down, restores the 1 CSS pixel weight.
    function drawTrails() {
      var px = cell * dpr;
      var paths = [];
      for (var p = 0; p < 9; p++) paths.push(new Path2D());

      for (var i = 0; i < particleCount; i++) {
        var count = trailLength[i];
        if (count < 2) continue;
        var base = i * TRAIL_POINTS;
        var oldest = (trailHead[i] - count + TRAIL_POINTS) % TRAIL_POINTS;
        var prevX = trails[(base + oldest) * 2] * px;
        var prevY = trails[(base + oldest) * 2 + 1] * px;
        var band = -1;
        for (var j = 1; j < count; j++) {
          var slot = (base + ((oldest + j) % TRAIL_POINTS)) * 2;
          var x = trails[slot] * px;
          var y = trails[slot + 1] * px;
          var age = Math.min(2, ((j * 3) / count) | 0);
          var path = paths[tint[i] * 3 + age];
          if (age !== band) {
            path.moveTo(prevX, prevY);
            band = age;
          }
          path.lineTo(x, y);
          prevX = x;
          prevY = y;
        }
        // Join the trail to the particle's current position.
        var headPath = paths[tint[i] * 3 + 2];
        if (band !== 2) headPath.moveTo(prevX, prevY);
        headPath.lineTo(particles[i * 3] * px, particles[i * 3 + 1] * px);
      }

      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (cylinder) {
        ctx.beginPath();
        ctx.arc(cylinder.x * px, cylinder.y * px, cylinder.r * px, 0, Math.PI * 2);
        ctx.fillStyle = '#1d1d1f';
        ctx.fill();
        ctx.lineWidth = dpr;
        ctx.strokeStyle = '#424245';
        ctx.stroke();
      }
      ctx.lineWidth = 1;
      ctx.lineCap = 'round';
      var offset = dpr - 1;
      for (var t = 0; t < 3; t++) {
        for (var a = 0; a < 3; a++) {
          ctx.strokeStyle = 'rgba(' + TINTS[t] + ', ' + (TINT_ALPHA[t] * AGE_ALPHA[a]).toFixed(3) + ')';
          ctx.stroke(paths[t * 3 + a]);
          if (offset > 0.25) {
            ctx.setTransform(1, 0, 0, 1, 0, offset);
            ctx.stroke(paths[t * 3 + a]);
            ctx.setTransform(1, 0, 0, 1, 0, 0);
          }
        }
      }
    }

    function drawFrame(steps) {
      frameCount++;
      advanceParticles(steps, frameCount % FRAMES_PER_TRAIL_POINT === 0);
      drawTrails();
    }

    /* ----- Loop ----- */

    function isTickDue(now) {
      var interval = previousFrame ? now - previousFrame : TICK_MS;
      previousFrame = now;
      if (interval >= FAST_FRAME_MS) {
        tickDebt = 0;
        return true;
      }
      tickDebt += interval;
      if (tickDebt < TICK_MS - TICK_SLACK_MS) return false;
      tickDebt = Math.min(TICK_MS, tickDebt - TICK_MS);
      return true;
    }

    function frame(now) {
      if (!running) return;
      if (!isTickDue(now)) {
        frameId = requestAnimationFrame(frame);
        return;
      }
      var budget = boostFrames > 0 ? BOOST_STEPS_PER_FRAME : stepsPerFrame;
      var started = performance.now();
      for (var s = 0; s < budget; s++) step();
      var elapsed = performance.now() - started;
      if (boostFrames > 0) {
        boostFrames--;
        if (elapsed > 20) boostFrames = 0;
      } else if (elapsed > STEP_BUDGET_MS && stepsPerFrame > 1) {
        stepsPerFrame--;
      } else if (elapsed < 5 && stepsPerFrame < MAX_STEPS_PER_FRAME) {
        stepsPerFrame++;
      }

      if (!isStable()) reset();
      drawFrame(budget);

      if (stir) {
        stir.strength *= 0.9;
        if (stir.strength < 0.03) stir = null;
      }
      frameId = requestAnimationFrame(frame);
    }

    function start() {
      if (running || prefersReducedMotion) return;
      running = true;
      previousFrame = 0;
      frameId = requestAnimationFrame(frame);
    }

    function stop() {
      running = false;
      cancelAnimationFrame(frameId);
    }

    // Reduced motion: develop the flow, then draw one frozen set of trails.
    function renderStill() {
      for (var s = 0; s < STILL_WARMUP_STEPS; s++) step();
      for (var t = 0; t < STILL_TRACE_STEPS; t++) advanceParticles(4, true);
      drawTrails();
    }

    // Develop the flow in small slices while it is still off-screen, so a
    // canvas further down the page shows a mature wake when it arrives. Where
    // the browser reports idle time, slices run only then, so they never
    // delay a frame of the flow that is on screen.
    function warmOffscreen(deadline) {
      if (warmupLeft <= 0 || running) return;
      var slice = deadline && !deadline.didTimeout
        ? Math.min(WARMUP_SLICE_MS, deadline.timeRemaining())
        : WARMUP_SLICE_MS;
      var started = performance.now();
      while (warmupLeft > 0 && performance.now() - started < slice) {
        step();
        warmupLeft--;
      }
      if (warmupLeft > 0) scheduleWarmup();
    }

    function scheduleWarmup() {
      if (window.requestIdleCallback) requestIdleCallback(warmOffscreen, { timeout: WARMUP_IDLE_TIMEOUT_MS });
      else setTimeout(warmOffscreen, WARMUP_PAUSE_MS);
    }

    /* ----- Input ----- */

    function stirAt(clientX, clientY) {
      if (!nx) return;
      var rect = canvas.getBoundingClientRect();
      var x = (clientX - rect.left) / cell;
      var y = (clientY - rect.top) / cell;
      if (lastPointer) {
        var vx = Math.max(-0.16, Math.min(0.16, (x - lastPointer.x) * 0.05));
        var vy = Math.max(-0.16, Math.min(0.16, (y - lastPointer.y) * 0.05));
        stir = { x: x, y: y, vx: vx, vy: vy, strength: 1 };
      }
      lastPointer = { x: x, y: y };
    }

    host.addEventListener('pointermove', function (event) {
      if (event.pointerType !== 'touch') stirAt(event.clientX, event.clientY);
    }, { passive: true });

    host.addEventListener('pointerleave', function () {
      lastPointer = null;
    });

    // Touch keeps reporting while the page scrolls, so a finger drawn across
    // the flow stirs it even as the visitor scrolls past.
    host.addEventListener('touchmove', function (event) {
      var touch = event.touches[0];
      if (touch) stirAt(touch.clientX, touch.clientY);
    }, { passive: true });

    host.addEventListener('touchend', function () {
      lastPointer = null;
    });

    /* ----- Lifecycle ----- */

    function begin() {
      if (prefersReducedMotion) {
        renderStill();
        return;
      }
      if (visible) {
        boostFrames = BOOST_FRAMES;
        start();
      } else {
        warmupLeft = OFFSCREEN_WARMUP_STEPS;
        warmOffscreen();
      }
    }

    var lastWidth = 0;
    var resizeTimer = 0;
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        var width = canvas.getBoundingClientRect().width;
        // Height-only changes (mobile address bar) must not restart the flow.
        if (Math.abs(width - lastWidth) < 2) return;
        lastWidth = width;
        stop();
        if (resize()) begin();
      }, 200);
    });

    var rect = canvas.getBoundingClientRect();
    visible = rect.top < window.innerHeight && rect.bottom > 0;
    lastWidth = rect.width;
    if (!resize()) return;
    begin();

    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        visible = entries[0].isIntersecting;
        if (visible) start();
        else stop();
      }, { rootMargin: '100px' }).observe(canvas);
    }
  }

  function init() {
    document.querySelectorAll('canvas[data-fluid]').forEach(createFlow);
  }

  // The text obstacle is traced from real glyph metrics, so wait for fonts.
  var fontsReady = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
  fontsReady.then(function () {
    requestAnimationFrame(init);
  });
})();
