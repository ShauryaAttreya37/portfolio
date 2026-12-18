/**
 * Lattice Boltzmann chapter: the 3D sphere-wake film and the tabbed plot viewer.
 *
 * The film plays only while it is on screen and motion is on (the site's pause
 * control and the reduced-motion setting both stop it). Without JavaScript it
 * shows its poster and every plot is listed one after another.
 */
(function () {
  'use strict';

  var root = document.documentElement;

  function motionOn() {
    return root.getAttribute('data-motion') !== 'off';
  }

  /* ---------- Film ---------- */
  function initFilm() {
    var film = document.querySelector('[data-film]');
    if (!film) return;
    var visible = !('IntersectionObserver' in window);

    function sync() {
      if (visible && motionOn()) {
        var playing = film.play();
        // A blocked autoplay leaves the poster up, which is the intended fallback.
        if (playing && playing.catch) {
          playing.catch(function (error) {
            if (error.name !== 'NotAllowedError' && error.name !== 'AbortError') {
              console.warn('Sphere-wake film could not play:', error);
            }
          });
        }
      } else if (!film.paused) {
        film.pause();
      }
    }

    if (!visible) {
      new IntersectionObserver(function (entries) {
        visible = entries[0].isIntersecting;
        sync();
      }, { threshold: 0.25 }).observe(film);
    }
    document.addEventListener('motionchange', sync);
    sync();
  }

  /* ---------- Plot tabs ---------- */
  function initPlots() {
    var host = document.querySelector('[data-plots]');
    if (!host) return;
    var list = host.querySelector('[role="tablist"]');
    var tabs = Array.prototype.slice.call(host.querySelectorAll('[role="tab"]'));
    if (!list || !tabs.length) return;

    function panelOf(tab) {
      return document.getElementById(tab.getAttribute('aria-controls'));
    }

    function select(chosen, focus) {
      tabs.forEach(function (tab) {
        var on = tab === chosen;
        tab.setAttribute('aria-selected', String(on));
        tab.tabIndex = on ? 0 : -1;
        panelOf(tab).hidden = !on;
      });
      if (focus) chosen.focus();
    }

    tabs.forEach(function (tab, index) {
      tab.addEventListener('click', function () {
        select(tab, false);
      });
      tab.addEventListener('keydown', function (event) {
        var next = null;
        if (event.key === 'ArrowRight') next = tabs[(index + 1) % tabs.length];
        else if (event.key === 'ArrowLeft') next = tabs[(index - 1 + tabs.length) % tabs.length];
        else if (event.key === 'Home') next = tabs[0];
        else if (event.key === 'End') next = tabs[tabs.length - 1];
        if (!next) return;
        event.preventDefault();
        select(next, true);
      });
    });

    list.hidden = false;
    select(tabs[0], false);
  }

  initFilm();
  initPlots();
})();
