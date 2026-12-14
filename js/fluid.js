/**
 * Live 2D lattice Boltzmann flow (D2Q9, BGK collision), drawn as light on
 * black: vorticity magnitude |ω| sets both brightness and hue, which runs
 * continuously through the computed Michel-Lévy fringe colours from first-order
 * amber to second-order teal, with a soft bloom. Calm fluid is pure black (and
 * transparent); light appears only where the flow is sheared. The hero fades
 * up from black, and the pointer leaves a faint glowing trail.
 *
 *   <canvas id="…" data-fluid="text" data-fluid-target="#hero-name">  flow
 *     around the letters of the target element, which act as solid obstacles.
 *     Elements marked [data-fluid-obstacle] in the same section become flat
 *     plates, one per line of text, so the flow parts around them too.
 *   <canvas id="…" data-fluid="cylinder">  flow past a cylinder (Kármán street).
 *   <output data-telemetry="re|grid|step|mlups" for="canvas-id">  receives
 *     live values: the Reynolds number, the lattice size, the step count, and
 *     the solver's throughput measured in this browser, in millions of
 *     lattice updates per second. The labels live in the markup.
 *
 * Flow enters on the left, leaves on the right, and wraps top to bottom. A
 * pointer or finger drags a small body through the fluid, which sheds its own
 * vorticity. Nothing is computed while a canvas is off screen, with bounded,
 * one-off exceptions for the cylinder: within a viewport of the screen it
 * (two viewports) develops its wake in short slices, so it arrives already shedding.
 * With motion off (data-motion="off" on <html>, see motion.js) each canvas
 * develops one still frame from the same solver, then stops: the hero when it
 * is seen, the cylinder at once, wherever it is, so it is painted on arrival.
 *
 * This file deliberately exceeds the 800-line soft ceiling: the solver and its
 * renderer share lattice state, so they stay in one closure.
 */
