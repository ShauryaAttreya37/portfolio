/**
 * Scroll and pointer motion for the page (the "Motion contract" in
 * portfolio-team/DIRECTION-V2.md). Markup opts in with data attributes; this
 * file only writes classes and CSS custom properties, and the stylesheet
 * decides what they look like.
 *
 *   [data-scene="pin"]    --p 0..1: wrapper top at viewport top → bottom at viewport bottom
 *   [data-scene="pass"]   --p 0..1: entering at the bottom → leaving at the top
 *                         --v 0..1: 1 when centred in the viewport, 0 at the edges
 *   [data-reveal]         .is-in once 15% is visible; ="words" splits into .w > .wi (--i)
 *   [data-words]          .hw words, each with --on 0..1 from the nearest scene's --p
 *   [data-spotlight]      --mx, --my: pointer position in px inside the element
 *   [data-tilt]           --rx, --ry: up to 5deg toward the pointer (fine pointers)
 *   [data-magnetic]       drifts up to 8px toward a pointer within 80px (fine pointers)
 *   [data-parallax="N"]   --y = (element centre − viewport centre) × N, in px
 *   html.is-scrolled      once scrollY > 8
 *   html.has-cinema       set at start, so CSS can hide reveal states only when
 *                         this script runs (without it, content stays visible)
 *
 * One passive scroll listener and one rAF per frame; IntersectionObserver keeps
 * the per-frame work to elements near the viewport, and each frame reads every
 * rect before it writes anything. With <html data-motion="off"> everything sits
 * in its final state (--p 1, --v 1, words on, reveals shown, no pointer
 * tracking); motion.js announces changes with a `motionchange` event.
 */
