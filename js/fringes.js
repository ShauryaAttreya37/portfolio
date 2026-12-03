/**
 * CrackTwin scroll story: photoelastic isochromatic fringes around a crack tip.
 *
 * Model: Irwin's two-parameter near-tip field for mode I loading,
 *   (σ1 − σ2)² = (K/√(2πr) · sin θ + σ0x · sin(3θ/2))² + (σ0x · cos(3θ/2))²
 * with K = σ√(πa) growing as the crack lengthens. Retardation is proportional
 * to σ1 − σ2, and white-light fringe colours come from summing sin²(πΓ/λ)
 * over the visible spectrum, as in a dark-field circular polariscope.
 *
 * Scrolling through the story grows the crack and steps through the overlays.
 */
(function () {
  'use strict';

  var canvas = document.querySelector('canvas[data-photoelastic]');
  if (!canvas) return;
  var ctx = canvas.getContext('2d');
  var story = canvas.closest('[data-story]');
  var overlay = story ? story.querySelector('.fringe-overlay') : null;
  var steps = story ? Array.prototype.slice.call(story.querySelectorAll('li[data-step]')) : [];

  var W = canvas.width;
  var H = canvas.height;
  var PLATE_WIDTH = W / H; // model units; the plate is 1 unit tall
  var PX_PER_UNIT = H;
  var CRACK_Y = 0.5;

  var CRACK_START = 0.42;
  var CRACK_GROWTH = 0.4;
  // Tuned so roughly three colour orders sit within ~40 px of the tip and the
  // far field stays in dark first-order grey, as in a dark-field polariscope.
  var K_SCALE = 760; // nm of retardation per unit of K/√(2πr)
  var T_STRESS = -60; // nm; tilts the fringe loops forward
  var BRIGHTNESS = 1.0;
  var MAX_RETARDATION = 2800;
  var WASHOUT_START = 1500; // high orders wash out to white in white light
  var LUT_SIZE = 1400;

  var lut = buildLut();
  var image = ctx.createImageData(W, H);
  var currentLength = -1;
  var currentStep = -1;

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
        table[j * 3 + c] = Math.pow(value, 0.9) * 255;
      }
    }
    return table;
  }

  function render(crackLength) {
    var data = image.data;
    var k = K_SCALE * Math.sqrt(crackLength);
    var tipX = crackLength;
    for (var py = 0; py < H; py++) {
      var dy = (py + 0.5) / PX_PER_UNIT - CRACK_Y;
      for (var px = 0; px < W; px++) {
        var dx = (px + 0.5) / PX_PER_UNIT - tipX;
        var r = Math.sqrt(dx * dx + dy * dy) + 1e-4;
        var theta = Math.atan2(dy, dx);
        var near = k / Math.sqrt(2 * Math.PI * r);
        var a = near * Math.sin(theta) + T_STRESS * Math.sin(1.5 * theta);
        var b = T_STRESS * Math.cos(1.5 * theta);
        var retardation = Math.sqrt(a * a + b * b);
        var index = Math.min(LUT_SIZE - 1, ((retardation / MAX_RETARDATION) * (LUT_SIZE - 1)) | 0) * 3;
        var p = (py * W + px) * 4;
        data[p] = lut[index];
        data[p + 1] = lut[index + 1];
        data[p + 2] = lut[index + 2];
        data[p + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);

    // The crack itself: a dark line from a notch at the left edge to the tip.
    var tipPx = tipX * PX_PER_UNIT;
    var midPx = CRACK_Y * PX_PER_UNIT;
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.moveTo(0, midPx - 7);
    ctx.lineTo(16, midPx - 0.8);
    ctx.lineTo(tipPx, midPx - 0.4);
    ctx.lineTo(tipPx, midPx + 0.4);
    ctx.lineTo(16, midPx + 0.8);
    ctx.lineTo(0, midPx + 7);
    ctx.closePath();
    ctx.fill();
  }

  function place(name, x, y) {
    if (!overlay) return;
    var group = overlay.querySelector('[data-ov="' + name + '"]');
    if (group) group.style.transform = 'translate(' + x.toFixed(1) + 'px, ' + y.toFixed(1) + 'px)';
  }

  function positionOverlay(crackLength, step) {
    var tipX = crackLength * PX_PER_UNIT;
    var tipY = CRACK_Y * PX_PER_UNIT;
    var occluded = step >= 3;
    place('window', tipX - 40, tipY - 40);
    place('sensor', tipX, 0);
    place('physics', tipX - 5, tipY + 4);
    place('image', occluded ? tipX + 52 : tipX + 4, occluded ? tipY - 34 : tipY - 3);
    place('occlusion', tipX - 34, tipY - 50);
    place('flag', Math.max(8, tipX - 176), tipY + 40);
  }

  function setStep(step) {
    if (step === currentStep) return;
    currentStep = step;
    steps.forEach(function (el, index) {
      el.classList.toggle('is-active', index === step);
    });
    if (overlay) overlay.setAttribute('data-phase', String(step));
    positionOverlay(currentLength, step);
  }

  var stage = story ? story.querySelector('.story-stage') : null;
  var singleColumn = window.matchMedia('(max-width: 833px)');

  // Desktop: the step whose centre is nearest the middle of the viewport.
  // Single column: the figure sticks to the top, so the active step is the one
  // whose heading sits in the visible band just below it.
  function activeStep(viewportHeight) {
    var best = 0;
    var bestDistance = Infinity;
    var stacked = singleColumn.matches && stage;
    var reference = viewportHeight * 0.5;
    if (stacked) {
      var stageBottom = stage.getBoundingClientRect().bottom;
      reference = stageBottom + (viewportHeight - stageBottom) * 0.3;
    }
    steps.forEach(function (el, index) {
      var rect = el.getBoundingClientRect();
      var anchor = stacked ? el.firstElementChild.getBoundingClientRect().top : rect.top + rect.height * 0.5;
      var distance = Math.abs(anchor - reference);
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
  window.addEventListener('resize', onScroll, { passive: true });
  update();
})();
