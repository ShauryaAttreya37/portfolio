/**
 * Draggable knowledge-graph sketch for the OpenGraph AI tile.
 * Layout is a spring and charge simulation: edges are springs, nodes repel
 * like charges, and a weak pull keeps the graph centred. It settles and
 * sleeps, then wakes when a node is dragged.
 */
(function () {
  'use strict';

  var canvas = document.querySelector('canvas[data-graph]');
  if (!canvas) return;
  var ctx = canvas.getContext('2d');

  // Lengths are tuned for a 300 px canvas and scaled to the real size.
  var BASE_SIZE = 300;
  var BASE_REPULSION = 1400;
  var BASE_REST = 92; // hub-to-centre spring length
  var LEAF_REST = 0.37; // as a fraction of BASE_REST
  var CROSS_REST = 0.9;
  var SPRING = 0.04;
  var CENTERING = 0.004;
  var DAMPING = 0.82;
  var SLEEP_ENERGY = 0.015;
  var GRAB_RADIUS = 24;
  // Screens up to about 100 Hz advance every frame. Faster ones (120 Hz and up)
  // call requestAnimationFrame more often, so they are held to 60 updates a
  // second: the motion keeps its designed pace and a 60 Hz screen's CPU cost.
  var TICK_MS = 1000 / 60;
  var FAST_FRAME_MS = 9.5;
  var TICK_SLACK_MS = 3; // absorbs frame jitter on a high-refresh screen

  var MODALITIES = ['Tables', 'Text', 'Images', 'Audio', 'Video'];
  // Set in <head>: the system setting, overridden by the hero's play/pause button.
  var prefersReducedMotion = document.documentElement.getAttribute('data-motion') === 'off';

  // Small seeded generator so the graph looks the same on every visit.
  var seed = 11;
  function random() {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  }

  var nodes = [];
  var edges = [];
  function addNode(kind, label) {
    nodes.push({ kind: kind, label: label || '', x: 0, y: 0, vx: 0, vy: 0 });
    return nodes.length - 1;
  }

  var center = addNode('center', 'Graph');
  var leavesByHub = [];
  MODALITIES.forEach(function (name) {
    var hub = addNode('hub', name);
    edges.push([center, hub, 1]);
    var leaves = [];
    var count = 3 + Math.floor(random() * 3);
    for (var i = 0; i < count; i++) {
      var leaf = addNode('leaf');
      edges.push([hub, leaf, LEAF_REST]);
      leaves.push(leaf);
    }
    leavesByHub.push(leaves);
  });
  for (var c = 0; c < 6; c++) {
    var a = leavesByHub[c % 5];
    var b = leavesByHub[(c + 2) % 5];
    edges.push([a[Math.floor(random() * a.length)], b[Math.floor(random() * b.length)], CROSS_REST]);
  }

  var width = 0;
  var height = 0;
  var restUnit = BASE_REST;
  var repulsion = BASE_REPULSION;
  var dragged = -1;
  var running = false;
  var visible = false;
  var frameId = 0;

  function scatter() {
    nodes.forEach(function (node) {
      node.x = width / 2 + (random() - 0.5) * width * 0.6;
      node.y = height / 2 + (random() - 0.5) * height * 0.6;
      node.vx = 0;
      node.vy = 0;
    });
  }

  function resize() {
    var rect = canvas.getBoundingClientRect();
    var first = width === 0;
    width = rect.width;
    height = rect.height;
    var scale = Math.max(0.8, Math.min(width, height * 1.2) / BASE_SIZE);
    restUnit = BASE_REST * scale;
    repulsion = BASE_REPULSION * scale * scale;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (first) scatter();
  }

  function tick() {
    var i;
    var j;
    for (i = 0; i < nodes.length; i++) {
      for (j = i + 1; j < nodes.length; j++) {
        var dx = nodes[j].x - nodes[i].x;
        var dy = nodes[j].y - nodes[i].y;
        var d2 = Math.max(dx * dx + dy * dy, 36);
        var d = Math.sqrt(d2);
        var push = repulsion / d2;
        var fx = (dx / d) * push;
        var fy = (dy / d) * push;
        nodes[i].vx -= fx;
        nodes[i].vy -= fy;
        nodes[j].vx += fx;
        nodes[j].vy += fy;
      }
    }
    edges.forEach(function (edge) {
      var p = nodes[edge[0]];
      var q = nodes[edge[1]];
      var dx = q.x - p.x;
      var dy = q.y - p.y;
      var d = Math.sqrt(dx * dx + dy * dy) || 1;
      var pull = SPRING * (d - edge[2] * restUnit);
      var fx = (dx / d) * pull;
      var fy = (dy / d) * pull;
      p.vx += fx;
      p.vy += fy;
      q.vx -= fx;
      q.vy -= fy;
    });
    var kinetic = 0;
    for (i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (i === dragged) {
        node.vx = 0;
        node.vy = 0;
        continue;
      }
      node.vx = (node.vx + (width / 2 - node.x) * CENTERING) * DAMPING;
      node.vy = (node.vy + (height / 2 - node.y) * CENTERING) * DAMPING;
      node.x = Math.min(width - 8, Math.max(8, node.x + node.vx));
      node.y = Math.min(height - 8, Math.max(8, node.y + node.vy));
      kinetic += node.vx * node.vx + node.vy * node.vy;
    }
    return kinetic / nodes.length;
  }

  function draw() {
    ctx.clearRect(0, 0, width, height);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(29, 29, 31, 0.16)';
    ctx.beginPath();
    edges.forEach(function (edge) {
      ctx.moveTo(nodes[edge[0]].x, nodes[edge[0]].y);
      ctx.lineTo(nodes[edge[1]].x, nodes[edge[1]].y);
    });
    ctx.stroke();

    ctx.font = '600 13px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif';
    nodes.forEach(function (node, index) {
      var radius = node.kind === 'center' ? 8 : node.kind === 'hub' ? 5.5 : 3.5;
      ctx.fillStyle = index === dragged ? '#0071e3' : node.kind === 'leaf' ? '#86868b' : '#1d1d1f';
      ctx.beginPath();
      ctx.arc(node.x, node.y, radius, 0, Math.PI * 2);
      ctx.fill();
      if (node.label) {
        ctx.fillStyle = '#6e6e73';
        ctx.fillText(node.label, node.x + radius + 5, node.y + 4);
      }
    });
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
    tick();
    var energy = tick();
    draw();
    if (energy < SLEEP_ENERGY && dragged < 0) {
      running = false;
      return;
    }
    frameId = requestAnimationFrame(frame);
  }

  function wake() {
    if (running || !visible) return;
    running = true;
    previousFrame = 0;
    frameId = requestAnimationFrame(frame);
  }

  function pointerPosition(event) {
    var rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  canvas.addEventListener('pointerdown', function (event) {
    var p = pointerPosition(event);
    var best = -1;
    var bestDistance = GRAB_RADIUS * GRAB_RADIUS;
    nodes.forEach(function (node, index) {
      var d2 = (node.x - p.x) * (node.x - p.x) + (node.y - p.y) * (node.y - p.y);
      if (d2 < bestDistance) {
        bestDistance = d2;
        best = index;
      }
    });
    if (best < 0) return;
    dragged = best;
    canvas.setPointerCapture(event.pointerId);
    wake();
  });

  canvas.addEventListener('pointermove', function (event) {
    if (dragged < 0) return;
    var p = pointerPosition(event);
    nodes[dragged].x = p.x;
    nodes[dragged].y = p.y;
  });

  function release() {
    dragged = -1;
    wake();
  }
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);

  window.addEventListener('resize', function () {
    resize();
    wake();
    if (!running) draw();
  });

  resize();
  if (prefersReducedMotion) {
    for (var t = 0; t < 400; t++) tick();
    draw();
    visible = true;
  } else if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) {
      visible = entries[0].isIntersecting;
      if (visible) wake();
      else {
        running = false;
        cancelAnimationFrame(frameId);
      }
    }).observe(canvas);
  } else {
    visible = true;
    wake();
  }
})();
