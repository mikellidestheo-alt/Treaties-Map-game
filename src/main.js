import './style.css';
import { MapScene } from './engine/MapScene.js';
import { Game } from './game/Game.js';

const canvas = document.getElementById('map');
const stage = document.getElementById('stage');

let game;
const scene = new MapScene(canvas, stage, {
  onPick: (id, pos) => game.handlePick(id, pos),
  onHover: (id, pos) => game.handleHover(id, pos),
});
game = new Game(scene);
game.init();

// iPad/iOS Safari ignores user-scalable=no: a pinch that starts on the HUD would zoom the
// whole page, and it can then no longer be zoomed back out. Block page-level pinch and double-tap zoom.
for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
  document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
}
document.addEventListener('touchmove', (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
let lastTouchEnd = 0;
document.addEventListener('touchend', (e) => {
  const now = Date.now();
  if (now - lastTouchEnd < 300) e.preventDefault();
  lastTouchEnd = now;
}, { passive: false });

// handy for debugging / automated tests
window.__game = game;
window.__scene = scene;
