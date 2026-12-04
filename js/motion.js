/**
 * Page motion and UX: navigation, heading reveals, the scroll-lit statement,
 * counting figures, the hero fade, the product-shot scale-in, and lightboxes.
 */
(function () {
  'use strict';

  // Set in <head>: the system setting, overridden by the hero's play/pause button.
  var prefersReducedMotion = document.documentElement.getAttribute('data-motion') === 'off';
  var scrollTasks = [];

  function clamp01(value) {
    return Math.min(1, Math.max(0, value));
  }

  // One rAF-throttled scroll loop drives every scroll-linked effect.
  function runScrollTasks() {
    var viewportHeight = window.innerHeight;
    for (var i = 0; i < scrollTasks.length; i++) {
      scrollTasks[i](viewportHeight);
    }
  }

  var scrollFrame = 0;
  function onScroll() {
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(function () {
      scrollFrame = 0;
      runScrollTasks();
    });
  }

  /* ---------- Navigation ---------- */
  function initNav() {
    var nav = document.querySelector('[data-nav]');
    if (!nav) return;
    var toggle = nav.querySelector('[data-nav-toggle]');
    var links = Array.prototype.slice.call(nav.querySelectorAll('.nav-links a'));

    function setOpen(open) {
      nav.classList.toggle('is-open', open);
      toggle.setAttribute('aria-expanded', String(open));
    }

    toggle.addEventListener('click', function () {
      setOpen(!nav.classList.contains('is-open'));
    });
    links.forEach(function (link) {
      link.addEventListener('click', function () {
        setOpen(false);
      });
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && nav.classList.contains('is-open')) {
        setOpen(false);
        toggle.focus();
      }
    });

    if (!('IntersectionObserver' in window)) return;
    var linkFor = {};
    links.forEach(function (link) {
      var target = document.querySelector(link.getAttribute('href'));
      if (target) linkFor[target.id] = link;
    });
    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        links.forEach(function (link) {
          link.removeAttribute('aria-current');
        });
        var active = linkFor[entry.target.id];
        if (active) active.setAttribute('aria-current', 'true');
      });
    }, { rootMargin: '-45% 0px -50% 0px' });
    Object.keys(linkFor).forEach(function (id) {
      observer.observe(document.getElementById(id));
    });
  }

  /* ---------- Chapter heading reveals ---------- */
  function initReveal() {
    var blocks = document.querySelectorAll('[data-reveal]');
    if (prefersReducedMotion || !('IntersectionObserver' in window)) {
      blocks.forEach(function (block) {
        block.classList.add('is-in');
      });
      return;
    }
    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-in');
        observer.unobserve(entry.target);
      });
    }, { threshold: 0.2 });
    blocks.forEach(function (block) {
      observer.observe(block);
    });
  }

  /* ---------- Statement: words light up as it scrolls through ---------- */
  function initStatement() {
    var statement = document.querySelector('[data-words]');
    if (!statement || prefersReducedMotion) return;

    var words = statement.textContent.trim().split(/\s+/);
    statement.textContent = '';
    var spans = words.map(function (word, index) {
      var span = document.createElement('span');
      span.className = 'w';
      span.textContent = word;
      statement.appendChild(span);
      if (index < words.length - 1) statement.appendChild(document.createTextNode(' '));
      return span;
    });

    var DIM = 0.16;
    scrollTasks.push(function (viewportHeight) {
      var rect = statement.getBoundingClientRect();
      var start = viewportHeight * 0.85;
      var end = viewportHeight * 0.35 - rect.height;
      var progress = clamp01((start - rect.top) / (start - end));
      var lit = progress * spans.length;
      for (var i = 0; i < spans.length; i++) {
        var amount = clamp01(lit - i);
        spans[i].style.opacity = (DIM + (1 - DIM) * amount).toFixed(3);
      }
    });
  }

  /* ---------- Figures that count up once, when first seen ---------- */
  function initCounters() {
    var counters = document.querySelectorAll('[data-count]');
    if (prefersReducedMotion || !('IntersectionObserver' in window)) return;

    var DURATION_MS = 1400;

    function format(value, decimals) {
      return value.toLocaleString('en-US', {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals
      });
    }

    function animate(el) {
      var target = parseFloat(el.getAttribute('data-count'));
      var decimals = parseInt(el.getAttribute('data-decimals') || '0', 10);
      var startTime = performance.now();
      function tick(now) {
        var t = clamp01((now - startTime) / DURATION_MS);
        var eased = 1 - Math.pow(1 - t, 3);
        el.textContent = format(target * eased, decimals);
        if (t < 1) requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    }

    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        animate(entry.target);
        observer.unobserve(entry.target);
      });
    }, { threshold: 0.6 });
    counters.forEach(function (counter) {
      observer.observe(counter);
    });
  }

  /* ---------- Hero copy fades as the flow scrolls away ---------- */
  function initHeroFade() {
    var parts = document.querySelectorAll('[data-hero-content]');
    if (!parts.length || prefersReducedMotion) return;
    scrollTasks.push(function (viewportHeight) {
      var fade = 1 - clamp01(window.scrollY / (viewportHeight * 0.6));
      for (var i = 0; i < parts.length; i++) {
        parts[i].style.opacity = fade.toFixed(3);
      }
    });
  }

  /* ---------- Product shot grows to full size as it arrives ---------- */
  function initScaleIn() {
    var items = document.querySelectorAll('[data-scale-in]');
    if (!items.length || prefersReducedMotion) return;
    var MIN_SCALE = 0.86;
    scrollTasks.push(function (viewportHeight) {
      for (var i = 0; i < items.length; i++) {
        var rect = items[i].getBoundingClientRect();
        var progress = clamp01((viewportHeight - rect.top) / (viewportHeight * 0.75));
        items[i].style.setProperty('--scale', (MIN_SCALE + (1 - MIN_SCALE) * progress).toFixed(4));
      }
    });
  }

  /* ---------- Lightboxes: close without jumping, Escape to close ---------- */
  function initLightboxes() {
    var CLOSE_HASH = '#close';

    function isLightboxHash(hash) {
      return hash.indexOf('#lb-') === 0;
    }

    function cleanUrl() {
      if (window.location.hash === CLOSE_HASH && window.history.replaceState) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      }
    }

    window.addEventListener('hashchange', function () {
      if (isLightboxHash(window.location.hash)) {
        var box = document.getElementById(window.location.hash.slice(1));
        var close = box ? box.querySelector('.lightbox-close') : null;
        if (close) close.focus({ preventScroll: true });
      } else {
        cleanUrl();
      }
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && isLightboxHash(window.location.hash)) {
        window.location.hash = CLOSE_HASH;
      }
    });

    cleanUrl();
  }

  /* ---------- Detail sheets ---------- */
  // A "+" link opens a <dialog> sheet with a chapter's full detail. The
  // browser traps focus, handles Escape and restores focus on close; this adds
  // the close button, backdrop clicks and a scroll lock on the page behind.
  function initSheets() {
    var root = document.documentElement;
    var openers = Array.prototype.slice.call(document.querySelectorAll('[data-sheet-open]'));

    openers.forEach(function (opener) {
      var sheet = document.getElementById(opener.getAttribute('data-sheet-open'));
      if (!sheet) return;
      // Without <dialog> support the sheet's content simply shows inline.
      if (typeof sheet.showModal !== 'function') {
        opener.hidden = true;
        return;
      }
      opener.addEventListener('click', function () {
        sheet.showModal();
        root.classList.add('sheet-open');
        var panel = sheet.querySelector('.sheet-panel');
        if (panel) panel.scrollTop = 0;
      });
      // Safari doesn't focus a clicked button, so return focus explicitly.
      sheet.addEventListener('close', function () {
        opener.focus({ preventScroll: true });
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll('dialog.sheet'), function (sheet) {
      sheet.addEventListener('close', function () {
        root.classList.remove('sheet-open');
      });
      // The panel fills the dialog, so a click on the dialog itself is the backdrop.
      sheet.addEventListener('click', function (event) {
        if (event.target === sheet) sheet.close();
      });
      var closeButton = sheet.querySelector('[data-sheet-close]');
      if (closeButton) {
        closeButton.addEventListener('click', function () {
          sheet.close();
        });
      }
    });
  }

  /* ---------- Play / pause for every animation ---------- */
  // Reduced motion is decided once in <head>; a click flips the stored choice
  // and reloads, so every simulation starts cleanly in the new mode.
  function initMotionToggle() {
    var toggle = document.querySelector('[data-motion-toggle]');
    if (!toggle) return;
    var label = toggle.querySelector('.motion-label');
    var playing = !prefersReducedMotion;
    toggle.classList.toggle('is-paused', !playing);
    label.textContent = playing ? 'Pause animations' : 'Play animations';
    toggle.addEventListener('click', function () {
      try {
        localStorage.setItem('motion', playing ? 'off' : 'on');
      } catch (e) {
        return;
      }
      window.location.reload();
    });
  }

  initMotionToggle();
  initNav();
  initReveal();
  initStatement();
  initCounters();
  initHeroFade();
  initScaleIn();
  initLightboxes();
  initSheets();

  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll, { passive: true });
  runScrollTasks();
})();
