/**
 * WilliamsVarPro illustration: crack-tip refinement by variable projection.
 *
 * A synthetic mode I displacement field is sampled on a grid of DIC-like
 * points around a crack tip at the origin (crack along the negative x axis).
 * For any candidate tip position, the Williams-series coefficients enter
 * linearly, so they are solved by least squares and "profiled out"; what is
 * left is a residual that depends only on the tip position. The canvas shows
 * that profiled residual over candidate positions as a contour map, and a
 * damped Gauss–Newton (Levenberg–Marquardt) search walks a first guess down
 * to the minimum. Click or tap the map to drop a new first guess.
 */
(function () {
  'use strict';

  var canvas = document.querySelector('canvas[data-varpro]');
  if (!canvas) return;
  var ctx = canvas.getContext('2d');
  var figure = canvas.closest('figure');
  var readout = figure ? figure.querySelector('[data-varpro-readout]') : null;

  var KAPPA = (3 - 0.3) / (1 + 0.3); // plane stress, ν = 0.3
  var MODE_I_TERMS = 5;
  var BASIS = MODE_I_TERMS + 3; // plus two translations and a rotation
  var GRID_POINTS = 12; // DIC points per side, over [-1, 1]
  var TRUE_COEFFS = [1.0, -0.25, 0.12, -0.04, 0.01, 0.05, -0.02, 0.01];
  var NOISE = 0.002;

  // Candidate tips cover [-SPAN, SPAN]², a close-up around the true tip: the
  // regime where a network's first guess is already near and needs refining.
  var SPAN = 0.14;
  var MAP_CELLS = 56;
  var BANDS = 14;
  var CONTRAST_PERCENTILE = 0.92; // residuals above this share saturate to white
  var MAX_STEP = SPAN * 0.35; // keeps a guess from the plateau on the map
  var DEFAULT_GUESS = [0.095, 0.06];
  var MAX_ITERATIONS = 30;
  var STEP_MS = 140;

  // Set in <head>: the system setting, overridden by the hero's play/pause button.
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
  var shownSteps = 0;
  var animation = 0;

  function toScreen(p) {
    return [((p[0] + SPAN) / (2 * SPAN)) * size, ((SPAN - p[1]) / (2 * SPAN)) * size];
  }

  function fromScreen(x, y) {
    return [-SPAN + (x / size) * 2 * SPAN, SPAN - (y / size) * 2 * SPAN];
  }

  // Banded contour map: deep navy at the minimum, paper white far away, with
  // a darker line wherever the band changes.
  function buildMap() {
    var px = Math.round(size * dpr);
    var off = document.createElement('canvas');
    off.width = px;
    off.height = px;
    var octx = off.getContext('2d');
    var img = octx.createImageData(px, px);
    var bands = new Int16Array(px * px);
    var low = [10, 32, 72];
    var high = [250, 250, 252];
    for (var y = 0; y < px; y++) {
      for (var x = 0; x < px; x++) {
        var t = (sampleLandscape(x / (px - 1), y / (px - 1)) - logMin) / (logMax - logMin);
        t = Math.min(1, Math.max(0, t));
        bands[y * px + x] = Math.min(BANDS - 1, (Math.pow(t, 0.8) * BANDS) | 0);
      }
    }
    for (var yy = 0; yy < px; yy++) {
      for (var xx = 0; xx < px; xx++) {
        var k = yy * px + xx;
        var band = bands[k];
        var mix = Math.pow(band / (BANDS - 1), 0.7);
        var edge = (xx < px - 1 && bands[k + 1] !== band) || (yy < px - 1 && bands[k + px] !== band);
        var p = k * 4;
        for (var ch = 0; ch < 3; ch++) {
          var colour = low[ch] + (high[ch] - low[ch]) * mix;
          img.data[p + ch] = edge ? colour * 0.82 : colour;
        }
        img.data[p + 3] = 255;
      }
    }
    octx.putImageData(img, 0, 0);
    mapImage = off;
  }

  function draw() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!mapImage) return;
    ctx.drawImage(mapImage, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // The crack, running left from the true tip.
    var tip = toScreen([0, 0]);
    ctx.strokeStyle = 'rgba(245, 245, 247, 0.85)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, tip[1]);
    ctx.lineTo(tip[0], tip[1]);
    ctx.stroke();

    // True tip.
    ctx.strokeStyle = '#f5f5f7';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(tip[0], tip[1], 7, 0, Math.PI * 2);
    ctx.stroke();

    if (!path.length) return;
    var visible = path.slice(0, Math.max(1, shownSteps));

    ctx.strokeStyle = '#2997ff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    visible.forEach(function (point, index) {
      var s = toScreen(point);
      if (index === 0) ctx.moveTo(s[0], s[1]);
      else ctx.lineTo(s[0], s[1]);
    });
    ctx.stroke();

    visible.forEach(function (point, index) {
      var s = toScreen(point);
      ctx.fillStyle = index === 0 ? '#fff' : '#2997ff';
      ctx.strokeStyle = '#2997ff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(s[0], s[1], index === 0 ? 5 : 3, 0, Math.PI * 2);
      ctx.fill();
      if (index === 0) ctx.stroke();
    });

    var start = toScreen(path[0]);
    ctx.font = '600 12px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif';
    ctx.fillStyle = '#1d1d1f';
    var label = 'First guess';
    var labelX = Math.min(size - ctx.measureText(label).width - 8, start[0] + 10);
    ctx.fillText(label, labelX, Math.max(14, start[1] - 10));
  }

  function updateReadout() {
    if (!readout || !path.length) return;
    var end = path[Math.max(0, Math.min(shownSteps, path.length) - 1)];
    var offset = Math.sqrt(end[0] * end[0] + end[1] * end[1]);
    var percent = (offset / 2) * 100; // as a share of the 2-unit window
    readout.textContent = 'Iteration ' + Math.max(0, Math.min(shownSteps, path.length) - 1) +
      ' · distance to the true tip: ' + percent.toFixed(percent < 1 ? 2 : 1) + '% of the window';
  }

  function play(start) {
    cancelAnimationFrame(animation);
    path = refine(start);
    if (prefersReducedMotion) {
      shownSteps = path.length;
      draw();
      updateReadout();
      return;
    }
    shownSteps = 1;
    var last = performance.now();
    function tick(now) {
      if (now - last >= STEP_MS) {
        last = now;
        shownSteps++;
        draw();
        updateReadout();
      }
      if (shownSteps < path.length) animation = requestAnimationFrame(tick);
    }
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

  canvas.addEventListener('click', function (event) {
    if (!landscapeReady) return;
    var rect = canvas.getBoundingClientRect();
    var guess = fromScreen(event.clientX - rect.left, event.clientY - rect.top);
    guess[0] = Math.max(-SPAN * 0.95, Math.min(SPAN * 0.95, guess[0]));
    guess[1] = Math.max(-SPAN * 0.95, Math.min(SPAN * 0.95, guess[1]));
    play(guess);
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
