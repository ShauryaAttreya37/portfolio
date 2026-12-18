/**
 * Looping films (the Aether badge, the LBM sphere wake): each <video data-film>
 * plays only while it is on screen and motion is on. The site's pause control
 * and the reduced-motion setting both stop it. Without JavaScript, or when the
 * browser blocks autoplay, the poster stays up.
 */
(function () {
  'use strict';

  var root = document.documentElement;

  function motionOn() {
    return root.getAttribute('data-motion') !== 'off';
  }

  function initFilm(film) {
    var visible = !('IntersectionObserver' in window);

    function sync() {
      if (visible && motionOn()) {
        var playing = film.play();
        if (playing && playing.catch) {
          playing.catch(function (error) {
            if (error.name !== 'NotAllowedError' && error.name !== 'AbortError') {
              console.warn('Film could not play:', film.currentSrc || film.src, error);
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

  Array.prototype.forEach.call(document.querySelectorAll('video[data-film]'), initFilm);
})();
