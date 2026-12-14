/**
 * One Kepler orbit (a = 1, e = 0.6, GM = 1) integrated three ways with the same
 * time step: explicit Euler, classical RK4 and Yoshida's 4th-order symplectic
 * method. Each panel shows its trail against the exact ellipse and the
 * relative energy error, so the difference between the methods is visible.
 */
(function () {
  'use strict';

  var root = document.querySelector('[data-orbits]');
  if (!root) return;

  var ECCENTRICITY = 0.6;
  var PERIAPSIS = 1 - ECCENTRICITY;
  var PERIAPSIS_SPEED = Math.sqrt((1 + ECCENTRICITY) / (1 - ECCENTRICITY));
  var ENERGY_EXACT = -0.5; // −GM / 2a
  var SEMI_MINOR = Math.sqrt(1 - ECCENTRICITY * ECCENTRICITY);
  var DT = 0.04;
  var STEPS_PER_FRAME = 2;
  var TRAIL_LENGTH = 700;
  var ESCAPE_RADIUS = 3.2;
  var ESCAPED_PAUSE_FRAMES = 90;
  var VIEW_CENTER_X = -0.6;
  var VIEW_SPAN = 3.6;
  var STATIC_STEPS = 900;
  // Screens up to about 100 Hz advance every frame. Faster ones (120 Hz and up)
  // call requestAnimationFrame more often, so they are held to 60 updates a
  // second: the motion keeps its designed pace and a 60 Hz screen's CPU cost.
  var TICK_MS = 1000 / 60;
  var FAST_FRAME_MS = 9.5;
  var TICK_SLACK_MS = 3; // absorbs frame jitter on a high-refresh screen

  var CBRT2 = Math.cbrt(2);
  var Y_W1 = 1 / (2 - CBRT2);
  var Y_W0 = -CBRT2 / (2 - CBRT2);
  var Y_C = [Y_W1 / 2, (Y_W0 + Y_W1) / 2, (Y_W0 + Y_W1) / 2, Y_W1 / 2];
  var Y_D = [Y_W1, Y_W0, Y_W1];

  // Set in <head>: the system setting, overridden by the hero's play/pause button.
  var prefersReducedMotion = document.documentElement.getAttribute('data-motion') === 'off';

  function acceleration(x, y) {
    var r2 = x * x + y * y;
    var inv = -1 / (r2 * Math.sqrt(r2));
    return [inv * x, inv * y];
  }

  function derivative(x, y, vx, vy) {
    var a = acceleration(x, y);
    return [vx, vy, a[0], a[1]];
  }

  var steppers = {
    euler: function (s) {
      var a = acceleration(s.x, s.y);
      s.x += s.vx * DT;
      s.y += s.vy * DT;
      s.vx += a[0] * DT;
      s.vy += a[1] * DT;
    },
    rk4: function (s) {
      var h = DT / 2;
      var k1 = derivative(s.x, s.y, s.vx, s.vy);
      var k2 = derivative(s.x + k1[0] * h, s.y + k1[1] * h, s.vx + k1[2] * h, s.vy + k1[3] * h);
      var k3 = derivative(s.x + k2[0] * h, s.y + k2[1] * h, s.vx + k2[2] * h, s.vy + k2[3] * h);
      var k4 = derivative(s.x + k3[0] * DT, s.y + k3[1] * DT, s.vx + k3[2] * DT, s.vy + k3[3] * DT);
      s.x += (DT / 6) * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]);
      s.y += (DT / 6) * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]);
      s.vx += (DT / 6) * (k1[2] + 2 * k2[2] + 2 * k3[2] + k4[2]);
      s.vy += (DT / 6) * (k1[3] + 2 * k2[3] + 2 * k3[3] + k4[3]);
    },
    yoshida: function (s) {
      for (var i = 0; i < 4; i++) {
        s.x += Y_C[i] * s.vx * DT;
        s.y += Y_C[i] * s.vy * DT;
        if (i < 3) {
          var a = acceleration(s.x, s.y);
          s.vx += Y_D[i] * a[0] * DT;
          s.vy += Y_D[i] * a[1] * DT;
        }
      }
    }
  };

  function initialState() {
    return { x: PERIAPSIS, y: 0, vx: 0, vy: PERIAPSIS_SPEED };
  }

  function energy(s) {
    return 0.5 * (s.vx * s.vx + s.vy * s.vy) - 1 / Math.sqrt(s.x * s.x + s.y * s.y);
  }

  var panels = Array.prototype.map.call(root.querySelectorAll('[data-orbit]'), function (el) {
    var canvas = el.querySelector('canvas');
    return {
      method: el.getAttribute('data-orbit'),
      canvas: canvas,
      ctx: canvas.getContext('2d'),
      readout: el.querySelector('[data-readout]'),
      state: initialState(),
      trail: new Float32Array(TRAIL_LENGTH * 2),
      head: 0,
      count: 0,
      escapedFrames: -1,
      size: 0
    };
  });

  function resetPanel(panel) {
    panel.state = initialState();
    panel.head = 0;
    panel.count = 0;
    panel.escapedFrames = -1;
  }

  function resize() {
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    panels.forEach(function (panel) {
      var size = panel.canvas.getBoundingClientRect().width;
      panel.size = size;
      panel.canvas.width = Math.round(size * dpr);
      panel.canvas.height = Math.round(size * dpr);
      panel.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    });
  }

  function advance(panel) {
    if (panel.escapedFrames >= 0) return;
    steppers[panel.method](panel.state);
    var s = panel.state;
    if (s.x * s.x + s.y * s.y > ESCAPE_RADIUS * ESCAPE_RADIUS) {
      panel.escapedFrames = 0;
      return;
    }
    panel.trail[panel.head * 2] = s.x;
    panel.trail[panel.head * 2 + 1] = s.y;
    panel.head = (panel.head + 1) % TRAIL_LENGTH;
    panel.count = Math.min(TRAIL_LENGTH, panel.count + 1);
  }

  function updateReadout(panel) {
    if (!panel.readout) return;
    if (panel.escapedFrames >= 0) {
      panel.readout.textContent = 'Escaped the orbit';
      return;
    }
    var error = ((energy(panel.state) - ENERGY_EXACT) / Math.abs(ENERGY_EXACT)) * 100;
    var magnitude = Math.abs(error);
    var digits = magnitude < 0.01 ? 4 : magnitude < 1 ? 3 : 1;
    panel.readout.textContent = 'Energy error ' + (error >= 0 ? '+' : '−') + magnitude.toFixed(digits) + '%';
  }

  function draw(panel) {
    var ctx = panel.ctx;
    var size = panel.size;
    var scale = size / VIEW_SPAN;
    var cx = size / 2 - VIEW_CENTER_X * scale;
    var cy = size / 2;

    ctx.clearRect(0, 0, size, size);

    // The exact orbit, for reference.
    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = 'rgba(134, 134, 139, 0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.ellipse(cx - ECCENTRICITY * scale, cy, scale, SEMI_MINOR * scale, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // The attracting body.
    ctx.fillStyle = '#f5f5f7';
    ctx.beginPath();
    ctx.arc(cx, cy, 2.5, 0, Math.PI * 2);
    ctx.fill();

    // Trail, oldest first, fading in.
    var start = (panel.head - panel.count + TRAIL_LENGTH) % TRAIL_LENGTH;
    var BATCHES = 8;
    var perBatch = Math.ceil(panel.count / BATCHES);
    ctx.lineWidth = 1.4;
    for (var b = 0; b < BATCHES; b++) {
      var from = b * perBatch;
      var to = Math.min(panel.count - 1, from + perBatch);
      if (to <= from) continue;
      ctx.strokeStyle = 'rgba(245, 245, 247, ' + (0.12 + (0.88 * (b + 1)) / BATCHES).toFixed(2) + ')';
      ctx.beginPath();
      for (var i = from; i <= to; i++) {
        var j = ((start + i) % TRAIL_LENGTH) * 2;
        var px = cx + panel.trail[j] * scale;
        var py = cy - panel.trail[j + 1] * scale;
        if (i === from) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }

    if (panel.escapedFrames < 0) {
      ctx.fillStyle = '#2997ff';
      ctx.beginPath();
      ctx.arc(cx + panel.state.x * scale, cy - panel.state.y * scale, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }

    updateReadout(panel);
  }

  var running = false;
  var frameId = 0;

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

  function frame(now) {
    if (!running) return;
    if (!isTickDue(now)) {
      frameId = requestAnimationFrame(frame);
      return;
    }
    panels.forEach(function (panel) {
      if (panel.escapedFrames >= 0 && ++panel.escapedFrames > ESCAPED_PAUSE_FRAMES) resetPanel(panel);
      for (var s = 0; s < STEPS_PER_FRAME; s++) advance(panel);
      draw(panel);
    });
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

  function renderStill() {
    panels.forEach(function (panel) {
      for (var s = 0; s < STATIC_STEPS; s++) advance(panel);
      draw(panel);
    });
  }

  var restart = root.querySelector('[data-orbit-restart]');
  if (restart) {
    restart.addEventListener('click', function () {
      panels.forEach(resetPanel);
      if (prefersReducedMotion) renderStill();
    });
  }

  window.addEventListener('resize', function () {
    resize();
    if (!running) panels.forEach(draw);
  });

  resize();
  if (prefersReducedMotion) {
    renderStill();
  } else if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) {
      if (entries[0].isIntersecting) start();
      else stop();
    }).observe(root);
  } else {
    start();
  }
})();
