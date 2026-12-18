/**
 * Lattice Boltzmann chapter: the tabbed plot viewer. Without JavaScript every
 * plot is listed one after another.
 */
(function () {
  'use strict';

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

  initPlots();
})();
