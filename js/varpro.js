/**
 * WilliamsVarPro illustration: crack-tip refinement by variable projection.
 *
 * A synthetic mode I displacement field is sampled on a grid of DIC-like
 * points around a crack tip at the origin (crack along the negative x axis).
 * For any candidate tip position, the Williams-series coefficients enter
 * linearly, so they are solved by least squares and "profiled out"; what is
 * left is a residual that depends only on the tip position. The canvas shows
 * that profiled residual over candidate positions as a luminous contour map
 * on black (the valley glows, high residual fades to black), and a damped
 * Gauss–Newton (Levenberg–Marquardt) search walks a first guess down to the
 * minimum, trailing a comet tail. Click or tap the map to drop a new first guess, or focus
 * it and use the arrow keys (Shift for fine steps) and Enter or Space.
 */
(function () {
  'use strict';

  var canvas = document.querySelector('canvas[data-varpro]');
  if (!canvas) return;
  var ctx = canvas.getContext('2d');
  var figure = canvas.closest('figure');
  var readout = figure ? figure.querySelector('[data-varpro-readout]') : null;

  // Keyboard: the map takes focus, and the readout is announced when the walk
  // lands (aria-busy holds it back while the iterations tick by).
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown ArrowLeft ArrowRight Enter Space');
  if (readout) {
    readout.setAttribute('aria-live', 'polite');
    readout.setAttribute('aria-atomic', 'true');
  }

  var KAPPA = (3 - 0.3) / (1 + 0.3); // plane stress, ν = 0.3
  var MODE_I_TERMS = 5;
  var BASIS = MODE_I_TERMS + 3; // plus two translations and a rotation
  var GRID_POINTS = 12; // DIC points per side, over [-1, 1]
  var TRUE_COEFFS = [1.0, -0.25, 0.12, -0.04, 0.01, 0.05, -0.02, 0.01];
  var NOISE = 0.002;

  // Candidate tips cover [-SPAN, SPAN]², a close-up around the true tip: the
  // regime where a network's first guess is already near and needs refining.
  // It stays inside the nearest DIC rows (y = ±1/12): past them a row of points
  // flips sides of the crack and the residual jumps to a flat plateau.
  var SPAN = 0.075;
  var MAP_CELLS = 56;
  var CONTRAST_PERCENTILE = 1; // scale to the full range, so no corner saturates
  var MAX_STEP = SPAN * 0.35; // keeps a guess from the plateau on the map
  var DEFAULT_GUESS = [0.05, 0.032];
  var MAX_ITERATIONS = 30;
  var KEY_STEP = SPAN / 10; // one arrow press moves the guess cursor this far
  var FINE_KEY_STEP = SPAN / 40; // with Shift
  var STEP_MS = 420; // one glide between iterates
  var PULSE_MS = 1400;

  // Set in <head>: the system setting, overridden by the play/pause button,
  // which announces changes with a motionchange event (see motion.js).
  var prefersReducedMotion = document.documentElement.getAttribute('data-motion') === 'off';

  /* ---------- Synthetic measurement ---------- */

  var seed = 7;
  function random() {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  }
  function gaussian() {
    var u = Math.max(1e-12, random());
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
  }

  var points = [];
  for (var i = 0; i < GRID_POINTS; i++) {
    for (var j = 0; j < GRID_POINTS; j++) {
      points.push([-1 + (2 * (i + 0.5)) / GRID_POINTS, -1 + (2 * (j + 0.5)) / GRID_POINTS]);
    }
  }
  var rows = points.length * 2;

  // Williams-series basis at every point, for a tip at (cx, cy). Row 2k is
  // u_x at point k, row 2k + 1 is u_y. Column-major: phi[col * rows + row].
  function basis(cx, cy, phi) {
    for (var k = 0; k < points.length; k++) {
      var x = points[k][0] - cx;
      var y = points[k][1] - cy;
      var r = Math.sqrt(x * x + y * y) + 1e-9;
      var theta = Math.atan2(y, x);
      for (var n = 1; n <= MODE_I_TERMS; n++) {
        var h = n / 2;
        var rn = Math.pow(r, h);
        var sign = n % 2 === 0 ? 1 : -1;
        var col = (n - 1) * rows;
        phi[col + 2 * k] = rn * ((KAPPA + h + sign) * Math.cos(h * theta) - h * Math.cos((h - 2) * theta));
        phi[col + 2 * k + 1] = rn * ((KAPPA - h - sign) * Math.sin(h * theta) + h * Math.sin((h - 2) * theta));
      }
      var t = MODE_I_TERMS * rows;
      phi[t + 2 * k] = 1;
      phi[t + 2 * k + 1] = 0;
      phi[t + rows + 2 * k] = 0;
      phi[t + rows + 2 * k + 1] = 1;
      phi[t + 2 * rows + 2 * k] = -y;
      phi[t + 2 * rows + 2 * k + 1] = x;
    }
  }

  var phi = new Float64Array(rows * BASIS);
  var measured = new Float64Array(rows);
  basis(0, 0, phi);
  for (var row = 0; row < rows; row++) {
    var value = 0;
    for (var c = 0; c < BASIS; c++) value += phi[c * rows + row] * TRUE_COEFFS[c];
    measured[row] = value + NOISE * gaussian();
  }

  /* ---------- Variable projection ---------- */

  // Solve the small symmetric system A a = b by Cholesky; A is overwritten.
  function cholesky(A, b, n) {
    for (var i = 0; i < n; i++) {
      for (var j = 0; j <= i; j++) {
        var sum = A[i * n + j];
        for (var k = 0; k < j; k++) sum -= A[i * n + k] * A[j * n + k];
        if (i === j) A[i * n + i] = Math.sqrt(Math.max(sum, 1e-14));
        else A[i * n + j] = sum / A[j * n + j];
      }
    }
    var z = new Float64Array(n);
    for (var p = 0; p < n; p++) {
      var s = b[p];
      for (var q = 0; q < p; q++) s -= A[p * n + q] * z[q];
      z[p] = s / A[p * n + p];
    }
    for (var u = n - 1; u >= 0; u--) {
      var t = z[u];
      for (var v = u + 1; v < n; v++) t -= A[v * n + u] * z[v];
      z[u] = t / A[u * n + u];
    }
    return z;
  }

  var scratchPhi = new Float64Array(rows * BASIS);
  var normal = new Float64Array(BASIS * BASIS);
  var rhs = new Float64Array(BASIS);

  // Profiled residual vector for a candidate tip: measured − Φ a*, where a*
  // is the least-squares fit of the Williams coefficients for that tip.
  function residualVector(cx, cy, out) {
    basis(cx, cy, scratchPhi);
    for (var a = 0; a < BASIS; a++) {
      var colA = a * rows;
      var dot = 0;
      for (var r = 0; r < rows; r++) dot += scratchPhi[colA + r] * measured[r];
      rhs[a] = dot;
      for (var b = 0; b <= a; b++) {
        var colB = b * rows;
        var s = 0;
        for (var t = 0; t < rows; t++) s += scratchPhi[colA + t] * scratchPhi[colB + t];
        normal[a * BASIS + b] = s;
        normal[b * BASIS + a] = s;
      }
    }
    var coeffs = cholesky(normal, rhs, BASIS);
    var sumSq = 0;
    for (var k = 0; k < rows; k++) {
      var fit = 0;
      for (var m = 0; m < BASIS; m++) fit += scratchPhi[m * rows + k] * coeffs[m];
      var e = measured[k] - fit;
      if (out) out[k] = e;
      sumSq += e * e;
    }
    return sumSq;
  }

  // Damped Gauss–Newton on the two tip coordinates, with a finite-difference
  // Jacobian of the profiled residual vector.
  function refine(start) {
    var p = [start[0], start[1]];
    var r0 = new Float64Array(rows);
    var rx = new Float64Array(rows);
    var ry = new Float64Array(rows);
    var trial = new Float64Array(rows);
    var cost = residualVector(p[0], p[1], r0);
    var lambda = 1e-3;
    var path = [[p[0], p[1]]];
    var H = 1e-4;
    for (var it = 0; it < MAX_ITERATIONS; it++) {
      residualVector(p[0] + H, p[1], rx);
      residualVector(p[0], p[1] + H, ry);
      var a = 0;
      var b = 0;
      var d = 0;
      var gx = 0;
      var gy = 0;
      for (var k = 0; k < rows; k++) {
        var jx = (rx[k] - r0[k]) / H;
        var jy = (ry[k] - r0[k]) / H;
        a += jx * jx;
        b += jx * jy;
        d += jy * jy;
        gx += jx * r0[k];
        gy += jy * r0[k];
      }
      var accepted = false;
      for (var tries = 0; tries < 12 && !accepted; tries++) {
        var A = a * (1 + lambda);
        var D = d * (1 + lambda);
        var det = A * D - b * b;
        var dx = -(D * gx - b * gy) / det;
        var dy = -(A * gy - b * gx) / det;
        var length = Math.sqrt(dx * dx + dy * dy);
        if (length > MAX_STEP) {
          dx *= MAX_STEP / length;
          dy *= MAX_STEP / length;
        }
        var nextCost = residualVector(p[0] + dx, p[1] + dy, trial);
        if (nextCost < cost) {
          p = [p[0] + dx, p[1] + dy];
          r0.set(trial);
          var improvement = cost - nextCost;
          cost = nextCost;
          lambda = Math.max(1e-7, lambda / 3);
          path.push([p[0], p[1]]);
          accepted = true;
          if (Math.sqrt(dx * dx + dy * dy) < 1e-6 || improvement < 1e-14) return path;
        } else {
          lambda *= 4;
        }
      }
      if (!accepted) break;
    }
    return path;
  }

  /* ---------- Landscape ---------- */

  var landscape = new Float64Array((MAP_CELLS + 1) * (MAP_CELLS + 1));
  var landscapeReady = false;
  var logMin = 0;
  var logMax = 1;

  function computeLandscape(done) {
    var index = 0;
    var total = landscape.length;
    function slice() {
      var started = performance.now();
      while (index < total && performance.now() - started < 12) {
        var ix = index % (MAP_CELLS + 1);
        var iy = (index / (MAP_CELLS + 1)) | 0;
        var cx = -SPAN + (2 * SPAN * ix) / MAP_CELLS;
        var cy = SPAN - (2 * SPAN * iy) / MAP_CELLS;
        landscape[index] = Math.log10(residualVector(cx, cy, null) + 1e-12);
        index++;
      }
      if (index < total) {
        setTimeout(slice, 0);
        return;
      }
      var sorted = Array.prototype.slice.call(landscape).sort(function (p, q) {
        return p - q;
      });
      logMin = sorted[0];
      logMax = sorted[Math.floor((sorted.length - 1) * CONTRAST_PERCENTILE)];
      landscapeReady = true;
      done();
    }
    slice();
  }

  function sampleLandscape(u, v) {
    var x = u * MAP_CELLS;
    var y = v * MAP_CELLS;
    var x0 = Math.min(MAP_CELLS - 1, x | 0);
    var y0 = Math.min(MAP_CELLS - 1, y | 0);
    var tx = x - x0;
    var ty = y - y0;
    var w = MAP_CELLS + 1;
    var a = landscape[y0 * w + x0] * (1 - tx) + landscape[y0 * w + x0 + 1] * tx;
    var b = landscape[(y0 + 1) * w + x0] * (1 - tx) + landscape[(y0 + 1) * w + x0 + 1] * tx;
    return a * (1 - ty) + b * ty;
  }

  /* ---------- Drawing ---------- */

  var size = 0;
  var dpr = 1;
  var mapImage = null;
  var path = [];
  var progress = 0; // iterations walked so far, fractional while gliding
  var pulse = 0; // 0 before the walk lands, then 0 → 1 over PULSE_MS
  var animation = 0;
  var cursor = null; // keyboard guess cursor, in tip coordinates

  // Luminous ramp from the minimum outwards, through the fringe palette's
  // accent colours (js/palette.js), as [level, [r, g, b], alpha]. Alpha
  // carries the light, so high residual fades into the tile behind the map.
  var RAMP = [
    [0.0, [236, 255, 250], 1],
    [0.07, [145, 248, 215], 1], // second-order green
    [0.2, [0, 159, 255], 0.95], // second-order blue
    [0.36, [54, 41, 207], 0.8], // second-order indigo
    [0.52, [106, 0, 177], 0.5], // sensitive-tint purple
    [0.7, [171, 59, 99], 0.18], // first-order red
    [0.86, [230, 168, 12], 0.05], // first-order amber
    [1.0, [230, 168, 12], 0]
  ];
  var CONTOURS = 10;
  var CONTOUR_ALPHA = 0.1; // white hairlines
  var CONTOUR_FROM = 0.12; // inside this level the rings crowd together, so are left out
  var BLUE = '#2997ff';
  var GLOW = 'rgba(41, 151, 255, 0.85)';

  // The comet: recent positions of the walk's head, faded over COMET_MS.
  var COMET_MS = 650;
  var COMET_WIDTH = 5;

  function toScreen(p) {
    return [((p[0] + SPAN) / (2 * SPAN)) * size, ((SPAN - p[1]) / (2 * SPAN)) * size];
  }

  function fromScreen(x, y) {
    return [-SPAN + (x / size) * 2 * SPAN, SPAN - (y / size) * 2 * SPAN];
  }

  // Writes the ramp's colour at `level` into out[0..2] and its alpha into out[3].
  function shade(level, out) {
    var i = 1;
    while (i < RAMP.length - 1 && level > RAMP[i][0]) i++;
    var a = RAMP[i - 1];
    var b = RAMP[i];
    var u = Math.min(1, Math.max(0, (level - a[0]) / (b[0] - a[0])));
    u = u * u * (3 - 2 * u);
    for (var ch = 0; ch < 3; ch++) out[ch] = a[1][ch] + (b[1][ch] - a[1][ch]) * u;
    out[3] = a[2] + (b[2] - a[2]) * u;
  }

  // The profiled residual as a luminous ramp with evenly spaced white
  // hairline contours about one device pixel wide.
  function buildMap() {
    var px = Math.round(size * dpr);
    var off = document.createElement('canvas');
    off.width = px;
    off.height = px;
    var octx = off.getContext('2d');
    var img = octx.createImageData(px, px);
    var levels = new Float32Array(px * px);
    for (var y = 0; y < px; y++) {
      for (var x = 0; x < px; x++) {
        var t = (sampleLandscape(x / (px - 1), y / (px - 1)) - logMin) / (logMax - logMin);
        levels[y * px + x] = Math.min(1, Math.max(0, t));
      }
    }
    var colour = [0, 0, 0, 0];
    for (var yy = 0; yy < px; yy++) {
      for (var xx = 0; xx < px; xx++) {
        var k = yy * px + xx;
        var level = levels[k];
        var gx = (levels[k + (xx < px - 1 ? 1 : 0)] - levels[k - (xx > 0 ? 1 : 0)]) / 2;
        var gy = (levels[k + (yy < px - 1 ? px : 0)] - levels[k - (yy > 0 ? px : 0)]) / 2;
        shade(level, colour);

        var slope = Math.sqrt(gx * gx + gy * gy) * CONTOURS + 1e-6;
        var f = level * CONTOURS;
        var distance = Math.abs(f - Math.round(f)) / slope; // in device pixels
        var line = level > CONTOUR_FROM ? Math.max(0, 1 - distance / (0.7 * dpr)) * CONTOUR_ALPHA : 0;

        // White over the ramp, composited "over" in premultiplied terms.
        var alpha = colour[3] * (1 - line) + line;
        var p = k * 4;
        for (var c = 0; c < 3; c++) {
          img.data[p + c] = alpha > 0 ? (colour[c] * colour[3] * (1 - line) + 255 * line) / alpha : 0;
        }
        img.data[p + 3] = Math.round(alpha * 255);
      }
    }
    octx.putImageData(img, 0, 0);
    mapImage = off;
  }

  function easeInOut(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  function lastStep() {
    return Math.max(0, path.length - 1);
  }

  // Where the walk is now: between two iterates while gliding.
  function headPosition() {
    var i = Math.min(lastStep(), Math.floor(progress));
    if (i >= lastStep()) return path[lastStep()];
    var f = easeInOut(progress - i);
    var a = path[i];
    var b = path[i + 1];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  }

  function dot(x, y, radius, fill, stroke, width) {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    if (!stroke) return;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width;
    ctx.stroke();
  }

  // The crack: a white line on a soft dark casing, readable on the glowing
  // valley and the black rim alike, ending in a softly glowing ring.
  function drawCrack(tip) {
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(0, tip[1]);
    ctx.lineTo(tip[0] - 6, tip[1]);
    ctx.stroke();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.75;
    ctx.stroke();

    ctx.save();
    ctx.shadowColor = 'rgba(255, 255, 255, 0.8)';
    ctx.shadowBlur = 10;
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(tip[0], tip[1], 6, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Two rings ripple out from the tip once the walk lands.
  function drawPulse(tip) {
    if (pulse <= 0 || pulse >= 1) return;
    for (var ring = 0; ring < 2; ring++) {
      var p = pulse * 1.35 - ring * 0.35;
      if (p <= 0 || p >= 1) continue;
      var eased = 1 - Math.pow(1 - p, 3);
      ctx.strokeStyle = 'rgba(255, 255, 255, ' + (0.7 * (1 - p)).toFixed(3) + ')';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(tip[0], tip[1], 6 + 30 * eased, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  var comet = []; // [{ x, y, t }] in CSS pixels, oldest first

  function recordComet(point, now) {
    var last = comet[comet.length - 1];
    if (!last || last.x !== point[0] || last.y !== point[1]) comet.push({ x: point[0], y: point[1], t: now });
    while (comet.length && now - comet[0].t > COMET_MS) comet.shift();
  }

  // The tail tapers and fades from the head back over COMET_MS, added as light.
  function drawComet(now) {
    if (comet.length < 2) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    for (var i = 1; i < comet.length; i++) {
      var age = Math.min(1, (now - comet[i].t) / COMET_MS);
      var strength = (1 - age) * (1 - age);
      ctx.strokeStyle = 'rgba(160, 215, 255, ' + (0.75 * strength).toFixed(3) + ')';
      ctx.lineWidth = 1 + COMET_WIDTH * strength;
      ctx.beginPath();
      ctx.moveTo(comet[i - 1].x, comet[i - 1].y);
      ctx.lineTo(comet[i].x, comet[i].y);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawWalk(now) {
    var reached = Math.min(lastStep(), Math.floor(progress));
    var head = toScreen(headPosition());
    var points = path.slice(0, reached + 1).map(toScreen).concat([head]);

    // The path: a glowing line, its light added to the map's.
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.shadowColor = GLOW;
    ctx.shadowBlur = 14;
    ctx.strokeStyle = 'rgba(41, 151, 255, 0.9)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    points.forEach(function (s, index) {
      if (index === 0) ctx.moveTo(s[0], s[1]);
      else ctx.lineTo(s[0], s[1]);
    });
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    drawComet(now);

    for (var i = 1; i <= reached && i < lastStep(); i++) {
      var s = toScreen(path[i]);
      dot(s[0], s[1], 2.25, '#fff');
    }
    var start = points[0];
    dot(start[0], start[1], 5, 'rgba(255, 255, 255, 0.12)', '#fff', 1.5);

    // The head: a bright core in a soft halo of light.
    var moving = progress < lastStep();
    var halo = ctx.createRadialGradient(head[0], head[1], 0, head[0], head[1], moving ? 18 : 12);
    halo.addColorStop(0, 'rgba(120, 190, 255, 0.55)');
    halo.addColorStop(1, 'rgba(41, 151, 255, 0)');
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = halo;
    ctx.fillRect(head[0] - 18, head[1] - 18, 36, 36);
    ctx.restore();
    ctx.save();
    ctx.shadowColor = GLOW;
    ctx.shadowBlur = 12;
    dot(head[0], head[1], moving ? 4 : 3.5, '#fff', moving ? null : BLUE, 2);
    ctx.restore();
  }

  // A small dark-glass label beside the first guess, kept inside the map.
  var LABEL_FONT = '500 12px "Mona Sans Variable", "Mona Sans", system-ui, sans-serif';
  var LABEL_RADIUS = 8;

  function roundedRect(x, y, width, height, radius) {
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(x, y, width, height, radius);
      return;
    }
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + width, y, x + width, y + height, radius);
    ctx.arcTo(x + width, y + height, x, y + height, radius);
    ctx.arcTo(x, y + height, x, y, radius);
    ctx.arcTo(x, y, x + width, y, radius);
    ctx.closePath();
  }

  function drawLabel(anchor) {
    var label = 'First guess';
    ctx.font = LABEL_FONT;
    var width = Math.ceil(ctx.measureText(label).width) + 18;
    var height = 24;
    var x = anchor[0] + 12;
    if (x + width > size - 8) x = anchor[0] - 12 - width;
    var y = Math.max(8, Math.min(size - height - 8, anchor[1] - height - 6));
    x = Math.round(x);
    y = Math.round(y);

    roundedRect(x + 0.5, y + 0.5, width - 1, height - 1, LABEL_RADIUS);
    ctx.fillStyle = 'rgba(29, 29, 31, 0.8)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#f5f5f7';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + 9, y + height / 2 + 0.5);
    ctx.textBaseline = 'alphabetic';
  }

  // The keyboard guess cursor: a crosshair ring, white on a dark casing so it
  // reads on the glowing valley and the black rim alike.
  function drawCursor(s) {
    ctx.lineCap = 'round';
    [['rgba(0, 0, 0, 0.55)', 3.5], ['#fff', 1.5]].forEach(function (pass) {
      ctx.strokeStyle = pass[0];
      ctx.lineWidth = pass[1];
      ctx.beginPath();
      ctx.arc(s[0], s[1], 9, 0, Math.PI * 2);
      ctx.moveTo(s[0] - 15, s[1]);
      ctx.lineTo(s[0] - 5, s[1]);
      ctx.moveTo(s[0] + 5, s[1]);
      ctx.lineTo(s[0] + 15, s[1]);
      ctx.moveTo(s[0], s[1] - 15);
      ctx.lineTo(s[0], s[1] - 5);
      ctx.moveTo(s[0], s[1] + 5);
      ctx.lineTo(s[0], s[1] + 15);
      ctx.stroke();
    });
  }

  function draw(now) {
    now = now || performance.now();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!mapImage) return;
    ctx.drawImage(mapImage, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    var tip = toScreen([0, 0]);
    drawCrack(tip);
    if (!path.length) return;
    drawWalk(now);
    drawPulse(tip);
    drawLabel(toScreen(path[0]));
    if (cursor && document.activeElement === canvas) drawCursor(toScreen(cursor));
  }

  var shownIteration = -1;

  function updateReadout() {
    if (!readout || !path.length) return;
    var iteration = Math.min(lastStep(), Math.floor(progress));
    if (iteration === shownIteration) return;
    shownIteration = iteration;
    var end = path[iteration];
    var offset = Math.sqrt(end[0] * end[0] + end[1] * end[1]);
    var percent = (offset / 2) * 100; // as a share of the 2-unit window
    readout.textContent = 'Iteration ' + iteration +
      ', distance to the true tip: ' + percent.toFixed(percent < 1 ? 2 : 1) + '% of the window';
  }

  // Glide from iterate to iterate, then pulse once at the tip.
  function play(start) {
    cancelAnimationFrame(animation);
    path = refine(start);
    shownIteration = -1;
    if (readout) readout.setAttribute('aria-busy', 'true');
    comet = [];
    if (prefersReducedMotion) {
      progress = lastStep();
      pulse = 1;
      draw();
      updateReadout();
      if (readout) readout.setAttribute('aria-busy', 'false');
      return;
    }
    var began = performance.now();
    function tick(now) {
      var elapsed = now - began;
      // A frame's timestamp can precede `began`, so clamp at the first iterate.
      progress = Math.max(0, Math.min(lastStep(), elapsed / STEP_MS));
      pulse = progress < lastStep() ? 0 : Math.max(0, Math.min(1, (elapsed - lastStep() * STEP_MS) / PULSE_MS));
      recordComet(toScreen(headPosition()), now);
      draw(now);
      updateReadout();
      if (prefersReducedMotion) {
        // Motion was switched off mid-walk: land at once.
        progress = lastStep();
        pulse = 1;
        comet = [];
        draw();
        updateReadout();
      }
      if (pulse < 1 && !prefersReducedMotion) animation = requestAnimationFrame(tick);
      else if (readout) readout.setAttribute('aria-busy', 'false');
    }
    progress = 0;
    pulse = 0;
    draw();
    updateReadout();
    animation = requestAnimationFrame(tick);
  }

  function resize() {
    var rect = canvas.getBoundingClientRect();
    if (rect.width < 10) return;
    size = rect.width;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    if (landscapeReady) {
      buildMap();
      draw();
    }
  }

  function clampGuess(guess) {
    return [
      Math.max(-SPAN * 0.95, Math.min(SPAN * 0.95, guess[0])),
      Math.max(-SPAN * 0.95, Math.min(SPAN * 0.95, guess[1]))
    ];
  }

  canvas.addEventListener('click', function (event) {
    if (!landscapeReady) return;
    var rect = canvas.getBoundingClientRect();
    var guess = clampGuess(fromScreen(event.clientX - rect.left, event.clientY - rect.top));
    cursor = guess.slice();
    play(guess);
  });

  var ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };

  function describeCursor() {
    if (!readout) return;
    readout.setAttribute('aria-busy', 'false');
    var signed = function (v) {
      return (v < 0 ? '\u2212' : '+') + Math.abs(v / SPAN).toFixed(2);
    };
    readout.textContent = 'First guess at x ' + signed(cursor[0]) + ', y ' + signed(cursor[1]) +
      ' (map centre 0, edges \u00b11). Enter refines it.';
  }

  canvas.addEventListener('keydown', function (event) {
    if (!landscapeReady || event.altKey || event.ctrlKey || event.metaKey) return;
    var arrow = ARROWS[event.key];
    if (arrow) {
      event.preventDefault();
      var step = event.shiftKey ? FINE_KEY_STEP : KEY_STEP;
      cursor = clampGuess([cursor[0] + arrow[0] * step, cursor[1] + arrow[1] * step]);
      if (progress >= lastStep()) draw(); // while gliding, the next frame draws it
      describeCursor();
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      play(cursor.slice());
    }
  });

  // The cursor starts at the current first guess and shows only while focused.
  canvas.addEventListener('focus', function () {
    if (!cursor) cursor = path.length ? path[0].slice() : DEFAULT_GUESS.slice();
    if (landscapeReady) draw();
  });
  canvas.addEventListener('blur', function () {
    if (landscapeReady) draw();
  });

  var resizeTimer = 0;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resize, 150);
  });

  // Compute the landscape in small slices once the figure is near the screen,
  // then play the default refinement.
  function begin() {
    resize();
    computeLandscape(function () {
      buildMap();
      play(DEFAULT_GUESS);
    });
  }

  document.addEventListener('motionchange', function (event) {
    prefersReducedMotion = !!(event.detail && event.detail.motion === 'off');
  });

  // The label is drawn in Mona Sans: redraw once the webfont is in.
  if (document.fonts && typeof document.fonts.load === 'function') {
    document.fonts.load(LABEL_FONT).then(function () {
      if (landscapeReady) draw();
    }, function () {
      // The fallback face is already drawn; nothing to redo.
    });
  }

  if ('IntersectionObserver' in window) {
    var observer = new IntersectionObserver(function (entries) {
      if (!entries[0].isIntersecting) return;
      observer.disconnect();
      begin();
    }, { rootMargin: '600px' });
    observer.observe(canvas);
  } else {
    begin();
  }
})();
