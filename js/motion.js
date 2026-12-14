/**
 * Page behaviour: the section navigation and the play/pause control for every
 * simulation.
 *
 * Motion state lives on <html data-motion="on|off">. The inline script in
 * <head> sets it before first paint (the visitor's stored choice, else the
 * system's reduced-motion setting). This file flips it live, without a reload,
 * and announces every change as a `motionchange` CustomEvent on `document`
 * (detail: { motion: 'on' | 'off' }), which each simulation listens for.
 */
(function () {
  'use strict';

  var root = document.documentElement;
  var STORAGE_KEY = 'motion';
  var STORAGE_BLOCKED_NOTE = 'Your browser blocked saving this choice, so it applies to this visit only.';

  function motionOn() {
    return root.getAttribute('data-motion') !== 'off';
  }

  /* ---------- Navigation ---------- */
  function initNav() {
    var nav = document.querySelector('[data-nav]');
    if (!nav) return;
    var toggle = nav.querySelector('[data-nav-toggle]');
    var links = Array.prototype.slice.call(nav.querySelectorAll('.nav-links a'));

    function setOpen(open) {
      nav.classList.toggle('is-open', open);
      if (toggle) toggle.setAttribute('aria-expanded', String(open));
    }

    if (toggle) {
      toggle.addEventListener('click', function () {
        setOpen(!nav.classList.contains('is-open'));
      });
      document.addEventListener('keydown', function (event) {
        if (event.key === 'Escape' && nav.classList.contains('is-open')) {
          setOpen(false);
          toggle.focus();
        }
      });
    }
    links.forEach(function (link) {
      link.addEventListener('click', function () {
        setOpen(false);
      });
    });

    // Mark the section in view as the current location.
    if (!('IntersectionObserver' in window)) return;
    var linkFor = {};
    links.forEach(function (link) {
      var href = link.getAttribute('href');
      var target = href && href.charAt(0) === '#' ? document.getElementById(href.slice(1)) : null;
      if (target) linkFor[target.id] = link;
    });
    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        links.forEach(function (link) {
          link.removeAttribute('aria-current');
        });
        var active = linkFor[entry.target.id];
        if (active) active.setAttribute('aria-current', 'location');
      });
    }, { rootMargin: '-45% 0px -50% 0px' });
    Object.keys(linkFor).forEach(function (id) {
      observer.observe(document.getElementById(id));
    });
  }

  /* ---------- Play / pause for every simulation ---------- */

  function setMotion(on) {
    root.setAttribute('data-motion', on ? 'on' : 'off');
    // CSS keyed to [data-motion="off"] stops new animations; finish any that
    // are mid-flight so nothing keeps moving after the switch.
    if (!on && document.getAnimations) {
      document.getAnimations().forEach(function (animation) {
        try {
          animation.finish();
        } catch (e) {
          animation.cancel(); // an infinite animation cannot finish
        }
      });
    }
    document.dispatchEvent(new CustomEvent('motionchange', { detail: { motion: on ? 'on' : 'off' } }));
  }

  function storeChoice(on) {
    try {
      localStorage.setItem(STORAGE_KEY, on ? 'on' : 'off');
      return true;
    } catch (e) {
      return false;
    }
  }

  function hasStoredChoice() {
    try {
      return localStorage.getItem(STORAGE_KEY) !== null;
    } catch (e) {
      return false;
    }
  }

  function initMotionToggle() {
    var toggles = Array.prototype.slice.call(document.querySelectorAll('[data-motion-toggle]'));
    var status = document.querySelector('[data-motion-status]');

    function render() {
      var on = motionOn();
      toggles.forEach(function (toggle) {
        toggle.classList.toggle('is-paused', !on);
        var label = toggle.querySelector('.motion-label') || toggle;
        label.textContent = on ? 'Pause the simulations' : 'Play the simulations';
      });
    }

    // Saving can fail (storage blocked, some private modes). The switch still
    // applies; the visitor is told it won't be remembered.
    function reportStorage(saved) {
      var note = saved ? '' : STORAGE_BLOCKED_NOTE;
      if (status) status.textContent = note;
      toggles.forEach(function (toggle) {
        if (note) toggle.setAttribute('title', note);
        else toggle.removeAttribute('title');
      });
    }

    toggles.forEach(function (toggle) {
      toggle.addEventListener('click', function () {
        var on = !motionOn();
        setMotion(on);
        render();
        reportStorage(storeChoice(on));
      });
    });

    // Follow a change to the system setting, unless the visitor chose here.
    if (window.matchMedia) {
      var query = window.matchMedia('(prefers-reduced-motion: reduce)');
      var onChange = function () {
        if (hasStoredChoice()) return;
        setMotion(!query.matches);
        render();
      };
      if (query.addEventListener) query.addEventListener('change', onChange);
      else if (query.addListener) query.addListener(onChange);
    }

    render();
  }

  initNav();
  initMotionToggle();
})();
