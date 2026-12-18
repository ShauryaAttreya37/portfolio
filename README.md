# Shaurya Attreya — portfolio

A framework-free personal website in semantic HTML, CSS and vanilla JavaScript, styled as a dark,
Apple Pro-style product page. Every figure is a live physics simulation that glows on a black stage,
with pinned scroll scenes, word reveals and pointer-lit tiles driven by a small scroll engine.

## Preview locally

From this directory, run:

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000>.

## Files

- `index.html`: content and page structure
- `styles.css`: the dark and light fields, type, layout, figures and print
- `assets/fonts/`: self-hosted Mona Sans variable font, with its OFL licence
- `js/palette.js`: the Michel-Lévy colour sequence, computed from CIE colour-matching functions; the only source of fringe colour
- `js/motion.js`: navigation, and the pause control that stops every simulation and animation
- `js/cinema.js`: scroll and pointer effects (pinned scenes, word reveals, scroll-lit words, spotlight, tilt, magnetic buttons) exposed to CSS as custom properties
- `js/fluid.js`: live D2Q9 lattice Boltzmann flow, drawn as isochromatic vorticity bands: around the hero name and past a cylinder
- `js/fringes.js`: CrackTwin scroll story with analytic photoelastic crack-tip fringes
- `js/chaos.js`: Physiverse chaos fan: 400 double pendulums a billionth of a radian apart, RK4, time scrubbed by scroll
- `js/orbits.js`: one Kepler orbit integrated with Euler, RK4 and Yoshida on one canvas, with energy error
- `js/varpro.js`: WilliamsVarPro illustration: profiled Williams-series residual map and damped Gauss–Newton refinement
- `js/film.js`: the looping films (Aether badge, LBM sphere wake), played only on screen with motion on
- `js/lbm.js`: the lattice Boltzmann chapter's tabbed results plots
- `assets/og-image.jpg`: 1200×630 social share preview, rendered from the crack-tip fringe field
- `robots.txt`, `sitemap.xml`: crawler rules and sitemap for www.shauryaattreya.com
- `assets/rsna_assets/`, `assets/physiverse_assets/`, `assets/aether_assets/`, `assets/lbm_assets/`: project images, plus the Aether and LBM films

The page has no build step, external dependencies, analytics, cookies, or external font requests. Every simulation pauses off screen and under reduced motion.
# portfolio
# portfolio
