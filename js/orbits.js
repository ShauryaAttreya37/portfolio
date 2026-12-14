/**
 * One Kepler orbit (a = 1, e = 0.6, GM = 1) integrated three ways with the same
 * time step: explicit Euler, classical RK4 and Yoshida's 4th-order symplectic
 * method. All three paths share one canvas and one set of axes, against the
 * exact ellipse (dashed), so the difference between the methods is visible
 * where they separate.
 *
 * Light on black. Colours are stops of the computed Michel-Lévy sequence
 * (js/palette.js): Euler first-order red (the page's magenta), RK4 second-order
 * blue, Yoshida second-order green. Each path is a glowing line whose tail fades
 * out, with a bright body and a soft halo at its head; the exact ellipse is a
 * faint dashed white guide. Each readout row gets its path's colour through --c.
 *
 * Keyboard: the canvas is focusable; Space pauses or resumes, R restarts.
 * Motion: with <html data-motion="off"> (system setting or the site's pause
 * toggle, announced by motion.js as a `motionchange` event) the figure holds
 * a still frame and resumes when motion is turned back on.
 */
(function () {
  'use strict';

  var root = document.querySelector('[data-orbits]');
  if (!root) return;
  var canvas = root.querySelector('[data-orbit-canvas]');
  if (!canvas) return;
  var ctx = canvas.getContext('2d');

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
  var VIEW_CENTER_X = -0.6; // the ellipse's centre; the attracting body is at 0
  // The view is fitted so the exact ellipse fills 70% of the canvas height, or
  // 90% of its width on a narrow canvas. A path that leaves the frame ends there.
  var FILL_HEIGHT = 0.7;
  var FILL_WIDTH = 0.9;
  var FRAME_MARGIN_PX = 6;
  var FALLBACK_ASPECT = 0.625; // height / width if the CSS gives no height
  var STATIC_STEPS = 900;
  var TRAIL_BATCHES = 16;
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

  // Michel-Lévy stops by name, with their computed hex as the fallback.
  function stopHex(name, fallback) {
    var stops = (window.FRINGE && window.FRINGE.stops) || [];
    for (var i = 0; i < stops.length; i++) if (stops[i].name === name) return stops[i].hex;
    return fallback;
  }
  var METHOD_COLOUR = {
    euler: stopHex('first-order red', '#AB3B63'),
    rk4: stopHex('second-order blue', '#009FFF'),
    yoshida: stopHex('second-order green', '#91F8D7')
  };
  var INK = '#f5f5f7';
  var GUIDE = 'rgba(255, 255, 255, 0.2)'; // the exact ellipse: a faint dashed white line

  // Glow: each path is stroked three times, wide and faint, medium, then a thin
  // core mixed toward white, all added onto black. The tail fades to nothing
  // over TRAIL_BATCHES pieces, oldest first.
  var GLOW_PASSES = [
    { width: 8, alpha: 0.06, core: false },
    { width: 3.2, alpha: 0.2, core: false },
    { width: 1.4, alpha: 0.95, core: true }
  ];
  // Share of white in the core line: more for a dark colour, so Euler's deep
  // magenta reads as bright as RK4's blue and Yoshida's pale green.
  var CORE_WHITE_MIN = 0.35;
  var CORE_WHITE_MAX = 0.7;
  var HEAD_WHITE = 0.75; // share of white in the body's centre
  var HALO_RADIUS = 16;
  var TAIL_CURVE = 1.6; // > 1: the tail stays faint longer, then brightens toward the head

  function rgb(hex) {
    var n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function toWhite(c, share, alpha) {
    return 'rgb(' + Math.round(c[0] + (255 - c[0]) * share) + ' ' +
      Math.round(c[1] + (255 - c[1]) * share) + ' ' +
      Math.round(c[2] + (255 - c[2]) * share) + ' / ' + alpha + ')';
  }

  function motionIsOff() {
    return document.documentElement.getAttribute('data-motion') === 'off';
  }
  var motionOff = motionIsOff();

  /* ---------- Physics ---------- */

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

  /* ---------- Paths ---------- */

  var paths = Array.prototype.map.call(root.querySelectorAll('[data-orbit]'), function (row) {
    var method = row.getAttribute('data-orbit');
    var colour = METHOD_COLOUR[method] || INK;
    row.style.setProperty('--c', colour);
    var c = rgb(colour);
    var luma = (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255;
    var coreWhite = CORE_WHITE_MAX - (CORE_WHITE_MAX - CORE_WHITE_MIN) * luma;
    return {
      method: method,
      colour: colour,
      glow: toWhite(c, 0, 1),
      core: toWhite(c, coreWhite, 1),
      head: toWhite(c, HEAD_WHITE, 1),
      haloIn: toWhite(c, 0, 0.55),
      haloOut: toWhite(c, 0, 0),
      readout: row.querySelector('[data-readout]'),
      state: initialState(),
      trail: new Float32Array(TRAIL_LENGTH * 2),
      head: 0,
      count: 0,
      orbits: 0,
      escapedFrames: -1
    };
  }).filter(function (path) {
    return Boolean(steppers[path.method]);
  });

  function resetPath(path) {
    path.state = initialState();
    path.head = 0;
    path.count = 0;
    path.orbits = 0;
    path.escapedFrames = -1;
  }

  function outOfFrame(s) {
    return Math.abs(s.x - VIEW_CENTER_X) > view.halfWidth || Math.abs(s.y) > view.halfHeight;
  }

  function advance(path) {
    if (path.escapedFrames >= 0) return;
    var previousY = path.state.y;
    steppers[path.method](path.state);
    var s = path.state;
    // One revolution is complete each time the body crosses the +x axis going up.
    if (previousY < 0 && s.y >= 0 && s.x > 0) path.orbits++;
    if (outOfFrame(s) || s.x * s.x + s.y * s.y > ESCAPE_RADIUS * ESCAPE_RADIUS) {
      path.escapedFrames = 0;
      return;
    }
    path.trail[path.head * 2] = s.x;
    path.trail[path.head * 2 + 1] = s.y;
    path.head = (path.head + 1) % TRAIL_LENGTH;
    path.count = Math.min(TRAIL_LENGTH, path.count + 1);
  }

  function formatError(path) {
    var error = ((energy(path.state) - ENERGY_EXACT) / Math.abs(ENERGY_EXACT)) * 100;
    var magnitude = Math.abs(error);
    var digits = magnitude < 0.01 ? 4 : magnitude < 1 ? 3 : 1;
    return (error >= 0 ? '+' : '−') + magnitude.toFixed(digits) + '%';
  }

  function updateReadout(path) {
    if (!path.readout) return;
    var status;
    var bound = energy(path.state) < 0;
    // Leaving the frame is not escape: Euler leaves it with its energy still negative.
    if (path.escapedFrames >= 0) status = bound ? 'left the frame' : 'escaped';
    else status = bound ? 'bound' : 'unbound';
    path.readout.textContent =
      'energy error ' + formatError(path) + ', orbit ' + path.orbits + ', ' + status;
  }

  /* ---------- Drawing ---------- */

  var width = 0;
  var height = 0;

  function resize() {
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var rect = canvas.getBoundingClientRect();
    width = rect.width;
    height = rect.height > 1 ? rect.height : rect.width * FALLBACK_ASPECT;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    fitView();
  }

  // Pixels per model unit, the attracting body's position, and the frame's
  // half-extents in model units (inset by a margin) for the out-of-frame test.
  var view = { scale: 1, cx: 0, cy: 0, halfWidth: Infinity, halfHeight: Infinity };

  function fitView() {
    var scale = Math.min((height * FILL_HEIGHT) / (2 * SEMI_MINOR), (width * FILL_WIDTH) / 2);
    if (!(scale > 0)) return;
    view = {
      scale: scale,
      cx: width / 2 - VIEW_CENTER_X * scale,
      cy: height / 2,
      halfWidth: (width / 2 - FRAME_MARGIN_PX) / scale,
      halfHeight: (height / 2 - FRAME_MARGIN_PX) / scale
    };
  }

  function tracePiece(path, start, from, to, scale, cx, cy) {
    ctx.beginPath();
    for (var i = from; i <= to; i++) {
      var j = ((start + i) % TRAIL_LENGTH) * 2;
      var px = cx + path.trail[j] * scale;
      var py = cy - path.trail[j + 1] * scale;
      if (i === from) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
  }

  function drawTrail(path, scale, cx, cy) {
    var start = (path.head - path.count + TRAIL_LENGTH) % TRAIL_LENGTH;
    var perBatch = Math.ceil(path.count / TRAIL_BATCHES);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (var b = 0; b < TRAIL_BATCHES; b++) {
      var from = b * perBatch;
      var to = Math.min(path.count - 1, from + perBatch); // shares a point with the next piece
      if (to <= from) continue;
      var fade = Math.pow((b + 1) / TRAIL_BATCHES, TAIL_CURVE);
      tracePiece(path, start, from, to, scale, cx, cy);
      for (var g = 0; g < GLOW_PASSES.length; g++) {
        var pass = GLOW_PASSES[g];
        ctx.globalAlpha = pass.alpha * fade;
        ctx.strokeStyle = pass.core ? path.core : path.glow;
        ctx.lineWidth = pass.width;
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    if (path.escapedFrames < 0) drawBody(cx + path.state.x * scale, cy - path.state.y * scale, path);
  }

  // A bright body with a soft halo of its own colour.
  function drawBody(x, y, path) {
    var halo = ctx.createRadialGradient(x, y, 0, x, y, HALO_RADIUS);
    halo.addColorStop(0, path.haloIn);
    halo.addColorStop(1, path.haloOut);
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(x, y, HALO_RADIUS, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = path.head;
    ctx.beginPath();
    ctx.arc(x, y, 2.6, 0, Math.PI * 2);
    ctx.fill();
  }

  function draw() {
    var scale = view.scale;
    var cx = view.cx;
    var cy = view.cy;

    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, width, height);

    // The exact orbit, for reference.
    ctx.setLineDash([4, 6]);
    ctx.strokeStyle = GUIDE;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.ellipse(cx - ECCENTRICITY * scale, cy, scale, SEMI_MINOR * scale, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Additive light, so where the paths agree they sum toward white.
    ctx.globalCompositeOperation = 'lighter';

    // The attracting body: a small white point with a faint glow.
    var sun = ctx.createRadialGradient(cx, cy, 0, cx, cy, 10);
    sun.addColorStop(0, 'rgba(255, 255, 255, 0.25)');
    sun.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = sun;
    ctx.beginPath();
    ctx.arc(cx, cy, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.arc(cx, cy, 2, 0, Math.PI * 2);
    ctx.fill();

    paths.forEach(function (path) { drawTrail(path, scale, cx, cy); });
    ctx.globalCompositeOperation = 'source-over';

    paths.forEach(updateReadout);
  }

  /* ---------- Loop ---------- */

  var visible = false;
  var paused = false;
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
    if (isTickDue(now)) {
      paths.forEach(function (path) {
        if (path.escapedFrames >= 0 && ++path.escapedFrames > ESCAPED_PAUSE_FRAMES) resetPath(path);
        for (var s = 0; s < STEPS_PER_FRAME; s++) advance(path);
      });
      draw();
    }
    frameId = requestAnimationFrame(frame);
  }

  function sync() {
    var shouldRun = visible && !paused && !motionOff;
    if (shouldRun && !running) {
      running = true;
      previousFrame = 0;
      frameId = requestAnimationFrame(frame);
    } else if (!shouldRun && running) {
      running = false;
      cancelAnimationFrame(frameId);
    }
  }

  function renderStill() {
    paths.forEach(function (path) {
      for (var s = 0; s < STATIC_STEPS; s++) advance(path);
    });
    draw();
  }

  function restart() {
    paths.forEach(resetPath);
    if (motionOff || paused) renderStill();
  }

  var restartButton = root.querySelector('[data-orbit-restart]');
  if (restartButton) restartButton.addEventListener('click', restart);

  canvas.tabIndex = 0;
  canvas.setAttribute('aria-keyshortcuts', 'Space R');
  canvas.addEventListener('keydown', function (event) {
    if (event.key === ' ' || event.key === 'Spacebar') {
      event.preventDefault();
      paused = !paused;
      sync();
    } else if (event.key === 'r' || event.key === 'R') {
      event.preventDefault();
      restart();
    }
  });

  window.addEventListener('resize', function () {
    resize();
    draw();
  });

  // Turning motion off stops the loop and leaves the current frame as the still,
  // unless the figure has not run yet: then it draws the developed still instead.
  document.addEventListener('motionchange', function () {
    motionOff = motionIsOff();
    sync();
    if (motionOff && paths.every(function (path) { return path.count < 2; })) renderStill();
  });

  resize();
  if (motionOff) renderStill();
  else draw();
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) {
      visible = entries[0].isIntersecting;
      sync();
    }).observe(root);
  } else {
    visible = true;
    sync();
  }
})();