(function () {
  'use strict';

  var EX = [0, 1, 0, -1, 0, 1, -1, -1, 1];
  var EY = [0, 0, 1, 0, -1, 1, 1, -1, -1];
  var WEIGHT = [4 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 36, 1 / 36, 1 / 36, 1 / 36];
  var OPPOSITE = [0, 3, 4, 1, 2, 7, 8, 5, 6];

  var INFLOW_SPEED = 0.09; // lattice units; Mach ≈ 0.16
  var TEXT_VISCOSITY = 0.018;
  var CYLINDER_REYNOLDS = 100;
  var MIN_VISCOSITY = 0.012; // keeps the BGK relaxation time at or above 0.536
  var MAX_SPEED_SQ = 0.2 * 0.2;

  // Phones and tablets get a coarser lattice and a smaller per-frame budget.
  var LOW_POWER = window.matchMedia('(max-width: 700px), (pointer: coarse)').matches;
  var CELL_BUDGET = {
    text: LOW_POWER ? 7000 : 16000,
    cylinder: LOW_POWER ? 6000 : 12000
  };
  var MIN_CELL_PX = 3;
  var PLATE_PAD_PX = 4; // margin around each line of a [data-fluid-obstacle]
  // Drawn only, not simulated: the text obstacle is widened by this many
  // cells as dark field, so no bright fringe touches a letter's edge.
  var REMASK_DELAY_MS = 120;
  var REMASK_RESET_STEPS = 1500; // before this, a re-trace restarts the flow
  var HALO_CELLS = 1; // fully dark this many cells out, then fading over as many again
  var MAX_STEPS_PER_FRAME = LOW_POWER ? 3 : 4;
  var STEP_BUDGET_MS = LOW_POWER ? 4 : 6; // drop a step per frame above this
  // Texels per canvas: the browser smooths the upscale. Each texel is at
  // least 2 CSS pixels, so a small canvas renders finer than a full-screen one.
  var TEXEL_BUDGET = LOW_POWER ? 60000 : 160000;
  var MIN_TEXEL_PX = 2;
  var STILL_STEPS = 3000; // development before the still frame, with motion off
  // The inflow accelerates from rest, so no start-up pressure pulse rings
  // through the domain. Once the twin recirculation bubble has formed, a
  // smooth patch of cross-flow behind the cylinder, added gradually, breaks
  // its symmetry so shedding starts within the still frame. A sudden or
  // sharp-edged kick would leave vortex sheets and sound waves in view.
  var RAMP_STEPS = 300;
  var KICK_START = 300;
  var KICK_STEPS = 100;
  var KICK_SPEED = 0.05; // total cross-flow at the patch's centre
  var KICK_LENGTH = 5; // patch length, in cylinder radii from its centre
  var KICK_HEIGHT = 3; // patch half-height, in cylinder radii
  var STILL_SLICE_MS = 8;
  // The cylinder warms up within a viewport of the screen. Slices are 8 ms
  // tasks rather than idle callbacks: Chrome grants idle periods only
  // about 20 times a second here, which left the wake half-formed on arrival,
  // and an 8 ms task is far below the 50 ms that counts as blocking.
  // Two viewports: the v2 page animates other figures in the viewport above
  // the cylinder, which share the main thread, so one viewport was too short.
  var WARM_MARGIN = '200% 0px';
  var TELEMETRY_MS = 500;

  // The pointer drags a small disc that imposes its own velocity on the fluid.
  var PROBE_RADIUS_PX = 16;
  var PROBE_MAX_SPEED = 0.12;
  var PROBE_DECAY = 0.88; // per frame, once the pointer stops moving

  // |ω| (lattice units) → light. Below the floor the fluid counts as calm and
  // stays black. Above it, s = 1 − exp(−(|ω| − floor) / scale) rises toward 1:
  // brightness is s^GLOW_GAMMA (per mode, and capped, so the hero name reads), and
  // the hue runs through the fringe palette from HUE_FROM to HUE_TO (as shares
  // of its 0–1800 nm range: first-order amber at 425 nm to green-teal at 760).
  // The cylinder's floor is higher: the start-up kick leaves faint vorticity
  // patches near the walls that should stay dark.
  var VORTICITY_FLOOR = { text: 0.008, cylinder: 0.012 };
  var VORTICITY_SCALE = 0.035;
  var VORTICITY_RANGE = 0.012 + VORTICITY_SCALE * 6;
  var HUE_FROM = 425 / 1800;
  var HUE_TO = 760 / 1800;
  var GLOW_GAMMA = { text: 0.75, cylinder: 0.5 };
  var MAX_GLOW = { text: 0.85, cylinder: 1 };
  var LEVELS = 4096;
  // A trace of the isochromatic identity: every 1/HINT_BANDS of s, a faint
  // darker contour, HINT_DEPTH deep at its centre.
  var HINT_BANDS = 9;
  var HINT_HALF_WIDTH = 0.12; // in bands
  var HINT_DEPTH = 0.14;
  var BODY_RGB = [26, 26, 28]; // the cylinder: unstressed, so a dark solid

  // Bloom: the frame is shrunk to 1/4 and 1/8 size (the browser filters it on
  // the way down) and added back on top, blurred by the upscale.
  var BLOOM_LAYERS = [{ scale: 4, alpha: 0.55, blur: 2 }, { scale: 8, alpha: 0.45, blur: 2 }];

  // Hero intro: the flow fades up from black.
  var INTRO_MS = 1200;

  // Pointer trail: a soft glow that fades behind the pointer.
  var TRAIL_MS = 450;
  var TRAIL_RADIUS_PX = 22;
  var TRAIL_POINTS = 24;
  var TRAIL_ALPHA = 0.22;
  var TRAIL_HUE = 650 / 1800; // second-order blue

  // Screens up to about 100 Hz advance every frame. Faster ones are held to
  // 60 updates a second, so the flow keeps its pace and a 60 Hz screen's cost.
  var TICK_MS = 1000 / 60;
  var FAST_FRAME_MS = 9.5;
  var TICK_SLACK_MS = 3;

  // Used until js/palette.js provides window.FRINGE: the same computed
  // Michel-Lévy sequence (crossed polarisers, D65), every 50 nm from 0 to 1800 nm.
  var FALLBACK_STOPS = [
    0x000000, 0x445061, 0x8094AE, 0xB1C9E3, 0xD8ECFD, 0xF2FEFB, 0xFFFDDE, 0xFFE9A6,
    0xF3C252, 0xD78A00, 0xAB3B63, 0x6A00B1, 0x0059E5, 0x009FFF, 0x00D2FD, 0x82F3E0,
    0xC3FFAA, 0xF1FA5A, 0xFFE000, 0xFFB35B, 0xFF76A9, 0xE928DD, 0xAE2DF8, 0x3979FA,
    0x00B3E4, 0x00DDB8, 0x00F47E, 0x88F950, 0xD6EC69, 0xFFCFA1, 0xFFA6CE, 0xFF7AE8,
    0xFF60ED, 0xD172DF, 0x879AC0, 0x00BF9B, 0x00D982
  ];
  var FALLBACK = {
    sample: function (t) {
      var x = Math.min(1, Math.max(0, t)) * (FALLBACK_STOPS.length - 1);
      var i = Math.min(FALLBACK_STOPS.length - 2, Math.floor(x));
      var a = FALLBACK_STOPS[i];
      var b = FALLBACK_STOPS[i + 1];
      var w = x - i;
      return [16, 8, 0].map(function (shift) {
        return Math.round(((a >> shift) & 255) * (1 - w) + ((b >> shift) & 255) * w);
      });
    }
  };

  var CAN_FILTER = typeof CanvasRenderingContext2D !== 'undefined' &&
    'filter' in CanvasRenderingContext2D.prototype;

  // Stills being developed on screen, and every flow's update(), so a still
  // developed ahead of time waits for the ones a visitor is looking at.
  var foregroundStills = 0;
  var flowUpdates = [];

  function setForeground(counted, on) {
    if (counted === on) return on;
    foregroundStills += on ? 1 : -1;
    if (!foregroundStills) flowUpdates.forEach(function (fn) { fn(); });
    return on;
  }

  function motionOn() {
    return document.documentElement.getAttribute('data-motion') !== 'off';
  }

  // RGBA packed for a little-endian Uint32Array view of ImageData.
  function pack(rgb, alpha) {
    return ((alpha << 24) | (rgb[2] << 16) | (rgb[1] << 8) | rgb[0]) >>> 0;
  }

  /* ---------- Fringe palette, shared by every canvas ---------- */

  // Per mode, a packed colour for every |ω| level, and a zone number that
  // changes wherever that colour does. A run of equal zones is one colour;
  // zone 1 is the calm, transparent range below the floor.
  var levelColour = { text: new Uint32Array(LEVELS), cylinder: new Uint32Array(LEVELS) };
  var levelZone = { text: new Uint16Array(LEVELS), cylinder: new Uint16Array(LEVELS) };
  var zoneColour = { text: new Uint32Array(LEVELS + 1), cylinder: new Uint32Array(LEVELS + 1) };
  var trailRgb = [0, 159, 255];

  function smooth(x) {
    return x * x * (3 - 2 * x);
  }

  // Colour is stored unpremultiplied: the hue at full strength, with alpha
  // carrying the brightness, so the canvas glows over any dark ground.
  function glowColour(palette, mode, s) {
    if (s <= 0) return 0;
    var f = s * HINT_BANDS;
    var d = Math.min(1, Math.abs(f - Math.round(f)) / HINT_HALF_WIDTH);
    var hint = f < 0.5 ? 1 : 1 - HINT_DEPTH * (1 - smooth(d));
    var alpha = Math.round(255 * MAX_GLOW[mode] * Math.pow(s, GLOW_GAMMA[mode]) * hint);
    if (alpha <= 0) return 0;
    return pack(palette.sample(HUE_FROM + (HUE_TO - HUE_FROM) * s), alpha);
  }

  function buildPalette() {
    var palette = window.FRINGE && typeof window.FRINGE.sample === 'function' ? window.FRINGE : FALLBACK;
    trailRgb = palette.sample(TRAIL_HUE);
    Object.keys(levelColour).forEach(function (mode) {
      var zone = 0;
      var previous = -1;
      for (var i = 0; i < LEVELS; i++) {
        var w = ((i + 0.5) / LEVELS) * VORTICITY_RANGE - VORTICITY_FLOOR[mode];
        var colour = glowColour(palette, mode, w > 0 ? 1 - Math.exp(-w / VORTICITY_SCALE) : 0);
        if (colour !== previous) {
          zone++;
          previous = colour;
          zoneColour[mode][zone] = colour;
        }
        levelColour[mode][i] = colour;
        levelZone[mode][i] = zone;
      }
    });
  }

  function findTelemetry(canvas) {
    var outputs = {};
    if (!canvas.id) return outputs;
    var nodes = document.querySelectorAll('output[data-telemetry]');
    for (var i = 0; i < nodes.length; i++) {
      var ids = (nodes[i].getAttribute('for') || '').split(/\s+/);
      if (ids.indexOf(canvas.id) !== -1) outputs[nodes[i].getAttribute('data-telemetry')] = nodes[i];
    }
    return outputs;
  }

  function writeText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
  }

  function roundSignificant(value, digits) {
    if (!(value > 0)) return '0';
    var scale = Math.pow(10, Math.floor(Math.log10(value)) - digits + 1);
    return String(Math.round(value / scale) * scale);
  }

  function createFlow(canvas) {
    var ctx = canvas.getContext('2d');
    if (!ctx) return;

    var mode = canvas.getAttribute('data-fluid') === 'cylinder' ? 'cylinder' : 'text';
    var targetSelector = canvas.getAttribute('data-fluid-target');
    var host = canvas.parentElement;
    var telemetry = findTelemetry(canvas);

    // Lattice
    var cssW = 0;
    var cssH = 0;
    var cell = 4;
    var nx = 0;
    var ny = 0;
    var n = 0;
    var f;
    var g;
    var ux;
    var uy;
    var curl;
    var cellZone; // colour zone of |ω| at each lattice cell
    var solid;
    var halo; // text mode: 1 on and just around the obstacle, fading to 0 beyond
    var relax = 1;
    var reynolds = 0;
    var cylinder = null;
    var inflow = new Float32Array(9);

    // Rendering: TEXEL_BUDGET texels per canvas, sampled bilinearly from the lattice.
    var rw = 0;
    var rh = 0;
    var image = null;
    var texels = null;
    var columnCell;
    var columnFrac;
    var rowCell;
    var rowFrac;
    var bloom = []; // shrunken copies of the frame, for the glow
    var trail = []; // recent pointer positions in texels, with times

    // Loop and input
    var running = false;
    var visible = false;
    var frameId = 0;
    var stepsPerFrame = 2;
    var stepCount = 0;
    var tickDebt = 0;
    var previousFrame = 0;
    var probe = null;
    var lastPointer = null;
    var stillTimer = 0; // non-zero while a slice is pending
    var inForeground = false; // counted in foregroundStills
    var stillGeneration = 0; // bumped on cancel, so a stale message is ignored
    // Slices yield through a message, not setTimeout(0), which browsers clamp
    // to 4 ms once nested: that left the CPU idle a third of the time.
    var stillChannel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    if (stillChannel) {
      stillChannel.port1.onmessage = function (event) {
        if (stillTimer && event.data === stillGeneration) developStill();
      };
    }
    var near = false; // cylinder only: within WARM_MARGIN of the screen
    var hasRun = false; // the live loop has shown this flow since the last reset

    // Throughput meter
    var meterCells = 0;
    var meterMs = 0;
    var lastTelemetry = 0;

    function equilibrium(out, offset, stride, rho, u, v) {
      var usq = 1.5 * (u * u + v * v);
      for (var i = 0; i < 9; i++) {
        var eu = 3 * (EX[i] * u + EY[i] * v);
        out[i * stride + offset] = WEIGHT[i] * rho * (1 + eu + 0.5 * eu * eu - usq);
      }
    }

    /* ----- Geometry ----- */

    // Traces the target's real glyphs into the lattice. Returns the letter
    // height in cells, the length scale of the Reynolds number.
    function markTextObstacle() {
      var target = targetSelector ? document.querySelector(targetSelector) : null;
      if (!target) return 0;

      var mask = document.createElement('canvas');
      mask.width = Math.ceil(cssW);
      mask.height = Math.ceil(cssH);
      var m = mask.getContext('2d');
      var style = window.getComputedStyle(target);
      var fontSize = parseFloat(style.fontSize);
      m.font = style.fontStyle + ' ' + style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
      if ('letterSpacing' in m && style.letterSpacing !== 'normal') m.letterSpacing = style.letterSpacing;
      m.textBaseline = 'alphabetic';
      m.fillStyle = '#000';

      // Draw each word where the browser laid it out, so a name that wraps
      // onto two lines is traced on two lines.
      var origin = canvas.getBoundingClientRect();
      var range = document.createRange();
      var walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
      for (var node = walker.nextNode(); node; node = walker.nextNode()) {
        var pattern = /\S+/g;
        var match;
        while ((match = pattern.exec(node.data))) {
          range.setStart(node, match.index);
          range.setEnd(node, match.index + match[0].length);
          var rect = range.getBoundingClientRect();
          var ascent = m.measureText(match[0]).fontBoundingBoxAscent || fontSize * 0.93;
          m.fillText(match[0], rect.left - origin.left, rect.top - origin.top + ascent);
        }
      }

      // Smaller text that should not sit in the shear layer is a flat plate
      // per line of text: [data-fluid-obstacle] inside the same section.
      var section = canvas.parentElement;
      var plates = section ? section.querySelectorAll('[data-fluid-obstacle]') : [];
      Array.prototype.forEach.call(plates, function (element) {
        range.selectNodeContents(element);
        Array.prototype.forEach.call(range.getClientRects(), function (line) {
          if (line.width < 1 || line.height < 1) return;
          m.fillRect(line.left - origin.left - PLATE_PAD_PX, line.top - origin.top - PLATE_PAD_PX,
            line.width + 2 * PLATE_PAD_PX, line.height + 2 * PLATE_PAD_PX);
        });
      });

      var pixels = m.getImageData(0, 0, mask.width, mask.height).data;
      for (var y = 0; y < ny; y++) {
        var py = Math.min(mask.height - 1, Math.floor((y + 0.5) * cell));
        for (var x = 0; x < nx; x++) {
          var px = Math.min(mask.width - 1, Math.floor((x + 0.5) * cell));
          if (pixels[(py * mask.width + px) * 4 + 3] > 110) solid[y * nx + x] = 1;
        }
      }
      return (fontSize * 0.7) / cell; // about the cap height
    }

    // Returns the diameter in cells.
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
      return 2 * radius;
    }

    function reset() {
      for (var y = 0; y < ny; y++) {
        for (var x = 0; x < nx; x++) {
          var k = y * nx + x;
          equilibrium(f, k, n, 1, 0, 0); // at rest
          ux[k] = 0;
          uy[k] = 0;
        }
      }
      stepCount = 0;
      hasRun = false;
    }

    function resize() {
      var rect = canvas.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return false;
      cssW = rect.width;
      cssH = rect.height;

      cell = Math.max(MIN_CELL_PX, Math.sqrt((cssW * cssH) / CELL_BUDGET[mode]));
      nx = Math.ceil(cssW / cell);
      ny = Math.ceil(cssH / cell);
      n = nx * ny;
      f = new Float32Array(9 * n);
      g = new Float32Array(9 * n);
      ux = new Float32Array(n);
      uy = new Float32Array(n);
      curl = new Float32Array(n);
      cellZone = new Uint16Array(n);
      solid = new Uint8Array(n);
      cylinder = null;

      var viscosity = TEXT_VISCOSITY;
      if (mode === 'text') {
        reynolds = (INFLOW_SPEED * markTextObstacle()) / viscosity;
        buildHalo();
      } else {
        var diameter = markCylinder();
        viscosity = Math.max(MIN_VISCOSITY, (INFLOW_SPEED * diameter) / CYLINDER_REYNOLDS);
        reynolds = (INFLOW_SPEED * diameter) / viscosity;
      }
      relax = 1 / (3 * viscosity + 0.5);
      reset();
      sizeTexels();

      writeText(telemetry.re, roundSignificant(reynolds, 2));
      writeText(telemetry.grid, nx + ' × ' + ny);
      return true;
    }

    function buildHalo() {
      var inner = dilate(solid, HALO_CELLS);
      var outer = dilate(solid, 2 * HALO_CELLS);
      halo = new Float32Array(n);
      for (var h = 0; h < n; h++) halo[h] = inner[h] ? 1 : outer[h] ? 0.5 : 0;
    }

    // Traces the name again once its entrance animation (letter spacing,
    // wrapping) has settled. Early on, the flow restarts from rest, so the old
    // outline leaves no trace; later, only cells that change between fluid
    // and solid restart at rest.
    function remask() {
      if (mode !== 'text' || !nx) return;
      var before = solid;
      solid = new Uint8Array(n);
      markTextObstacle();
      buildHalo();
      if (stepCount < REMASK_RESET_STEPS && !(hasRun && !running)) {
        reset();
        if (running) hasRun = true;
        if (!running) update();
        return;
      }
      for (var k = 0; k < n; k++) {
        if (before[k] === solid[k]) continue;
        equilibrium(f, k, n, 1, 0, 0);
        ux[k] = 0;
        uy[k] = 0;
      }
      if (!running) render();
    }

    // A copy of mask with every cell within `radius` cells (square) of a set cell set.
    function dilate(mask, radius) {
      var out = new Uint8Array(n);
      for (var y = 0; y < ny; y++) {
        for (var x = 0; x < nx; x++) {
          if (!mask[y * nx + x]) continue;
          for (var y2 = Math.max(0, y - radius); y2 <= Math.min(ny - 1, y + radius); y2++) {
            for (var x2 = Math.max(0, x - radius); x2 <= Math.min(nx - 1, x + radius); x2++) {
              out[y2 * nx + x2] = 1;
            }
          }
        }
      }
      return out;
    }

    function sizeTexels() {
      var texelPx = Math.max(MIN_TEXEL_PX, Math.sqrt((cssW * cssH) / TEXEL_BUDGET));
      rw = Math.max(16, Math.round(cssW / texelPx));
      rh = Math.max(16, Math.round(cssH / texelPx));
      canvas.width = rw;
      canvas.height = rh;
      image = ctx.createImageData(rw, rh);
      texels = new Uint32Array(image.data.buffer);
      bloom = BLOOM_LAYERS.map(function (layer) {
        var c = document.createElement('canvas');
        c.width = Math.max(4, Math.round(rw / layer.scale));
        c.height = Math.max(4, Math.round(rh / layer.scale));
        var context = c.getContext('2d');
        context.imageSmoothingQuality = 'high';
        return { canvas: c, ctx: context, alpha: layer.alpha, blur: layer.blur };
      });
      columnCell = new Int32Array(rw);
      columnFrac = new Float32Array(rw);
      rowCell = new Int32Array(rh);
      rowFrac = new Float32Array(rh);
      for (var x = 0; x < rw; x++) {
        var lx = Math.min(nx - 1.001, Math.max(0, ((x + 0.5) * cssW) / rw / cell - 0.5));
        columnCell[x] = Math.min(nx - 2, lx | 0);
        columnFrac[x] = lx - columnCell[x];
      }
      for (var y = 0; y < rh; y++) {
        var ly = Math.min(ny - 1.001, Math.max(0, ((y + 0.5) * cssH) / rh / cell - 0.5));
        rowCell[y] = Math.min(ny - 2, ly | 0);
        rowFrac[y] = ly - rowCell[y];
      }
    }

    /* ----- Physics ----- */

    // Moments, the pointer's body and BGK relaxation, unrolled over the nine
    // directions (EX = [0, 1, 0, -1, 0, 1, -1, -1, 1], EY = [0, 0, 1, 0, -1, 1, 1, -1, -1]).
    function collide() {
      var p = probe;
      var cells = f; // locals: typed arrays read through the closure are slower
      var wall = solid;
      var velX = ux;
      var velY = uy;
      var omega = relax;
      var n2 = 2 * n, n3 = 3 * n, n4 = 4 * n, n5 = 5 * n, n6 = 6 * n, n7 = 7 * n, n8 = 8 * n;
      for (var k = 0; k < n; k++) {
        if (wall[k]) continue;
        var f0 = cells[k], f1 = cells[n + k], f2 = cells[n2 + k], f3 = cells[n3 + k], f4 = cells[n4 + k];
        var f5 = cells[n5 + k], f6 = cells[n6 + k], f7 = cells[n7 + k], f8 = cells[n8 + k];
        var rho = f0 + f1 + f2 + f3 + f4 + f5 + f6 + f7 + f8;
        var u = (f1 - f3 + f5 - f6 - f7 + f8) / rho;
        var v = (f2 - f4 + f5 + f6 - f7 - f8) / rho;

        // Inside the disc the fluid takes the pointer's velocity, as a solid
        // body would; its rim sheds vorticity like any other obstacle.
        if (p) {
          var dx = (k % nx) - p.x;
          var dy = ((k / nx) | 0) - p.y;
          var d2 = dx * dx + dy * dy;
          if (d2 < p.outer2) {
            var pull = d2 < p.inner2 ? p.strength : (p.strength * (p.outer2 - d2)) / (p.outer2 - p.inner2);
            u += (p.vx - u) * pull;
            v += (p.vy - v) * pull;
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
        cells[k] = f0 + omega * ((4 / 9) * rho * base - f0);
        cells[n + k] = f1 + omega * (axial * (base + a + 0.5 * a * a) - f1);
        cells[n2 + k] = f2 + omega * (axial * (base + b + 0.5 * b * b) - f2);
        cells[n3 + k] = f3 + omega * (axial * (base - a + 0.5 * a * a) - f3);
        cells[n4 + k] = f4 + omega * (axial * (base - b + 0.5 * b * b) - f4);
        cells[n5 + k] = f5 + omega * (diagonal * (base + c + 0.5 * c * c) - f5);
        cells[n6 + k] = f6 + omega * (diagonal * (base - d + 0.5 * d * d) - f6);
        cells[n7 + k] = f7 + omega * (diagonal * (base - c + 0.5 * c * c) - f7);
        cells[n8 + k] = f8 + omega * (diagonal * (base + d + 0.5 * d * d) - f8);
      }
    }

    // Pull-scheme streaming with half-way bounce-back on solid cells, one
    // direction at a time so reads and writes run along memory. The first and
    // last columns take the inflow and the zero-gradient outflow.
    function stream() {
      var from = f;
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

    function rampInflow() {
      equilibrium(inflow, 0, 1, 1, INFLOW_SPEED * smooth(Math.min(1, stepCount / RAMP_STEPS)), 0);
    }

    // One step's share of the wake kick: a raised-cosine patch in x and y.
    function kickWake() {
      var r = cylinder.r;
      var dv = KICK_SPEED / KICK_STEPS;
      var x0 = Math.ceil(cylinder.x);
      var x1 = Math.min(nx - 1, Math.floor(cylinder.x + r * KICK_LENGTH));
      var y0 = Math.max(0, Math.ceil(cylinder.y - r * KICK_HEIGHT));
      var y1 = Math.min(ny - 1, Math.floor(cylinder.y + r * KICK_HEIGHT));
      for (var y = y0; y <= y1; y++) {
        var wy = Math.cos((Math.PI / 2) * ((y - cylinder.y) / (r * KICK_HEIGHT)));
        for (var x = x0; x <= x1; x++) {
          var k = y * nx + x;
          if (solid[k]) continue;
          var wx = Math.sin((Math.PI * (x - cylinder.x)) / (r * KICK_LENGTH));
          var rho = 0;
          for (var i = 0; i < 9; i++) rho += f[i * n + k];
          equilibrium(f, k, n, rho, ux[k], uy[k] + dv * wx * wx * wy * wy);
        }
      }
    }

    function step() {
      if (stepCount <= RAMP_STEPS) rampInflow();
      if (cylinder && stepCount >= KICK_START && stepCount < KICK_START + KICK_STEPS) kickWake();
      collide();
      stream();
      stepCount++;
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

    /* ----- Isochromatic rendering ----- */

    // |ω| = |∂v/∂x − ∂u/∂y| by central differences (unscaled by ½: the
    // palette scale absorbs it), and its band at every cell. Walls hold zero
    // velocity, so the shear at every obstacle shows.
    function computeCurl() {
      var velX = ux;
      var velY = uy;
      var out = curl;
      var zones = cellZone;
      var levels = levelZone[mode];
      var levelScale = LEVELS / VORTICITY_RANGE;
      for (var y = 1; y < ny - 1; y++) {
        for (var k = y * nx + 1, end = y * nx + nx - 1; k < end; k++) {
          var w = (velY[k + 1] - velY[k - 1]) - (velX[k + nx] - velX[k - nx]);
          if (w < 0) w = -w;
          out[k] = w;
          var level = (w * levelScale) | 0;
          zones[k] = levels[level < LEVELS ? level : LEVELS - 1];
        }
      }
    }

    // Each texel takes the colour of the bilinear |ω| there, so band edges
    // and contour lines follow smooth curves between lattice cells.
    //
    // Colour zones are runs of |ω| and bilinear interpolation stays between
    // its four corners, so where all four corner cells share a zone the texel
    // has that colour too: most of the canvas skips the interpolation.
    function render() {
      computeCurl();
      var out = texels;
      var w = curl;
      var zones = cellZone;
      var colours = levelColour[mode];
      var flat = zoneColour[mode];
      var dark = halo;
      var levelScale = LEVELS / VORTICITY_RANGE;
      var disc = cylinder;
      var o = 0;
      for (var y = 0; y < rh; y++) {
        var rowStart = rowCell[y] * nx;
        var fy = rowFrac[y];
        var ly = rowCell[y] + fy;
        for (var x = 0; x < rw; x++, o++) {
          var k = rowStart + columnCell[x];
          var fx = columnFrac[x];
          // The cylinder is drawn from its true outline, not the lattice's staircase.
          if (disc) {
            var dx = columnCell[x] + fx - disc.x;
            var dy = ly - disc.y;
            if (dx * dx + dy * dy <= disc.r * disc.r) {
              out[o] = 0; // drawn over the light afterwards, as a solid
              continue;
            }
          } else {
            // Light fades out toward the letters, interpolated like |ω|, so
            // each letter sits in a soft dark margin rather than a hard outline.
            var h00 = dark[k], h10 = dark[k + 1], h01 = dark[k + nx], h11 = dark[k + nx + 1];
            if (h00 + h10 + h01 + h11 > 0) {
              var hTop = h00 + (h10 - h00) * fx;
              var hBottom = h01 + (h11 - h01) * fx;
              var shadow = hTop + (hBottom - hTop) * fy;
              if (shadow >= 0.75) {
                out[o] = 0;
                continue;
              }
              var lit = glowAt(w, k, fx, fy, levelScale, colours);
              var keep = 1 - smooth(shadow / 0.75);
              out[o] = ((lit & 0xffffff) | (((lit >>> 24) * keep) << 24)) >>> 0;
              continue;
            }
          }
          var zone = zones[k];
          if (zone === zones[k + 1] && zone === zones[k + nx] && zone === zones[k + nx + 1]) {
            out[o] = flat[zone];
            continue;
          }
          out[o] = glowAt(w, k, fx, fy, levelScale, colours);
        }
      }
      ctx.putImageData(image, 0, 0);
      addLight();
    }

    // The colour of the bilinear |ω| at fraction (fx, fy) of cell k.
    function glowAt(w, k, fx, fy, levelScale, colours) {
      var top = w[k] + (w[k + 1] - w[k]) * fx;
      var bottom = w[k + nx] + (w[k + nx + 1] - w[k + nx]) * fx;
      var level = ((top + (bottom - top) * fy) * levelScale) | 0;
      return colours[level < LEVELS ? level : LEVELS - 1];
    }

    // Bloom and the pointer trail, added on top of the frame. Every layer is
    // shrunk from the clean frame first, then all are added back.
    function addLight() {
      for (var i = 0; i < bloom.length; i++) {
        var layer = bloom[i];
        layer.ctx.clearRect(0, 0, layer.canvas.width, layer.canvas.height);
        if (CAN_FILTER) layer.ctx.filter = 'blur(' + layer.blur + 'px)';
        layer.ctx.drawImage(canvas, 0, 0, layer.canvas.width, layer.canvas.height);
        if (CAN_FILTER) layer.ctx.filter = 'none';
      }
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      for (var j = 0; j < bloom.length; j++) {
        ctx.globalAlpha = bloom[j].alpha;
        ctx.drawImage(bloom[j].canvas, 0, 0, rw, rh);
      }
      ctx.globalAlpha = 1;
      if (running) drawTrail(performance.now());
      ctx.restore();
      if (cylinder) {
        // The cylinder from its true outline, anti-aliased, over its own glow.
        var scale = (cell * rw) / cssW;
        ctx.fillStyle = 'rgb(' + BODY_RGB.join(',') + ')';
        ctx.beginPath();
        ctx.arc((cylinder.x + 0.5) * scale, (cylinder.y + 0.5) * ((cell * rh) / cssH), cylinder.r * scale, 0, 2 * Math.PI);
        ctx.fill();
      }
    }

    function drawTrail(now) {
      while (trail.length && now - trail[0].t > TRAIL_MS) trail.shift();
      var radius = (TRAIL_RADIUS_PX * rw) / cssW;
      for (var i = 0; i < trail.length; i++) {
        var point = trail[i];
        var fade = 1 - (now - point.t) / TRAIL_MS;
        var glow = ctx.createRadialGradient(point.x, point.y, 0, point.x, point.y, radius);
        glow.addColorStop(0, 'rgba(' + trailRgb.join(',') + ',' + (TRAIL_ALPHA * fade * fade).toFixed(3) + ')');
        glow.addColorStop(1, 'rgba(' + trailRgb.join(',') + ',0)');
        ctx.fillStyle = glow;
        ctx.fillRect(point.x - radius, point.y - radius, 2 * radius, 2 * radius);
      }
    }

    /* ----- Telemetry ----- */

    // Throttled to TELEMETRY_MS; `force` writes now (first frame, still frame).
    function writeTelemetry(force) {
      var now = performance.now();
      if (!force && now - lastTelemetry < TELEMETRY_MS) return;
      lastTelemetry = now;
      writeText(telemetry.step, stepCount.toLocaleString('en-US'));
      if (meterMs > 0) {
        var mlups = meterCells / meterMs / 1000; // cells per ms → millions per second
        writeText(telemetry.mlups, String(mlups < 10 ? mlups.toFixed(1) : Math.round(mlups)));
        meterCells = 0;
        meterMs = 0;
      }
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
      frameId = requestAnimationFrame(frame);
      if (!isTickDue(now)) return;

      var started = performance.now();
      for (var s = 0; s < stepsPerFrame; s++) step();
      var elapsed = performance.now() - started;
      meterCells += n * stepsPerFrame;
      meterMs += elapsed;
      if (elapsed > STEP_BUDGET_MS && stepsPerFrame > 1) stepsPerFrame--;
      else if (elapsed < STEP_BUDGET_MS * 0.5 && stepsPerFrame < MAX_STEPS_PER_FRAME) stepsPerFrame++;

      if (!isStable()) reset();
      if (probe) {
        probe.strength *= PROBE_DECAY;
        if (probe.strength < 0.03) probe = null;
      }
      render();
      writeTelemetry(false);
    }

    function start() {
      if (running) return;
      running = true;
      hasRun = true;
      previousFrame = 0;
      frameId = requestAnimationFrame(frame);
    }

    function stop() {
      running = false;
      cancelAnimationFrame(frameId);
    }

    // Motion off: develop the flow in short slices, only while the canvas is
    // on screen, then draw it once and stop.
    // Advances the flow toward STILL_STEPS in short slices, then paints once.
    // On screen with motion off this is the still frame; near the screen it is
    // the cylinder's one-off warm-up, which the live loop takes over on arrival.
    function developStill() {
      stillTimer = 0;
      if (hasRun || !(visible || near || stillAhead()) || (visible && motionOn())) {
        inForeground = setForeground(inForeground, false);
        return;
      }
      inForeground = setForeground(inForeground, visible);
      var started = performance.now();
      var before = stepCount;
      do {
        step();
      } while (stepCount < STILL_STEPS && performance.now() - started < STILL_SLICE_MS);
      meterCells += n * (stepCount - before);
      meterMs += performance.now() - started;
      if (stepCount < STILL_STEPS) {
        scheduleStill();
        return;
      }
      inForeground = setForeground(inForeground, false);
      render();
      writeTelemetry(true);
    }

    function scheduleStill() {
      if (stillChannel) {
        stillTimer = 1;
        stillChannel.port2.postMessage(stillGeneration);
      } else {
        stillTimer = setTimeout(developStill, 0);
      }
    }

    // With motion off, the cylinder's still is the only frame a visitor will
    // see, so it is developed once, wherever the figure is, rather than only
    // near the screen: a fast scroll would otherwise reach it unpainted.
    function stillAhead() {
      return !!cylinder && !motionOn() && !foregroundStills;
    }

    function cancelStill() {
      if (!stillChannel) clearTimeout(stillTimer);
      stillTimer = 0;
      stillGeneration++;
      inForeground = setForeground(inForeground, false);
    }

    // One place decides what runs: nothing off screen (except the cylinder's
    // warm-up when near it); the live loop when motion is on; a single
    // developed still frame when it is off.
    function update() {
      if (!visible) {
        stop();
        if ((near || stillAhead()) && !hasRun && stepCount < STILL_STEPS) {
          if (!stillTimer) developStill();
        } else {
          cancelStill();
        }
        return;
      }
      if (motionOn()) {
        cancelStill();
        start();
        return;
      }
      stop();
      probe = null;
      // Paused after playing: keep the frame on screen. Never played: develop one.
      if (!hasRun && stepCount < STILL_STEPS) {
        if (!stillTimer) developStill();
      } else {
        render();
      }
    }

    /* ----- Input ----- */

    function probeAt(clientX, clientY) {
      if (!nx || !running) return;
      var rect = canvas.getBoundingClientRect();
      var x = (clientX - rect.left) / cell;
      var y = (clientY - rect.top) / cell;
      if (lastPointer) {
        var perStep = 1 / stepsPerFrame;
        var vx = Math.max(-PROBE_MAX_SPEED, Math.min(PROBE_MAX_SPEED, (x - lastPointer.x) * perStep));
        var vy = Math.max(-PROBE_MAX_SPEED, Math.min(PROBE_MAX_SPEED, (y - lastPointer.y) * perStep));
        var radius = Math.max(2, PROBE_RADIUS_PX / cell);
        probe = {
          x: x,
          y: y,
          vx: vx,
          vy: vy,
          strength: 1,
          inner2: radius * radius,
          outer2: 1.69 * radius * radius
        };
      }
      lastPointer = { x: x, y: y };
      trail.push({ x: (x * cell * rw) / cssW, y: (y * cell * rh) / cssH, t: performance.now() });
      if (trail.length > TRAIL_POINTS) trail.shift();
    }

    host.addEventListener('pointermove', function (event) {
      if (event.pointerType !== 'touch') probeAt(event.clientX, event.clientY);
    }, { passive: true });

    host.addEventListener('pointerleave', function () {
      lastPointer = null;
    });

    // Touch keeps reporting while the page scrolls, so a finger drawn across
    // the flow disturbs it even as the visitor scrolls past.
    host.addEventListener('touchmove', function (event) {
      var touch = event.touches[0];
      if (touch) probeAt(touch.clientX, touch.clientY);
    }, { passive: true });

    host.addEventListener('touchend', function () {
      lastPointer = null;
    });

    /* ----- Lifecycle ----- */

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
        cancelStill();
        if (resize()) {
          render();
          update();
        }
      }, 200);
    });

    document.addEventListener('motionchange', update);
    flowUpdates.push(function () {
      if (!stillTimer) update();
    });

    // The name's own layout can change after the flow starts: an entrance
    // animation, a late webfont, a wrap. Re-trace it when it settles.
    var target = mode === 'text' && targetSelector ? document.querySelector(targetSelector) : null;
    if (target) {
      var remaskTimer = 0;
      var scheduleRemask = function () {
        clearTimeout(remaskTimer);
        remaskTimer = setTimeout(remask, REMASK_DELAY_MS);
      };
      target.addEventListener('animationend', scheduleRemask);
      target.addEventListener('transitionend', scheduleRemask);
      if (typeof ResizeObserver === 'function') new ResizeObserver(scheduleRemask).observe(target);
      if (document.fonts && document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', scheduleRemask);
    }

    var rect = canvas.getBoundingClientRect();
    visible = rect.top < window.innerHeight && rect.bottom > 0;
    lastWidth = rect.width;
    if (!resize()) return;
    render(); // the first frame, from rest: black
    writeTelemetry(true);
    if (mode === 'text' && motionOn() && typeof canvas.animate === 'function') {
      canvas.animate([{ opacity: 0 }, { opacity: 1 }], { duration: INTRO_MS, easing: 'cubic-bezier(0.25, 0.1, 0.25, 1)' });
    }
    update();

    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        visible = entries[0].isIntersecting;
        update();
      }).observe(canvas);
      if (cylinder) {
        new IntersectionObserver(function (entries) {
          near = entries[0].isIntersecting;
          update();
        }, { rootMargin: WARM_MARGIN }).observe(canvas);
      }
    }
  }

  function init() {
    buildPalette();
    document.querySelectorAll('canvas[data-fluid]').forEach(createFlow);
  }

  // The text obstacle is traced from real glyph metrics, so wait for fonts.
  var fontsReady = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
  fontsReady.then(function () {
    requestAnimationFrame(init);
  });
})();
