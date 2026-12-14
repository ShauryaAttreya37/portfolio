/**
 * Liquid-glass haze over the Aether badge photo.
 *
 *   <a data-glass> <img class="glass-sharp"> <img class="glass-haze">
 *                  <canvas class="glass-canvas"> <span class="glass-sheen"> </a>
 *
 * A frosted copy of the photo sits over the sharp one. Moving the pointer, or
 * dragging a finger, wipes a fluid trail through the haze: each splat keeps the
 * pointer's momentum, spreads and fades like a smear on wet glass, and the haze
 * drifts back over a couple of seconds. The canvas draws the sharp photo only
 * where the trail has cleared it. When nobody is touching it, a slow wander
 * keeps the effect visible, unless motion is paused.
 */
(function () {
  'use strict';

  var root = document.querySelector('[data-glass]');
  if (!root) return;
  var sharp = root.querySelector('.glass-sharp');
  var canvas = root.querySelector('.glass-canvas');
  var ctx = canvas && canvas.getContext('2d');
  if (!sharp || !ctx) return;

  var mask = document.createElement('canvas');
  var mctx = mask.getContext('2d');

  // Set in <head>: the system setting, overridden by the hero's play/pause button.
  var prefersReducedMotion = document.documentElement.getAttribute('data-motion') === 'off';
  var LOW_POWER = window.matchMedia('(max-width: 700px), (pointer: coarse)').matches;

  var MASK_SCALE = 0.5; // the trail is soft, so its mask can be half resolution
  var HAZE_RETURN = 0.024; // share of the clearing lost each frame
  var SPLAT_LIFE = 70; // frames
  var MAX_SPLATS = 120;
  var BASE_RADIUS = LOW_POWER ? 34 : 44; // CSS px
  var SPLAT_SPACING = 0.35; // of the radius, between splats on a fast stroke
  var FRICTION = 0.92;
  var SPREAD = 1.012;
  var RIM_FRAMES = 22; // young splats get a faint specular rim, like a droplet edge
  var IDLE_AFTER_MS = 2500;
  var WANDER_RATE = 0.00042; // radians per ms
  var REST_FRAMES = 240; // with motion paused, stop drawing this long after input
  // Screens up to about 100 Hz advance every frame. Faster ones (120 Hz and up)
  // call requestAnimationFrame more often, so they are held to 60 updates a
  // second: the motion keeps its designed pace and a 60 Hz screen's CPU cost.
  var TICK_MS = 1000 / 60;
  var FAST_FRAME_MS = 9.5;
  var TICK_SLACK_MS = 3; // absorbs frame jitter on a high-refresh screen

  var w = 0;
  var h = 0;
  var dpr = 1;
  var splats = [];
  var lastPoint = null;
  var lastInput = -Infinity;
  var visible = false;
  var running = false;
  var frameId = 0;
  var restFrames = 0;
  var ready = false;

  function resize() {
    // Layout size, not the on-screen rect: the figure is scaled in as it arrives.
    w = root.offsetWidth;
    h = root.offsetHeight;
    if (w < 10 || h < 10) return false;
    dpr = Math.min(window.devicePixelRatio || 1, LOW_POWER ? 1.5 : 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    mask.width = Math.max(1, Math.round(w * MASK_SCALE));
    mask.height = Math.max(1, Math.round(h * MASK_SCALE));
    return true;
  }

  function toLocal(clientX, clientY) {
    var rect = root.getBoundingClientRect();
    return {
      x: ((clientX - rect.left) / rect.width) * w,
      y: ((clientY - rect.top) / rect.height) * h
    };
  }

  function addSplat(x, y, vx, vy) {
    if (splats.length >= MAX_SPLATS) splats.shift();
    splats.push({ x: x, y: y, vx: vx, vy: vy, r: BASE_RADIUS * (0.8 + Math.random() * 0.4), age: 0 });
  }

  // Lay splats along the stroke so a fast flick still leaves a continuous trail.
  function strokeTo(x, y) {
    if (!lastPoint) {
      addSplat(x, y, 0, 0);
      lastPoint = { x: x, y: y };
      return;
    }
    var dx = x - lastPoint.x;
    var dy = y - lastPoint.y;
    var distance = Math.sqrt(dx * dx + dy * dy);
    var steps = Math.max(1, Math.ceil(distance / (BASE_RADIUS * SPLAT_SPACING)));
    var vx = (dx / steps) * 0.35;
    var vy = (dy / steps) * 0.35;
    for (var i = 1; i <= steps; i++) {
      addSplat(lastPoint.x + (dx * i) / steps, lastPoint.y + (dy * i) / steps, vx, vy);
    }
    lastPoint = { x: x, y: y };
  }

  function onInput(clientX, clientY) {
    if (!ready) return;
    var p = toLocal(clientX, clientY);
    strokeTo(p.x, p.y);
    lastInput = performance.now();
    root.style.setProperty('--gx', ((p.x / w) * 100).toFixed(1) + '%');
    root.style.setProperty('--gy', ((p.y / h) * 100).toFixed(1) + '%');
    restFrames = REST_FRAMES;
    start();
  }

  // An unhurried figure-eight across the photo while nobody is touching it.
  function wander(now) {
    var t = now * WANDER_RATE;
    var x = w * (0.5 + 0.36 * Math.sin(t));
    var y = h * (0.5 + 0.28 * Math.sin(2 * t + 0.6));
    strokeTo(x, y);
  }

  function advance() {
    mctx.globalCompositeOperation = 'destination-out';
    mctx.fillStyle = 'rgba(0, 0, 0, ' + HAZE_RETURN + ')';
    mctx.fillRect(0, 0, mask.width, mask.height);
    mctx.globalCompositeOperation = 'source-over';

    for (var i = splats.length - 1; i >= 0; i--) {
      var s = splats[i];
      s.age++;
      if (s.age > SPLAT_LIFE) {
        splats.splice(i, 1);
        continue;
      }
      s.x += s.vx;
      s.y += s.vy;
      s.vx *= FRICTION;
      s.vy *= FRICTION;
      s.r *= SPREAD;
      var alpha = 0.55 * (1 - s.age / SPLAT_LIFE);
      var cx = s.x * MASK_SCALE;
      var cy = s.y * MASK_SCALE;
      var r = s.r * MASK_SCALE;
      var gradient = mctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      gradient.addColorStop(0, 'rgba(255, 255, 255, ' + alpha + ')');
      gradient.addColorStop(0.6, 'rgba(255, 255, 255, ' + alpha * 0.6 + ')');
      gradient.addColorStop(1, 'rgba(255, 255, 255, 0)');
      mctx.fillStyle = gradient;
      mctx.fillRect(cx - r, cy - r, r * 2, r * 2);
    }
  }

  function draw() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(mask, 0, 0, canvas.width, canvas.height);
    ctx.globalCompositeOperation = 'source-in';
    ctx.drawImage(sharp, 0, 0, canvas.width, canvas.height);
    ctx.globalCompositeOperation = 'source-over';

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineWidth = 1;
    for (var i = 0; i < splats.length; i++) {
      var s = splats[i];
      if (s.age > RIM_FRAMES) continue;
      ctx.strokeStyle = 'rgba(255, 255, 255, ' + (0.1 * (1 - s.age / RIM_FRAMES)).toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r * 0.82, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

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
    var idle = now - lastInput > IDLE_AFTER_MS;
    if (idle) {
      if (prefersReducedMotion) {
        if (--restFrames <= 0) {
          stop();
          return;
        }
      } else {
        wander(now);
      }
    }
    advance();
    draw();
    frameId = requestAnimationFrame(frame);
  }

  function start() {
    if (running || !visible || !ready) return;
    running = true;
    previousFrame = 0;
    frameId = requestAnimationFrame(frame);
  }

  function stop() {
    running = false;
    cancelAnimationFrame(frameId);
  }

  // With motion paused, show one cleared streak so the idea is clear at a glance.
  function drawStillStreak() {
    for (var i = 0; i <= 24; i++) {
      var t = i / 24;
      strokeTo(w * (0.2 + 0.6 * t), h * (0.55 - 0.18 * Math.sin(t * Math.PI)));
    }
    for (var k = 0; k < 12; k++) advance();
    draw();
    lastPoint = null;
  }

  function mount() {
    if (ready || !resize()) return;
    ready = true;
    root.classList.add('is-ready');
    if (prefersReducedMotion) drawStillStreak();
    else start();
  }

  root.addEventListener('pointermove', function (event) {
    if (event.pointerType !== 'touch') onInput(event.clientX, event.clientY);
  }, { passive: true });
  root.addEventListener('pointerleave', function () {
    lastPoint = null;
  });
  root.addEventListener('touchmove', function (event) {
    var touch = event.touches[0];
    if (touch) onInput(touch.clientX, touch.clientY);
  }, { passive: true });
  root.addEventListener('touchend', function () {
    lastPoint = null;
  });

  var resizeTimer = 0;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      if (!ready) return;
      var width = root.offsetWidth;
      if (Math.abs(width - w) < 2) return; // ignore the mobile address bar
      resize();
      draw();
    }, 150);
  });

  if (sharp.complete && sharp.naturalWidth) mount();
  else sharp.addEventListener('load', mount);

  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) {
      visible = entries[0].isIntersecting;
      if (visible && !prefersReducedMotion) start();
      else if (!visible) stop();
    }, { rootMargin: '100px' }).observe(root);
  } else {
    visible = true;
    start();
  }
})();
