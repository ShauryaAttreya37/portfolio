/**
 * Liquid Glass interactions.
 * - Moves the specular sheen on glass cards to follow the pointer.
 * - Escape closes any screenshot lightbox and returns to its card.
 */
(function () {
  'use strict';

  var GLASS_HOSTS = '.feature, .project, .two-column > article, .skill-groups';
  var hasFinePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  var prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  if (hasFinePointer && !prefersReducedMotion) {
    var pending = null;
    var frameId = 0;

    var applySheen = function () {
      frameId = 0;
      if (!pending) return;
      var rect = pending.host.getBoundingClientRect();
      pending.host.style.setProperty('--mx', Math.round(pending.x - rect.left) + 'px');
      pending.host.style.setProperty('--my', Math.round(pending.y - rect.top) + 'px');
      pending = null;
    };

    document.addEventListener('pointermove', function (event) {
      var host = event.target.closest ? event.target.closest(GLASS_HOSTS) : null;
      if (!host) return;
      pending = { host: host, x: event.clientX, y: event.clientY };
      if (!frameId) frameId = requestAnimationFrame(applySheen);
    }, { passive: true });
  }

  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape' || window.location.hash.indexOf('#modal-') !== 0) return;
    var modal = document.getElementById(window.location.hash.slice(1));
    var closeLink = modal ? modal.querySelector('.glimpse-modal-close') : null;
    if (closeLink) window.location.hash = closeLink.getAttribute('href');
  });
})();