(function () {
  'use strict';

  var root = document.documentElement;
  root.classList.add('has-cinema');

  var REVEAL_FRACTION = 0.15;
  var WORD_SPAN = 0.15; // each scroll-lit word turns on over this much of --p
  var WORD_SPREAD = 0.85; // word k starts at k/n × WORD_SPREAD
  var SCROLLED_PX = 8;
  var TILT_MAX_DEG = 5;
  var MAGNET_RANGE_PX = 80;
  var MAGNET_MAX_PX = 8;
  var MAGNET_PULL = 0.25; // share of the pointer offset, before the cap
  var FOLLOW = 0.18; // per-frame easing for tilt and magnetic
  var SETTLE = 0.01;
  var EPSILON = 0.0005;

  var hasObserver = 'IntersectionObserver' in window;
  var finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');

  function motionOn() {
    return root.getAttribute('data-motion') !== 'off';
  }

  function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  function all(selector) {
    return Array.prototype.slice.call(document.querySelectorAll(selector));
  }

  function setVar(el, name, value, digits) {
    el.style.setProperty(name, value.toFixed(digits === undefined ? 4 : digits));
  }

  /* ---------- Word splitting ---------- */

  // Wrap every word of el's text in spans built by make(word, index), leaving
  // inner elements (<cite>, <a>, <i>, <sub>, <br>…) and the whitespace between
  // words in place. Returns the spans that carry the per-word variables.
  function splitWords(el, make) {
    var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
    var nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    var words = [];
    nodes.forEach(function (node) {
      if (!node.nodeValue.trim()) return;
      var fragment = document.createDocumentFragment();
      node.nodeValue.split(/(\s+)/).forEach(function (part) {
        if (!part) return;
        if (/^\s+$/.test(part)) {
          fragment.appendChild(document.createTextNode(part));
          return;
        }
        var built = make(part, words.length);
        words.push(built.target);
        fragment.appendChild(built.node);
      });
      node.parentNode.replaceChild(fragment, node);
    });
    return words;
  }

  // Screen readers can pause at every inline-block word span. When the element
  // holds nothing focusable, the split copy is hidden from them and an intact,
  // visually hidden copy is read instead. With links or buttons inside, the
  // split text stays in the reading order (each word keeps its real spaces),
  // since focusable content must never sit under aria-hidden.
  var SR_ONLY = 'position:absolute;width:1px;height:1px;margin:-1px;padding:0;' +
    'overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0';

  function splitAccessibly(el, make) {
    if (el.querySelector('a, button, input, select, textarea, [tabindex]')) return splitWords(el, make);
    var spoken = document.createElement('span');
    spoken.setAttribute('style', SR_ONLY);
    var shown = document.createElement('span');
    shown.setAttribute('aria-hidden', 'true');
    while (el.firstChild) {
      spoken.appendChild(el.firstChild.cloneNode(true));
      shown.appendChild(el.firstChild);
    }
    el.appendChild(spoken);
    el.appendChild(shown);
    return splitWords(shown, make);
  }

  function revealWord(word, index) {
    var outer = document.createElement('span');
    outer.className = 'w';
    var inner = document.createElement('span');
    inner.className = 'wi';
    inner.style.setProperty('--i', String(index));
    inner.textContent = word;
    outer.appendChild(inner);
    return { node: outer, target: inner };
  }

  function litWord(word) {
    var span = document.createElement('span');
    span.className = 'hw';
    span.textContent = word;
    return { node: span, target: span };
  }

  /* ---------- Registry ---------- */

  var scenes = []; // { el, mode, p, v, words: [{ list, on }] }
  var sceneOf = new Map();
  var parallax = []; // { el, factor, y, parallax: true }
  var recordsOf = new Map(); // observed element → records it gates
  var active = new Set(); // records near the viewport
  var settling = new Set(); // records that just left: one last update

  function addScene(el, mode) {
    var record = { el: el, mode: mode, p: -1, v: -1, words: [] };
    scenes.push(record);
    sceneOf.set(el, record);
    return record;
  }

  all('[data-scene]').forEach(function (el) {
    addScene(el, el.getAttribute('data-scene') === 'pin' ? 'pin' : 'pass');
  });

  all('[data-words]').forEach(function (el) {
    var list = splitAccessibly(el, litWord);
    var host = el.closest('[data-scene]');
    // With no scene around it, the text lights up as it passes on its own.
    var record = host ? sceneOf.get(host) : addScene(el, 'pass');
    record.words.push({ list: list, on: list.map(function () { return -1; }) });
  });

  all('[data-parallax]').forEach(function (el) {
    var factor = parseFloat(el.getAttribute('data-parallax'));
    if (isFinite(factor)) parallax.push({ el: el, factor: factor, y: 0, parallax: true });
  });

  var nearObserver = hasObserver
    ? new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        recordsOf.get(entry.target).forEach(function (record) {
          if (entry.isIntersecting) active.add(record);
          else if (active.delete(record)) settling.add(record);
        });
      });
      requestUpdate();
    }, { rootMargin: '25% 0px 25% 0px' })
    : null;

  // A parallax element is gated by its parent: the observer sees the element
  // after its own --y shift, which could hold it outside the margin for good.
  scenes.concat(parallax).forEach(function (record) {
    if (!nearObserver) {
      active.add(record);
      return;
    }
    var target = record.parallax && record.el.parentElement ? record.el.parentElement : record.el;
    if (!recordsOf.has(target)) {
      recordsOf.set(target, []);
      nearObserver.observe(target);
    }
    recordsOf.get(target).push(record);
  });

  /* ---------- Scroll frame: read everything, then write ---------- */

  var viewportHeight = window.innerHeight;
  var scrolled = null;
  var frame = 0;

  function requestUpdate() {
    if (!frame) frame = requestAnimationFrame(update);
  }

  function measure(record) {
    var rect = record.el.getBoundingClientRect();
    var vh = viewportHeight;
    if (record.parallax) {
      // Take out the offset this script applied, so --y never feeds back
      // (assumes the stylesheet translates the element by --y).
      var centre = rect.top + rect.height / 2 - record.y;
      return { y: (centre - vh / 2) * record.factor };
    }
    if (record.mode === 'pin') {
      var travel = rect.height - vh;
      return { p: travel > 0 ? clamp01(-rect.top / travel) : (rect.top <= 0 ? 1 : 0) };
    }
    var middle = rect.top + rect.height / 2;
    return {
      p: clamp01((vh - rect.top) / (vh + rect.height)),
      v: clamp01(1 - Math.abs(middle - vh / 2) / ((vh + rect.height) / 2))
    };
  }

  function writeScene(record, p, v) {
    if (Math.abs(p - record.p) > EPSILON) {
      record.p = p;
      setVar(record.el, '--p', p);
    }
    if (record.mode === 'pass' && Math.abs(v - record.v) > EPSILON) {
      record.v = v;
      setVar(record.el, '--v', v);
    }
    record.words.forEach(function (group) {
      var n = group.list.length;
      group.list.forEach(function (word, k) {
        var on = clamp01((p - (k / n) * WORD_SPREAD) / WORD_SPAN);
        if (Math.abs(on - group.on[k]) > 0.004) {
          group.on[k] = on;
          setVar(word, '--on', on, 3);
        }
      });
    });
  }

  function update() {
    frame = 0;
    var isScrolled = (window.scrollY || window.pageYOffset) > SCROLLED_PX;
    if (isScrolled !== scrolled) {
      scrolled = isScrolled;
      root.classList.toggle('is-scrolled', isScrolled);
    }
    if (!motionOn()) return;

    var records = [];
    active.forEach(function (r) { records.push(r); });
    settling.forEach(function (r) { if (!active.has(r)) records.push(r); });
    settling.clear();
    var readings = records.map(measure);
    records.forEach(function (record, i) {
      var reading = readings[i];
      if (!record.parallax) {
        writeScene(record, reading.p, reading.v);
      } else if (Math.abs(reading.y - record.y) > 0.05) {
        record.y = reading.y;
        setVar(record.el, '--y', reading.y, 2);
      }
    });
  }

  window.addEventListener('scroll', requestUpdate, { passive: true });
  window.addEventListener('resize', function () {
    viewportHeight = window.innerHeight;
    requestUpdate();
  }, { passive: true });

  /* ---------- Reveals ---------- */

  var reveals = all('[data-reveal]');
  reveals.forEach(function (el) {
    if (el.getAttribute('data-reveal') === 'words') splitAccessibly(el, revealWord);
  });

  function show(el) {
    el.classList.add('is-in');
  }

  // 15% of the element, or 15% of the viewport for elements taller than it.
  var revealObserver = hasObserver
    ? new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        if (entry.intersectionRatio >= REVEAL_FRACTION ||
            entry.intersectionRect.height >= viewportHeight * REVEAL_FRACTION) {
          show(entry.target);
          revealObserver.unobserve(entry.target);
        }
      });
    }, { threshold: [0, 0.02, 0.05, 0.1, REVEAL_FRACTION] })
    : null;

  /* ---------- Pointer: spotlight, tilt, magnetic ---------- */

  var followers = new Set(); // tilt and magnetic records easing toward a target
  var followFrame = 0;

  function follow() {
    followFrame = 0;
    followers.forEach(function (f) {
      f.x += (f.tx - f.x) * FOLLOW;
      f.y += (f.ty - f.y) * FOLLOW;
      var done = Math.abs(f.tx - f.x) < SETTLE && Math.abs(f.ty - f.y) < SETTLE;
      if (done) {
        f.x = f.tx;
        f.y = f.ty;
      }
      f.write(f);
      if (done && !f.tracking) followers.delete(f);
    });
    if (followers.size) followFrame = requestAnimationFrame(follow);
  }

  function nudge(f) {
    followers.add(f);
    if (!followFrame) followFrame = requestAnimationFrame(follow);
  }

  function pointerAllowed(event) {
    return motionOn() && event.pointerType !== 'touch';
  }

  all('[data-spotlight]').forEach(function (el) {
    var pending = null;
    var queued = 0;
    el.addEventListener('pointermove', function (event) {
      if (!pointerAllowed(event)) return;
      pending = event;
      if (queued) return;
      queued = requestAnimationFrame(function () {
        queued = 0;
        var rect = el.getBoundingClientRect();
        setVar(el, '--mx', pending.clientX - rect.left, 1);
        setVar(el, '--my', pending.clientY - rect.top, 1);
      });
    }, { passive: true });
  });

  function writeTilt(f) {
    setVar(f.el, '--rx', f.x, 3);
    setVar(f.el, '--ry', f.y, 3);
  }

  var tilts = all('[data-tilt]').map(function (el) {
    var f = { el: el, x: 0, y: 0, tx: 0, ty: 0, tracking: false, write: writeTilt };
    el.addEventListener('pointermove', function (event) {
      if (!pointerAllowed(event) || !finePointer.matches) return;
      var rect = el.getBoundingClientRect();
      var u = (event.clientX - rect.left) / rect.width - 0.5;
      var v = (event.clientY - rect.top) / rect.height - 0.5;
      f.tx = -v * 2 * TILT_MAX_DEG; // rotateX: the edge nearest the pointer tips toward the viewer
      f.ty = u * 2 * TILT_MAX_DEG;
      f.tracking = true;
      nudge(f);
    }, { passive: true });
    el.addEventListener('pointerleave', function () {
      f.tx = 0;
      f.ty = 0;
      f.tracking = false;
      nudge(f);
    });
    return f;
  });

  // Magnetic elements move with the CSS `translate` property, which composes
  // with any `transform` the stylesheet gives them.
  function writeMagnet(f) {
    f.el.style.translate = f.x || f.y ? f.x.toFixed(2) + 'px ' + f.y.toFixed(2) + 'px' : '';
  }

  var magnets = all('[data-magnetic]').map(function (el) {
    return { el: el, x: 0, y: 0, tx: 0, ty: 0, tracking: false, near: !hasObserver, write: writeMagnet };
  });

  var lastPointer = null;
  var magnetFrame = 0;

  function pullMagnets() {
    magnetFrame = 0;
    var near = magnets.filter(function (m) { return m.near; });
    var rects = near.map(function (m) { return m.el.getBoundingClientRect(); });
    near.forEach(function (m, i) {
      // The rect includes this script's own translate: take it out.
      var left = rects[i].left - m.x;
      var top = rects[i].top - m.y;
      var width = rects[i].width;
      var height = rects[i].height;
      var px = lastPointer.clientX;
      var py = lastPointer.clientY;
      var gapX = Math.max(left - px, 0, px - (left + width));
      var gapY = Math.max(top - py, 0, py - (top + height));
      var gap = Math.sqrt(gapX * gapX + gapY * gapY);
      var tx = 0;
      var ty = 0;
      if (gap < MAGNET_RANGE_PX) {
        var dx = px - (left + width / 2);
        var dy = py - (top + height / 2);
        var length = Math.sqrt(dx * dx + dy * dy) || 1;
        var reach = Math.min(MAGNET_MAX_PX, length * MAGNET_PULL) * (1 - gap / MAGNET_RANGE_PX);
        tx = (dx / length) * reach;
        ty = (dy / length) * reach;
      }
      if (tx !== m.tx || ty !== m.ty) {
        m.tx = tx;
        m.ty = ty;
        m.tracking = tx !== 0 || ty !== 0;
        nudge(m);
      }
    });
  }

  if (magnets.length) {
    if (hasObserver) {
      var magnetObserver = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          magnets.forEach(function (m) {
            if (m.el === entry.target) m.near = entry.isIntersecting;
          });
        });
      });
      magnets.forEach(function (m) { magnetObserver.observe(m.el); });
    }
    document.addEventListener('pointermove', function (event) {
      if (!pointerAllowed(event) || !finePointer.matches) return;
      lastPointer = event;
      if (!magnetFrame) magnetFrame = requestAnimationFrame(pullMagnets);
    }, { passive: true });
  }

  /* ---------- Motion on / off ---------- */

  function settleAll() {
    scenes.forEach(function (record) { writeScene(record, 1, 1); });
    parallax.forEach(function (record) {
      record.y = 0;
      setVar(record.el, '--y', 0, 2);
    });
    tilts.concat(magnets).forEach(function (f) {
      f.x = f.y = f.tx = f.ty = 0;
      f.tracking = false;
      f.write(f);
      followers.delete(f);
    });
    reveals.forEach(show);
    if (revealObserver) revealObserver.disconnect();
  }

  function applyMotion() {
    if (!motionOn()) {
      settleAll();
      requestUpdate(); // keeps html.is-scrolled current
      return;
    }
    // On: scenes follow the scroll again; reveals already shown stay shown.
    reveals.forEach(function (el) {
      if (el.classList.contains('is-in')) return;
      if (revealObserver) revealObserver.observe(el);
      else show(el);
    });
    scenes.concat(parallax).forEach(function (record) { settling.add(record); });
    requestUpdate();
  }

  document.addEventListener('motionchange', applyMotion);
  window.addEventListener('load', requestUpdate);
  applyMotion();
})();
