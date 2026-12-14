/**
 * Physiverse chaos fan: four hundred double pendulums, each released one
 * billionth of a radian from its neighbour, integrated with RK4. Scrolling
 * through the pinned section scrubs simulated time, so the fan holds together
 * as one white pendulum and then breaks apart into colour.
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
  var SETTLE_FRAMES = 24; // frames to keep drawing after time stops, so trails fade out
  var TRAIL_FADE = 'rgba(0, 0, 0, 0.24)';
  var LINE_ALPHA = 0.32;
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

  // Set in <head>: the system setting, overridden by the hero's play/pause button.
  var prefersReducedMotion = document.documentElement.getAttribute('data-motion') === 'off';

  // State per pendulum, packed: [θ1, θ2, ω1, ω2] × COUNT.
  var state = new Float64Array(COUNT * 4);
  var initialEnergy = new Float64Array(COUNT);
  var snapshots = [];
  var step = 0;

  var colours = [];
  for (var c = 0; c < COUNT; c++) {
    var hue = (190 + (230 * c) / (COUNT - 1)) % 360;
    colours.push('hsla(' + hue.toFixed(1) + ', 100%, 64%, ' + LINE_ALPHA + ')');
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
    if (!root.classList.contains('is-still')) {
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
    layout();
  }

  function draw(fade) {
    var px = pivotX;
    var py = pivotY;

    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = fade ? TRAIL_FADE : '#000';
    ctx.fillRect(0, 0, width, height);

    // Additive light: while the pendulums overlap, their colours sum to white.
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineWidth = 1.3;
    ctx.lineJoin = 'round';
    for (var p = 0; p < COUNT; p++) {
      var i = p * 4;
      var x1 = px + arm * Math.sin(state[i]);
      var y1 = py + arm * Math.cos(state[i]);
      var x2 = x1 + arm * Math.sin(state[i + 1]);
      var y2 = y1 + arm * Math.cos(state[i + 1]);
      ctx.strokeStyle = colours[p];
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.fillStyle = colours[p];
      ctx.fillRect(x2 - 1.5, y2 - 1.5, 3, 3);
    }

    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#f5f5f7';
    ctx.beginPath();
    ctx.arc(px, py, 3, 0, Math.PI * 2);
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
    lastFrameTime = now;
    var p = progress();
    updateLines(p);
    var target = Math.min(1, p / TIME_ENDS_AT) * TOTAL_STEPS;
    smoothStep += (target - smoothStep) * (1 - Math.exp(-elapsed / EASE_SECONDS));
    if (Math.abs(target - smoothStep) < 0.5) smoothStep = target;
    var next = Math.round(smoothStep);
    if (next !== step) {
      seek(next > step
        ? Math.min(next, step + MAX_STEPS_PER_FRAME)
        : Math.max(next, step - MAX_STEPS_PER_FRAME));
      if (step !== next) smoothStep = step; // hit the per-frame cap: ease on from here
    }
    if (step !== lastStep) {
      lastStep = step;
      settle = SETTLE_FRAMES;
      updateReadouts();
    }
    if (settle > 0) {
      settle--;
      draw(true);
    }
    frameId = requestAnimationFrame(frame);
  }

  function start() {
    if (running) return;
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

  if (prefersReducedMotion) {
    // One still: the fan after it has come apart, every line shown at once.
    root.classList.add('is-still');
    lines.forEach(function (line) { line.classList.add('is-active'); });
    resize();
    seek(TOTAL_STEPS);
    draw(false);
    updateReadouts();
    window.addEventListener('resize', function () {
      resize();
      draw(false);
    });
    return;
  }

  resize();
  draw(false);
  updateReadouts();

  window.addEventListener('resize', function () {
    resize();
    draw(false);
    settle = SETTLE_FRAMES;
  });

  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) {
      if (entries[0].isIntersecting) start();
      else stop();
    }).observe(root);
  } else {
    start();
  }
})();
