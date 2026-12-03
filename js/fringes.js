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
  var singleColumn = window.matchMedia('(max-width: 833px)');

  var W = canvas.width;
  var H = canvas.height;
  var VIEW_W = 360; // overlay viewBox width
  var TO_VIEW = VIEW_W / W;
  var PLATE_WIDTH = W / H; // model units; the plate is 1 unit tall
  var PX_PER_UNIT = H;
  var CRACK_Y = 0.5;

  var CRACK_START = 0.42;
  var CRACK_GROWTH = 0.4;
  // Tuned so the far field stays in dark first-order grey and the colour
  // orders gather near the tip, as in a dark-field polariscope.
  var K_SCALE = 640; // nm of retardation per unit of K/√(2πr)
  var T_STRESS = -60; // nm; tilts the fringe loops forward
  var BRIGHTNESS = 1.15;
  var EXPOSURE_GAMMA = 1.8; // darkens low-order greys, keeps colour orders vivid
  var MAX_RETARDATION = 2800;
  var WASHOUT_START = 1500; // high orders wash out to white in white light
  var LUT_SIZE = 1400;

  var GAUGE_Y = 26;
  var OCCLUDED_JUMP_X = 50;
  var OCCLUDED_JUMP_Y = -30;
  var VERDICT_DROP = 56;

  var lut = buildLut();
  var image = ctx.createImageData(W, H);
  var currentLength = -1;
  var currentStep = -1;
  var pillWidths = new Map();

  /* ---------- Fringe field ---------- */

  function wavelengthToRgb(nm) {
    var r = 0;
    var g = 0;
    var b = 0;
    if (nm < 440) {
      r = (440 - nm) / 60;
      b = 1;
    } else if (nm < 490) {
      g = (nm - 440) / 50;
      b = 1;
    } else if (nm < 510) {
      g = 1;
      b = (510 - nm) / 20;
    } else if (nm < 580) {
      r = (nm - 510) / 70;
      g = 1;
    } else if (nm < 645) {
      r = 1;
      g = (645 - nm) / 65;
    } else {
      r = 1;
    }
    var edge = nm < 420 ? 0.3 + (0.7 * (nm - 380)) / 40 : nm > 680 ? 0.3 + (0.7 * (720 - nm)) / 40 : 1;
    return [r * edge, g * edge, b * edge];
  }

  function smoothstep(edge0, edge1, x) {
    var t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  }

  function buildLut() {
    var spectrum = [];
    var total = [0, 0, 0];
    for (var nm = 400; nm <= 700; nm += 6) {
      var rgb = wavelengthToRgb(nm);
      spectrum.push({ nm: nm, rgb: rgb });
      total[0] += rgb[0];
      total[1] += rgb[1];
      total[2] += rgb[2];
    }
    var table = new Uint8ClampedArray(LUT_SIZE * 3);
    for (var j = 0; j < LUT_SIZE; j++) {
      var retardation = (j / (LUT_SIZE - 1)) * MAX_RETARDATION;
      var sum = [0, 0, 0];
      for (var s = 0; s < spectrum.length; s++) {
        var phase = Math.sin((Math.PI * retardation) / spectrum[s].nm);
        var intensity = phase * phase;
        sum[0] += spectrum[s].rgb[0] * intensity;
        sum[1] += spectrum[s].rgb[1] * intensity;
        sum[2] += spectrum[s].rgb[2] * intensity;
      }
      var washout = smoothstep(WASHOUT_START, MAX_RETARDATION, retardation);
      for (var c = 0; c < 3; c++) {
        var value = Math.min(1, (sum[c] / total[c]) * BRIGHTNESS);
        value = value * (1 - washout) + 0.9 * washout;
        table[j * 3 + c] = Math.pow(value, EXPOSURE_GAMMA) * 255;
      }
    }
    return table;
  }

  // The crack length moves the tip (a shift in x) and scales K, nothing else,
  // so the trigonometry is tabulated once relative to the tip. Each scroll
  // frame is then a multiply-add and a square root per pixel, which keeps
  // the story smooth on phones.
  var TIP_MIN_PX = Math.floor(CRACK_START * PX_PER_UNIT);
  var TIP_MAX_PX = Math.ceil((PLATE_WIDTH - 0.3) * PX_PER_UNIT);
  var FIELD_W = W + TIP_MAX_PX - TIP_MIN_PX;
  var field = null; // per cell: sinθ/√(2πr), T·sin(1.5θ), (T·cos(1.5θ))²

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

  function update() {
    var viewportHeight = window.innerHeight;
    var progress = 0;
    if (story) {
      var rect = story.getBoundingClientRect();
      progress = Math.min(1, Math.max(0, (viewportHeight * 0.5 - rect.top) / rect.height));
    }
    var length = Math.min(PLATE_WIDTH - 0.3, CRACK_START + CRACK_GROWTH * progress);
    if (Math.abs(length - currentLength) > 0.0015) {
      currentLength = length;
      render(length);
      positionOverlay(length, currentStep);
    }
    if (steps.length) setStep(activeStep(viewportHeight));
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
  window.addEventListener('resize', function () {
    sizePills();
    positionOverlay(currentLength, currentStep);
    onScroll();
  }, { passive: true });

  var fontsReady = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
  fontsReady.then(function () {
    sizePills();
    positionOverlay(currentLength, currentStep);
  });
  sizePills();
  update();
})();
