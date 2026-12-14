/**
 * Physiverse chaos fan: four hundred double pendulums, each released one
 * billionth of a radian from its neighbour, integrated with RK4. Scrolling
 * through the pinned section scrubs simulated time, so the fan holds together
 * as one white pendulum and then breaks apart into colour.
 *
 * Light on black: each pendulum has its own Michel-Lévy colour (js/palette.js),
 * spread across the fan from first-order amber to second-order green, and
 * everything is drawn with additive blending. While the fan is together its
 * colours sum to white; as it diverges they separate into a spectrum. The lower
 * bobs leave soft fading trails on a persistent layer, and a cheap bloom (the
 * frame downsampled and added back) makes the light glow.
 *
 * Equal masses and arm lengths (m = 1 kg, L = 1 m, g = 9.81 m/s²). Scrubbing
 * backwards restores the nearest saved state and steps forward from there,
 * so every frame shows the same deterministic trajectory.
 */
(function () {
  'use strict';

  var root = document.querySelector('[data-chaos]');
  if (!root) return;

  var GRAVITY = 9.81;
  var COUNT = 400;
  var NEIGHBOUR_GAP = 1e-9; // radians between adjacent pendulums
  var START_UPPER = 2.0; // radians from hanging straight down
  var START_LOWER = 2.0;
  var DT = 0.005; // seconds per RK4 step
  var END_TIME = 16; // simulated seconds across the whole scroll
  var TOTAL_STEPS = Math.round(END_TIME / DT);
  var SNAPSHOT_EVERY = 50;
  var MAX_STEPS_PER_FRAME = 60;
  var EASE_SECONDS = 0.22; // time constant for time chasing the scroll position
  // Trails: the layer is dimmed by this fraction each frame. 0.09 leaves a tail
  // of about half a second; 8-bit rounding stalls the fade near 4/255, so the
  // layer is cleared once time has been still for SETTLE_FRAMES.
  var TRAIL_FADE = 'rgba(0, 0, 0, 0.09)';
  var SETTLE_FRAMES = 48; // frames to keep drawing after time stops, so trails fade out
  var TRAIL_POINTS = 12; // most points per bob trail per frame (fast scrolls are subsampled)
  var STILL_TRAIL_CHUNKS = 4; // motion off: the still shows the last 4 × 15 steps as a tail
  var STILL_TRAIL_STEPS = 15;
  var ARM_ALPHA = 0.3;
  var BOB_ALPHA = 0.9;
  var TRAIL_ALPHA = 0.55;
  // Bloom: two downsampled copies of the frame, added back. Sizes are fractions
  // of the CSS size, so the glow radius is the same on every screen density.
  var BLOOM_NEAR = 1 / 4;
  var BLOOM_FAR = 1 / 12;
  var BLOOM_NEAR_ALPHA = 0.55;
  var BLOOM_FAR_ALPHA = 0.7;
  var PIVOT = '#f5f5f7';
  // The glow costs two extra passes. If drawing runs slower than about 45 fps
  // for half a second (a weak or software-rendered canvas), it is switched off
  // for the rest of the visit; trails and colour stay.
  var SLOW_FRAME_MS = 22;
  var SLOW_SAMPLES = 30;
  // Screens up to about 100 Hz advance every frame. Faster ones (120 Hz and up)
  // call requestAnimationFrame more often, so they are held to 60 updates a
  // second: the motion keeps its designed pace and a 60 Hz screen's CPU cost.
  var TICK_MS = 1000 / 60;
  var FAST_FRAME_MS = 9.5;
  var TICK_SLACK_MS = 3; // absorbs frame jitter on a high-refresh screen

  var canvas = root.querySelector('canvas');
  var ctx = canvas.getContext('2d');
  var lines = Array.prototype.slice.call(root.querySelectorAll('[data-chaos-line]'));
  var readTime = root.querySelector('[data-chaos-time]');
  var readSpread = root.querySelector('[data-chaos-spread]');
  var readEnergy = root.querySelector('[data-chaos-energy]');
  var readoutRow = root.querySelector('.chaos-readout');

  // <html data-motion="off">: the system setting or the site's pause toggle,
  // which motion.js announces with a `motionchange` event.
  function motionIsOff() {
    return document.documentElement.getAttribute('data-motion') === 'off';
  }
  var motionOff = motionIsOff();

  // State per pendulum, packed: [θ1, θ2, ω1, ω2] × COUNT.
  var state = new Float64Array(COUNT * 4);
  var initialEnergy = new Float64Array(COUNT);
  var snapshots = [];
  var step = 0;

  // Pendulum p's colour: retardation 425 … 760 nm across the fan, the v2 accent
  // run (first-order amber, red, sensitive-tint purple, second-order blue, green).
  // Neighbours stay neighbours until the fan breaks, so it first opens as an
  // ordered spectrum. Without palette.js every pendulum is white.
  var NM_FIRST = 425;
  var NM_LAST = 760;
  var armColours = buildColours(ARM_ALPHA);
  var bobColours = buildColours(BOB_ALPHA);
  var trailColours = buildColours(TRAIL_ALPHA);

  function buildColours(alpha) {
    var fringe = window.FRINGE;
    var out = [];
    for (var p = 0; p < COUNT; p++) {
      if (!fringe) {
        out.push('rgb(245 245 247 / ' + alpha + ')');
        continue;
      }
      var nm = NM_FIRST + (NM_LAST - NM_FIRST) * (p / (COUNT - 1));
      out.push(fringe.css(fringe.tAt(nm), alpha));
    }
    return out;
  }

  // Lower-bob positions (in arm lengths from the pivot) recorded at every step
  // while time moves forward in a frame, so a trail follows the true path
  // rather than a straight chord across a fast scroll.
  var MAX_RECORDED = MAX_STEPS_PER_FRAME + 1;
  var recorded = new Float32Array(MAX_RECORDED * COUNT * 2);
  var recordedCount = 0;
  var recording = false;

  function recordBobs() {
    if (!recording || recordedCount >= MAX_RECORDED) return;
    var base = recordedCount * COUNT * 2;
    for (var p = 0; p < COUNT; p++) {
      var i = p * 4;
      recorded[base + p * 2] = Math.sin(state[i]) + Math.sin(state[i + 1]);
      recorded[base + p * 2 + 1] = Math.cos(state[i]) + Math.cos(state[i + 1]);
    }
    recordedCount++;
  }

  function energy(t1, t2, w1, w2) {
    return w1 * w1 + 0.5 * w2 * w2 + w1 * w2 * Math.cos(t1 - t2) -
      2 * GRAVITY * Math.cos(t1) - GRAVITY * Math.cos(t2);
  }

  // Angular accelerations for equal masses and lengths.
  var acc = new Float64Array(2);
  function accelerate(t1, t2, w1, w2) {
    var d = t1 - t2;
    var s = Math.sin(d);
    var co = Math.cos(d);
    var den = 3 - Math.cos(2 * d);
    acc[0] = (-3 * GRAVITY * Math.sin(t1) - GRAVITY * Math.sin(t1 - 2 * t2) -
      2 * s * (w2 * w2 + w1 * w1 * co)) / den;
    acc[1] = (2 * s * (2 * w1 * w1 + 2 * GRAVITY * Math.cos(t1) + w2 * w2 * co)) / den;
  }

  function rk4(i) {
    var t1 = state[i], t2 = state[i + 1], w1 = state[i + 2], w2 = state[i + 3];
    var h = DT / 2;
    accelerate(t1, t2, w1, w2);
    var a1 = acc[0], b1 = acc[1];
    accelerate(t1 + h * w1, t2 + h * w2, w1 + h * a1, w2 + h * b1);
    var a2 = acc[0], b2 = acc[1];
    var w1b = w1 + h * a1, w2b = w2 + h * b1;
    accelerate(t1 + h * w1b, t2 + h * w2b, w1 + h * a2, w2 + h * b2);
    var a3 = acc[0], b3 = acc[1];
    var w1c = w1 + h * a2, w2c = w2 + h * b2;
    var w1d = w1 + DT * a3, w2d = w2 + DT * b3;
    accelerate(t1 + DT * w1c, t2 + DT * w2c, w1d, w2d);
    var a4 = acc[0], b4 = acc[1];
    state[i] = t1 + (DT / 6) * (w1 + 2 * w1b + 2 * w1c + w1d);
    state[i + 1] = t2 + (DT / 6) * (w2 + 2 * w2b + 2 * w2c + w2d);
    state[i + 2] = w1 + (DT / 6) * (a1 + 2 * a2 + 2 * a3 + a4);
    state[i + 3] = w2 + (DT / 6) * (b1 + 2 * b2 + 2 * b3 + b4);
  }

  function reset() {
    for (var p = 0; p < COUNT; p++) {
      var i = p * 4;
      state[i] = START_UPPER;
      state[i + 1] = START_LOWER + (p - (COUNT - 1) / 2) * NEIGHBOUR_GAP;
      state[i + 2] = 0;
      state[i + 3] = 0;
      initialEnergy[p] = energy(state[i], state[i + 1], 0, 0);
    }
    step = 0;
    snapshots[0] = state.slice();
  }

  function stepForward() {
    for (var i = 0; i < state.length; i += 4) rk4(i);
    step++;
    recordBobs();
    if (step % SNAPSHOT_EVERY === 0 && !snapshots[step / SNAPSHOT_EVERY]) {
      snapshots[step / SNAPSHOT_EVERY] = state.slice();
    }
  }

  // Move to an exact step, going back through the saved states if needed.
  function seek(target) {
    if (target < step) {
      var k = Math.floor(target / SNAPSHOT_EVERY);
      while (!snapshots[k]) k--;
      state.set(snapshots[k]);
      step = k * SNAPSHOT_EVERY;
    }
    while (step < target) stepForward();
  }

  /* ---------- Drawing ---------- */

  var width = 0;
  var height = 0;

  // How far a pendulum's arms reach over the whole run, in arm lengths from the pivot
  // (measured offline for these starting angles): the fan is sized to fit between the words
  // at the top and the readouts at the bottom, so it never runs under either.
  var REACH_UP = 1.12;
  var REACH_DOWN = 2;
  var REACH_SIDE = 2;
  var CLEARANCE = 20;
  var arm = 0;
  var pivotX = 0;
  var pivotY = 0;

  function layout() {
    var top = CLEARANCE;
    var bottom = height - CLEARANCE;
    if (!root.classList.contains('is-still') && lines.length && readoutRow) {
      // Offsets are untransformed, so a line mid-fade still counts at its resting place.
      var list = lines[0].parentNode;
      lines.forEach(function (line) {
        top = Math.max(top, list.offsetTop + line.offsetTop + line.offsetHeight + CLEARANCE);
      });
      bottom = readoutRow.offsetTop - CLEARANCE;
    }
    var span = Math.max(0, bottom - top);
    arm = Math.max(0, Math.min(span / (REACH_UP + REACH_DOWN), (width / 2 - CLEARANCE) / REACH_SIDE));
    pivotX = width / 2;
    pivotY = top + REACH_UP * arm + (span - (REACH_UP + REACH_DOWN) * arm) / 2;
  }

  function resize() {
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var rect = canvas.getBoundingClientRect();
    width = rect.width;
    height = rect.height;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // The trail layer matches the canvas pixel for pixel; it starts black and is
    // added onto the frame, so black contributes nothing.
    trailCanvas.width = canvas.width;
    trailCanvas.height = canvas.height;
    trailCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    deviceScale = dpr;
    layout();
    sizeGlow();
    clearTrails();
  }

  // Everything the fan can light: its full reach plus room for the glow. Trails,
  // fading and bloom touch only this box, a small part of a full-screen canvas.
  var GLOW_PAD = 28;
  var box = { x: 0, y: 0, w: 1, h: 1 };
  var deviceScale = 1;

  // The glow is drawn straight into small canvases rather than read back from
  // the full frame (that readback costs about 25 ms a frame at 1440 px).
  function sizeGlow() {
    var x0 = Math.max(0, Math.floor(pivotX - REACH_SIDE * arm - GLOW_PAD));
    var y0 = Math.max(0, Math.floor(pivotY - REACH_UP * arm - GLOW_PAD));
    var x1 = Math.min(width, Math.ceil(pivotX + REACH_SIDE * arm + GLOW_PAD));
    var y1 = Math.min(height, Math.ceil(pivotY + REACH_DOWN * arm + GLOW_PAD));
    box = { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
    glowTrailCanvas.width = nearCanvas.width = Math.max(1, Math.round(box.w * BLOOM_NEAR));
    glowTrailCanvas.height = nearCanvas.height = Math.max(1, Math.round(box.h * BLOOM_NEAR));
    glowTrailCtx.setTransform(BLOOM_NEAR, 0, 0, BLOOM_NEAR, -box.x * BLOOM_NEAR, -box.y * BLOOM_NEAR);
    farCanvas.width = Math.max(1, Math.round(box.w * BLOOM_FAR));
    farCanvas.height = Math.max(1, Math.round(box.h * BLOOM_FAR));
  }

  var trailCanvas = document.createElement('canvas');
  var trailCtx = trailCanvas.getContext('2d');
  var glowTrailCanvas = document.createElement('canvas'); // the trails again, at bloom size
  var glowTrailCtx = glowTrailCanvas.getContext('2d');
  var nearCanvas = document.createElement('canvas');
  var nearCtx = nearCanvas.getContext('2d');
  var farCanvas = document.createElement('canvas');
  var farCtx = farCanvas.getContext('2d');

  function clearTrails() {
    [trailCtx, glowTrailCtx].forEach(function (c) {
      c.globalCompositeOperation = 'source-over';
      c.fillStyle = '#000';
      c.fillRect(box.x, box.y, box.w, box.h);
    });
  }

  // Add this frame's recorded path of every lower bob to one trail layer.
  function strokeTrails(c, lineWidth) {
    var stride = Math.max(1, Math.ceil((recordedCount - 1) / TRAIL_POINTS));
    c.globalCompositeOperation = 'lighter';
    c.lineWidth = lineWidth;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    for (var p = 0; p < COUNT; p++) {
      c.strokeStyle = trailColours[p];
      c.beginPath();
      for (var k = 0; k < recordedCount; k += stride) {
        var j = (k * COUNT + p) * 2;
        var x = pivotX + arm * recorded[j];
        var y = pivotY + arm * recorded[j + 1];
        if (k === 0) c.moveTo(x, y);
        else c.lineTo(x, y);
      }
      var last = ((recordedCount - 1) * COUNT + p) * 2; // always end on the current position
      c.lineTo(pivotX + arm * recorded[last], pivotY + arm * recorded[last + 1]);
      c.stroke();
    }
  }

  // Dim both trail layers, then add whatever was recorded this frame.
  function paintTrails() {
    [trailCtx, glowTrailCtx].forEach(function (c) {
      c.globalCompositeOperation = 'source-over';
      c.fillStyle = TRAIL_FADE;
      c.fillRect(box.x, box.y, box.w, box.h);
    });
    if (recordedCount < 2) return;
    strokeTrails(trailCtx, 1.2);
    if (glowOn) strokeTrails(glowTrailCtx, 4);
  }

  // Step forward to `target` while recording, and lay the path down as trail.
  function advanceWithTrail(target) {
    recordedCount = 0;
    recording = true;
    recordBobs(); // the starting point, so the trail joins last frame's end
    seek(target);
    recording = false;
    paintTrails();
    recordedCount = 0;
  }

  // Every arm and lower bob, added onto a context in its current units.
  function drawPendulums(c, lineWidth, bobSize) {
    var px = pivotX;
    var py = pivotY;
    c.globalCompositeOperation = 'lighter';
    c.lineWidth = lineWidth;
    c.lineJoin = 'round';
    for (var p = 0; p < COUNT; p++) {
      var i = p * 4;
      var x1 = px + arm * Math.sin(state[i]);
      var y1 = py + arm * Math.cos(state[i]);
      var x2 = x1 + arm * Math.sin(state[i + 1]);
      var y2 = y1 + arm * Math.cos(state[i + 1]);
      c.strokeStyle = armColours[p];
      c.beginPath();
      c.moveTo(px, py);
      c.lineTo(x1, y1);
      c.lineTo(x2, y2);
      c.stroke();
      c.fillStyle = bobColours[p];
      c.fillRect(x2 - bobSize / 2, y2 - bobSize / 2, bobSize, bobSize);
    }
  }

  // Bloom: the scene redrawn small and blurry by upscaling, added onto the frame.
  function bloom() {
    nearCtx.setTransform(1, 0, 0, 1, 0, 0);
    nearCtx.globalCompositeOperation = 'copy';
    nearCtx.drawImage(glowTrailCanvas, 0, 0);
    nearCtx.setTransform(BLOOM_NEAR, 0, 0, BLOOM_NEAR, -box.x * BLOOM_NEAR, -box.y * BLOOM_NEAR);
    drawPendulums(nearCtx, 4, 8);
    farCtx.globalCompositeOperation = 'copy';
    farCtx.drawImage(nearCanvas, 0, 0, farCanvas.width, farCanvas.height);
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = BLOOM_NEAR_ALPHA;
    ctx.drawImage(nearCanvas, box.x, box.y, box.w, box.h);
    ctx.globalAlpha = BLOOM_FAR_ALPHA;
    ctx.drawImage(farCanvas, box.x, box.y, box.w, box.h);
    ctx.globalAlpha = 1;
  }

  function draw() {
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, width, height);

    // Additive light: while the pendulums overlap, their colours sum to white.
    ctx.globalCompositeOperation = 'lighter';
    var d = deviceScale;
    ctx.drawImage(trailCanvas, box.x * d, box.y * d, box.w * d, box.h * d, box.x, box.y, box.w, box.h);
    drawPendulums(ctx, 1.1, 2.4);
    if (glowOn) bloom();

    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = PIVOT;
    ctx.beginPath();
    ctx.arc(pivotX, pivotY, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }

  /* ---------- Readouts ---------- */

  var SUPERSCRIPT = '⁰¹²³⁴⁵⁶⁷⁸⁹';

  function scientific(value) {
    if (value >= 0.1) return value.toFixed(2);
    var exponent = Math.floor(Math.log10(value));
    var mantissa = value / Math.pow(10, exponent);
    var digits = String(Math.abs(exponent)).replace(/\d/g, function (d) {
      return SUPERSCRIPT[d];
    });
    return mantissa.toFixed(1) + ' × 10' + (exponent < 0 ? '⁻' : '') + digits;
  }

  // Spread of the lower arm's angle across the fan (a standard deviation), in radians.
  function spread() {
    var sx = 0;
    var sy = 0;
    for (var i = 1; i < state.length; i += 4) {
      sx += Math.cos(state[i]);
      sy += Math.sin(state[i]);
    }
    var r = Math.min(1, Math.sqrt(sx * sx + sy * sy) / COUNT);
    if (r < 1 - 1e-9) return Math.sqrt(-2 * Math.log(r)); // circular standard deviation
    // Too tight for the circular formula in double precision: plain standard deviation.
    var mean = 0;
    for (var j = 1; j < state.length; j += 4) mean += state[j];
    mean /= COUNT;
    var sum = 0;
    for (var k = 1; k < state.length; k += 4) sum += (state[k] - mean) * (state[k] - mean);
    return Math.sqrt(sum / COUNT);
  }

  function worstEnergyError() {
    var worst = 0;
    for (var p = 0; p < COUNT; p++) {
      var i = p * 4;
      var e = energy(state[i], state[i + 1], state[i + 2], state[i + 3]);
      worst = Math.max(worst, Math.abs((e - initialEnergy[p]) / initialEnergy[p]));
    }
    return worst;
  }

  function updateReadouts() {
    readTime.textContent = (step * DT).toFixed(1) + ' s';
    readSpread.textContent = scientific(spread()) + ' rad';
    readEnergy.textContent = (worstEnergyError() * 100).toFixed(4) + '%';
  }

  /* ---------- Scroll ---------- */

  // The narrative lines share the scroll with time: each owns a window of progress.
  // The last line waits for the fan to burst, and the end of time leaves a short hold.
  var LINE_WINDOWS = [[0, 0.17], [0.2, 0.4], [0.43, 0.72], [0.8, 1.01]];
  var TIME_ENDS_AT = 0.92;

  function progress() {
    var rect = root.getBoundingClientRect();
    var travel = rect.height - window.innerHeight;
    if (travel <= 0) return 1;
    return Math.min(1, Math.max(0, -rect.top / travel));
  }

  function updateLines(p) {
    lines.forEach(function (line, n) {
      var win = LINE_WINDOWS[n] || [0, 1];
      line.classList.toggle('is-active', p >= win[0] && p < win[1]);
    });
  }

  var running = false;
  var frameId = 0;
  var settle = 0;
  var lastStep = -1;
  var smoothStep = 0; // eased position in time, in fractional steps
  var lastFrameTime = 0;

  var tickDebt = 0;
  var previousFrame = 0;

  var glowOn = true;
  var drewLastTick = false;
  var frameMsAverage = 0;
  var frameSamples = 0;

  // Watch the interval between drawn ticks; a sustained slow average turns the glow off.
  function watchFrameRate(ms) {
    if (!glowOn || !drewLastTick) return;
    frameMsAverage = frameSamples ? frameMsAverage * 0.9 + ms * 0.1 : ms;
    frameSamples++;
    if (frameSamples > SLOW_SAMPLES && frameMsAverage > SLOW_FRAME_MS) glowOn = false;
  }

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

  // Scroll arrives in jumps (a wheel notch is ~100 px), so time eases toward the
  // scroll position instead of leaping to it: the swing stays fluid at any scroll speed.
  function frame(now) {
    if (!running) return;
    if (!isTickDue(now)) {
      frameId = requestAnimationFrame(frame);
      return;
    }
    var elapsed = lastFrameTime ? Math.min(0.1, (now - lastFrameTime) / 1000) : 1 / 60;
    if (lastFrameTime) watchFrameRate(now - lastFrameTime);
    lastFrameTime = now;
    var p = progress();
    updateLines(p);
    var target = Math.min(1, p / TIME_ENDS_AT) * TOTAL_STEPS;
    smoothStep += (target - smoothStep) * (1 - Math.exp(-elapsed / EASE_SECONDS));
    if (Math.abs(target - smoothStep) < 0.5) smoothStep = target;
    var next = Math.round(smoothStep);
    var trailsPainted = false;
    if (next !== step) {
      if (next > step) {
        // Forward: record the path and lay it down as trail.
        advanceWithTrail(Math.min(next, step + MAX_STEPS_PER_FRAME));
        trailsPainted = true;
      } else {
        // Rewinding draws no new trail; the old one keeps fading.
        seek(Math.max(next, step - MAX_STEPS_PER_FRAME));
      }
      if (step !== next) smoothStep = step; // hit the per-frame cap: ease on from here
    }
    if (step !== lastStep) {
      lastStep = step;
      settle = SETTLE_FRAMES;
      updateReadouts();
    }
    drewLastTick = settle > 0;
    if (settle > 0) {
      settle--;
      if (!trailsPainted) paintTrails(); // nothing recorded: fade only
      if (settle === 0) clearTrails(); // drop the faint residue 8-bit fading leaves
      draw();
    }
    frameId = requestAnimationFrame(frame);
  }

  function start() {
    if (running || motionOff) return;
    running = true;
    settle = SETTLE_FRAMES;
    lastFrameTime = 0;
    previousFrame = 0;
    frameId = requestAnimationFrame(frame);
  }

  function stop() {
    running = false;
    cancelAnimationFrame(frameId);
  }

  reset();

  var visible = false;

  // Motion off: one still, the fan after it has come apart, every line shown
  // at once, and scrolling no longer moves time. Motion on: the scroll story.
  function applyMotion() {
    motionOff = motionIsOff();
    root.classList.toggle('is-still', motionOff);
    resize();
    if (motionOff) {
      stop();
      lines.forEach(function (line) { line.classList.add('is-active'); });
      // The still keeps a fading tail: the last few chunks of steps laid down
      // as trail, each chunk dimmed by the ones after it.
      seek(TOTAL_STEPS - STILL_TRAIL_CHUNKS * STILL_TRAIL_STEPS);
      clearTrails();
      for (var c = 1; c <= STILL_TRAIL_CHUNKS; c++) {
        advanceWithTrail(TOTAL_STEPS - (STILL_TRAIL_CHUNKS - c) * STILL_TRAIL_STEPS);
      }
      smoothStep = step;
      lastStep = step;
      draw();
      updateReadouts();
      return;
    }
    clearTrails();
    draw();
    updateReadouts();
    if (visible) start();
  }

  window.addEventListener('resize', function () {
    resize();
    draw();
    settle = SETTLE_FRAMES;
  });

  document.addEventListener('motionchange', applyMotion);
  applyMotion();

  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) {
      visible = entries[0].isIntersecting;
      if (visible) start();
      else stop();
    }).observe(root);
  } else {
    visible = true;
    start();
  }
})();
