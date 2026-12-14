/**
 * CrackTwin scroll story: photoelastic isochromatic fringes around a crack tip.
 *
 * Model: Irwin's two-parameter near-tip field for mode I loading,
 *   (σ1 − σ2)² = (K/√(2πr) · sin θ + σ0x · sin(3θ/2))² + (σ0x · cos(3θ/2))²
 * with K = σ√(πa) growing as the crack lengthens. Retardation is proportional
 * to σ1 − σ2, and white-light fringe colours come from summing sin²(πΓ/λ)
 * over the visible spectrum, as in a dark-field circular polariscope.
 *
 * Scrolling through the story grows the crack and steps through four phases:
 *   0  the crack grows
 *   1  a small measurement window, everything else dimmed
 *   2  image model, physics fit and crack-length sensor agree
 *   3  under occlusion the image model jumps ahead; the gauge against the
 *      sensor shows the disagreement and the prediction is flagged
 */
(function () {
  'use strict';

  var canvas = document.querySelector('canvas[data-photoelastic]');
  if (!canvas) return;
  var ctx = canvas.getContext('2d');
  var story = canvas.closest('[data-story]');
  var overlay = story ? story.querySelector('.fringe-overlay') : null;
  var steps = story ? Array.prototype.slice.call(story.querySelectorAll('li[data-step]')) : [];
  var progressBars = story ? Array.prototype.slice.call(story.querySelectorAll('.story-progress span')) : [];
  var stage = story ? story.querySelector('.story-stage') : null;
  // Must match the single-column breakpoint in styles.css (@media max-width: 47.99rem).
  var singleColumn = window.matchMedia('(max-width: 47.99rem)');

  var VIEW_W = 360; // overlay viewBox width
  var ASPECT = canvas.width / canvas.height; // 4:3, from the markup
  var PLATE_WIDTH = ASPECT; // model units; the plate is 1 unit tall
  var CRACK_Y = 0.5;
  // Backing-store cap. The precomputed field holds ~1.6 cells per pixel at
  // 12 bytes each, so 900k pixels is ~17 MB and one scroll frame stays cheap.
  var MAX_PIXELS = 900000;
  var MAX_DPR = 2;

  var CRACK_START = 0.42;
  var CRACK_GROWTH = 0.4;
  var K_SCALE = 640; // nm of retardation per unit of K/√(2πr)
  // Presentation choice, not physics, so the plate reads as light on black:
  // - the zeroth- and first-order grey and white fade to black between
  //   TOE_START_NM and GREY_TOE_NM;
  // - brightness then rises with order, from OUTER_GAIN at GREY_TOE_NM to full
  //   at HOT_NM, so the outer rings are dim and the rings at the tip hottest.
  // Both scale linear light only: every hue from first-order amber up is the
  // computed Michel-Lévy colour.
  var TOE_START_NM = 340;
  var GREY_TOE_NM = 470;
  var OUTER_GAIN = 0.22;
  var HOT_NM = 1500;
  // Bloom: downsampled copies of the field, upscaled with bilinear filtering
  // and added back on top. A tight glow at 1/4 size and a wide one at 1/12;
  // the hot inner orders are brightest, so they glow the most.
  var BLOOM_TIGHT = { downsample: 4, strength: 0.3 };
  var BLOOM_WIDE = { downsample: 12, strength: 0.38 };
  var T_STRESS = -60; // nm; tilts the fringe loops forward
  var MAX_RETARDATION = 2800;
  var LUT_SIZE = 1400;
  // Beyond the computed chart (FRINGE.maxNm) the orders overlap until white
  // light averages sin² to ½: a neutral grey at Y = 0.5, sRGB 188.
  var HIGH_ORDER_GREY = 188;

  var GAUGE_Y = 26;
  var OCCLUDED_JUMP_X = 50;
  var OCCLUDED_JUMP_Y = -30;
  var VERDICT_DROP = 56;

  var lut = buildLut();
  var W = 0; // backing-store size in device pixels, set by sizeCanvas()
  var H = 0;
  var TO_VIEW = 1;
  var PX_PER_UNIT = 1;
  var image = null;
  var currentLength = -1;
  var currentStep = -1;
  var pillWidths = new Map();

  /* ---------- Fringe field ---------- */

  // Isochromatic colour for each retardation, taken from the computed
  // Michel-Lévy sequence in js/palette.js (CIE 1931 + D65, dark field).
  function buildLut() {
    var fringe = window.FRINGE;
    var maxNm = fringe ? fringe.maxNm : 1;
    var table = new Uint8ClampedArray(LUT_SIZE * 3);
    for (var j = 0; j < LUT_SIZE; j++) {
      var retardation = (j / (LUT_SIZE - 1)) * MAX_RETARDATION;
      var rgb;
      if (!fringe) {
        // palette.js missing: a plain grey ramp, never a made-up rainbow
        var v = Math.min(255, (retardation / 1800) * 255);
        rgb = [v, v, v];
      } else if (retardation <= maxNm) {
        rgb = fringe.sample(retardation / maxNm);
      } else {
        var last = fringe.sample(1);
        var mix = (retardation - maxNm) / (MAX_RETARDATION - maxNm);
        rgb = last.map(function (c) { return c + (HIGH_ORDER_GREY - c) * mix; });
      }
      var toned = tone(rgb, retardation);
      table[j * 3] = toned[0];
      table[j * 3 + 1] = toned[1];
      table[j * 3 + 2] = toned[2];
    }
    return table;
  }

  function toLinear(c) {
    var v = c / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  }

  function toSrgb(v) {
    var c = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, c)) * 255);
  }

  function smoothstep(edge0, edge1, x) {
    var t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  }

  // Scale linear light (hue unchanged): the low-order fade times the gain by order.
  function tone(rgb, retardation) {
    var k = smoothstep(TOE_START_NM, GREY_TOE_NM, retardation) *
      (OUTER_GAIN + (1 - OUTER_GAIN) * smoothstep(GREY_TOE_NM, HOT_NM, retardation));
    if (k >= 1) return rgb;
    return rgb.map(function (c) { return toSrgb(toLinear(c) * k); });
  }

  // The crack length moves the tip (a shift in x) and scales K, nothing else,
  // so the trigonometry is tabulated once relative to the tip. Each scroll
  // frame is then a multiply-add and a square root per pixel, which keeps
  // the story smooth on phones.
  var TIP_MIN_PX = 0;
  var TIP_MAX_PX = 0;
  var FIELD_W = 0;
  var field = null; // per cell: sinθ/√(2πr), T·sin(1.5θ), (T·cos(1.5θ))²

  // Match the backing store to the displayed size × devicePixelRatio, capped.
  // Returns true when the size changed (the field must be rebuilt).
  function sizeCanvas() {
    var dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    var w = Math.round((canvas.clientWidth || canvas.width) * dpr);
    if (w * (w / ASPECT) > MAX_PIXELS) w = Math.sqrt(MAX_PIXELS * ASPECT);
    w = Math.max(160, Math.round(w));
    var h = Math.round(w / ASPECT);
    if (w === W && h === H) return false;
    W = canvas.width = w;
    H = canvas.height = h;
    TO_VIEW = VIEW_W / W;
    PX_PER_UNIT = H;
    TIP_MIN_PX = Math.floor(CRACK_START * PX_PER_UNIT);
    TIP_MAX_PX = Math.ceil((PLATE_WIDTH - 0.3) * PX_PER_UNIT);
    FIELD_W = W + TIP_MAX_PX - TIP_MIN_PX;
    field = null;
    image = ctx.createImageData(W, H);
    return true;
  }

  function buildField() {
    field = new Float32Array(FIELD_W * H * 3);
    for (var py = 0; py < H; py++) {
      var dy = (py + 0.5) / PX_PER_UNIT - CRACK_Y;
      for (var j = 0; j < FIELD_W; j++) {
        var dx = (j - TIP_MAX_PX + 0.5) / PX_PER_UNIT;
        var r = Math.sqrt(dx * dx + dy * dy) + 1e-4;
        var theta = Math.atan2(dy, dx);
        var b = T_STRESS * Math.cos(1.5 * theta);
        var q = (py * FIELD_W + j) * 3;
        field[q] = Math.sin(theta) / Math.sqrt(2 * Math.PI * r);
        field[q + 1] = T_STRESS * Math.sin(1.5 * theta);
        field[q + 2] = b * b;
      }
    }
  }

  function bloomLayer(spec) {
    var c = document.createElement('canvas');
    return { spec: spec, canvas: c, ctx: c.getContext('2d') };
  }
  var bloomTight = bloomLayer(BLOOM_TIGHT);
  var bloomWide = bloomLayer(BLOOM_WIDE);

  function downsample(layer, source) {
    var w = Math.max(8, Math.round(W / layer.spec.downsample));
    var h = Math.max(6, Math.round(H / layer.spec.downsample));
    if (layer.canvas.width !== w || layer.canvas.height !== h) {
      layer.canvas.width = w;
      layer.canvas.height = h;
    }
    layer.ctx.imageSmoothingEnabled = true;
    layer.ctx.imageSmoothingQuality = 'high';
    layer.ctx.drawImage(source, 0, 0, w, h);
  }

  // Both copies are taken before either is added, so the glow never compounds.
  function bloom() {
    downsample(bloomTight, canvas);
    downsample(bloomWide, bloomTight.canvas);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    [bloomTight, bloomWide].forEach(function (layer) {
      ctx.globalAlpha = layer.spec.strength;
      ctx.drawImage(layer.canvas, 0, 0, W, H);
    });
    ctx.restore();
  }

  function render(crackLength) {
    if (!field) buildField();
    var data = image.data;
    var k = K_SCALE * Math.sqrt(crackLength);
    var tipPx = Math.min(TIP_MAX_PX, Math.max(TIP_MIN_PX, Math.round(crackLength * PX_PER_UNIT)));
    var shift = TIP_MAX_PX - tipPx;
    var toLut = (LUT_SIZE - 1) / MAX_RETARDATION;
    for (var py = 0; py < H; py++) {
      var row = py * FIELD_W + shift;
      for (var px = 0; px < W; px++) {
        var q = (row + px) * 3;
        var a = k * field[q] + field[q + 1];
        var retardation = Math.sqrt(a * a + field[q + 2]);
        var index = Math.min(LUT_SIZE - 1, (retardation * toLut) | 0) * 3;
        var p = (py * W + px) * 4;
        data[p] = lut[index];
        data[p + 1] = lut[index + 1];
        data[p + 2] = lut[index + 2];
        data[p + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
    bloom();

    // The crack: a dark line from a notch at the left edge to the tip.
    var midPx = CRACK_Y * PX_PER_UNIT;
    var notch = H * 0.026;
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.moveTo(0, midPx - notch);
    ctx.lineTo(notch * 2.4, midPx - 1.2);
    ctx.lineTo(tipPx, midPx - 0.5);
    ctx.lineTo(tipPx, midPx + 0.5);
    ctx.lineTo(notch * 2.4, midPx + 1.2);
    ctx.lineTo(0, midPx + notch);
    ctx.closePath();
    ctx.fill();
  }

  /* ---------- Overlay ---------- */

  function parseTranslate(value) {
    var match = /translate\(\s*([-\d.]+)[\s,]+([-\d.]+)\s*\)/.exec(value || '');
    return match ? [parseFloat(match[1]), parseFloat(match[2])] : [0, 0];
  }

  // Size each callout pill to its rendered text and honour its anchor. On a
  // small figure the pills scale up so labels never render below ~11 px.
  var MIN_LABEL_PX = 11;
  var LABEL_UNITS = 8; // font size of pill text in viewBox units
  var pillScale = 1;

  function sizePills() {
    if (!overlay) return;
    var shownWidth = overlay.getBoundingClientRect().width || VIEW_W;
    pillScale = Math.max(1, (MIN_LABEL_PX / LABEL_UNITS) * (VIEW_W / shownWidth));
    Array.prototype.forEach.call(overlay.querySelectorAll('.pill'), function (pill) {
      var text = pill.querySelector('text');
      var rect = pill.querySelector('rect');
      var padding = parseFloat(text.getAttribute('x')) || 7;
      var width = text.getComputedTextLength() + padding * 2;
      rect.setAttribute('width', width.toFixed(1));
      // v2: fully rounded ends.
      var radius = (parseFloat(rect.getAttribute('height')) || 14) / 2;
      rect.setAttribute('rx', radius);
      rect.setAttribute('ry', radius);
      pillWidths.set(pill, width * pillScale);

      if (!pill.hasAttribute('data-base')) pill.setAttribute('data-base', pill.getAttribute('transform') || '');
      var base = parseTranslate(pill.getAttribute('data-base'));
      var anchor = pill.getAttribute('data-pill-anchor');
      var shift = (anchor === 'end' ? -width : anchor === 'middle' ? -width / 2 : 0) * pillScale;
      pill.setAttribute('transform',
        'translate(' + (base[0] + shift).toFixed(1) + ' ' + base[1] + ') scale(' + pillScale.toFixed(3) + ')');
    });
  }

  function place(name, x, y) {
    if (!overlay) return;
    var group = overlay.querySelector('[data-ov="' + name + '"]');
    if (group) group.style.transform = 'translate(' + x.toFixed(1) + 'px, ' + y.toFixed(1) + 'px)';
  }

  function positionOverlay(crackLength, step) {
    if (!overlay) return;
    var tipX = crackLength * PX_PER_UNIT * TO_VIEW;
    var tipY = CRACK_Y * PX_PER_UNIT * TO_VIEW;
    var occluded = step >= 3;
    var imageX = occluded ? tipX + OCCLUDED_JUMP_X : tipX + 2.5;
    var imageY = occluded ? tipY + OCCLUDED_JUMP_Y : tipY - 2;

    place('dim', tipX - 40, tipY - 40);
    place('window', tipX - 40, tipY - 40);
    place('occlusion', tipX - 38, tipY - 42);
    place('sensor', tipX, 0);
    place('physics', tipX - 3, tipY + 2.5);
    place('image', imageX, imageY);

    var verdictX = Math.min(VIEW_W - 100, Math.max(100, tipX));
    place('agree', verdictX, tipY + VERDICT_DROP);
    place('flag', verdictX, tipY + VERDICT_DROP);

    // Keep the sensor's label inside the frame near the right edge.
    var sensorPill = overlay.querySelector('[data-ov="sensor"] .pill');
    var sensorWidth = pillWidths.get(sensorPill) || 90;
    var flip = tipX + 7 + sensorWidth > VIEW_W - 8;
    sensorPill.setAttribute('transform',
      'translate(' + (flip ? -7 - sensorWidth : 7).toFixed(1) + ' 3) scale(' + pillScale.toFixed(3) + ')');

    // Caliper gauge: the sensor's crack length against the image estimate.
    var line = overlay.querySelector('[data-gauge-line]');
    var projection = overlay.querySelector('[data-gauge-projection]');
    line.setAttribute('d',
      'M' + tipX.toFixed(1) + ' ' + (GAUGE_Y - 4) + 'V' + (GAUGE_Y + 4) +
      'M' + tipX.toFixed(1) + ' ' + GAUGE_Y + 'H' + imageX.toFixed(1) +
      'M' + imageX.toFixed(1) + ' ' + (GAUGE_Y - 4) + 'V' + (GAUGE_Y + 4));
    projection.setAttribute('d', 'M' + imageX.toFixed(1) + ' ' + (GAUGE_Y + 4) + 'V' + (imageY - 8).toFixed(1));
  }

  function setStep(step) {
    if (step === currentStep) return;
    currentStep = step;
    steps.forEach(function (el, index) {
      el.classList.toggle('is-active', index === step);
    });
    progressBars.forEach(function (bar, index) {
      bar.classList.toggle('is-done', index <= step);
    });
    if (overlay) overlay.setAttribute('data-phase', String(step));
    positionOverlay(currentLength, step);
  }

  // The active step is the one whose centre is nearest the middle of the
  // visible band: the whole viewport on desktop, or the space below the pinned
  // figure in the single-column layout (where each step is one band tall).
  function activeStep(viewportHeight) {
    var best = 0;
    var bestDistance = Infinity;
    var reference = viewportHeight * 0.5;
    if (singleColumn.matches && stage) {
      var stageBottom = stage.getBoundingClientRect().bottom;
      reference = stageBottom + (viewportHeight - stageBottom) * 0.5;
    }
    steps.forEach(function (el, index) {
      var rect = el.getBoundingClientRect();
      var distance = Math.abs(rect.top + rect.height * 0.5 - reference);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = index;
      }
    });
    return best;
  }

  // <html data-motion="off"> (system setting or the site's pause toggle): the
  // crack no longer grows continuously with scroll. It holds one still per
  // step and changes only when the active step changes.
  function motionIsOff() {
    return document.documentElement.getAttribute('data-motion') === 'off';
  }

  function update() {
    var viewportHeight = window.innerHeight;
    var step = steps.length ? activeStep(viewportHeight) : 0;
    var progress = 0;
    if (motionIsOff()) {
      progress = steps.length ? (step + 1) / steps.length : 1;
    } else if (story) {
      var rect = story.getBoundingClientRect();
      progress = Math.min(1, Math.max(0, (viewportHeight * 0.5 - rect.top) / rect.height));
    }
    var length = Math.min(PLATE_WIDTH - 0.3, CRACK_START + CRACK_GROWTH * progress);
    if (Math.abs(length - currentLength) > 0.0015) {
      currentLength = length;
      render(length);
      positionOverlay(length, currentStep);
    }
    if (steps.length) setStep(step);
  }

  var frame = 0;
  function onScroll() {
    if (frame) return;
    frame = requestAnimationFrame(function () {
      frame = 0;
      update();
    });
  }

  window.addEventListener('scroll', onScroll, { passive: true });
  document.addEventListener('motionchange', onScroll);
  window.addEventListener('resize', function () {
    // A new backing store is blank: redraw the field at the current length.
    if (sizeCanvas() && currentLength >= 0) render(currentLength);
    sizePills();
    positionOverlay(currentLength, currentStep);
    onScroll();
  }, { passive: true });

  var fontsReady = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
  fontsReady.then(function () {
    sizePills();
    positionOverlay(currentLength, currentStep);
  });
  sizeCanvas();
  sizePills();
  update();
})();
