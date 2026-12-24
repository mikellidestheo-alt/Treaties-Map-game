import './style.css';
import { MapScene } from './engine/MapScene.js';
import { Game } from './game/Game.js';

const canvas = document.getElementById('map');
const stage = document.getElementById('stage');

/** Without WebGL there is no map to play on: replace the empty game with a clear message. */
function showNo3D() {
  document.getElementById('app').innerHTML = `
    <div class="absolute inset-0 flex items-center justify-center p-4">
      <div role="alert" class="panel w-full max-w-lg p-6 text-center">
        <h1 class="text-xl font-bold mb-3">Peace Treaties 3D</h1>
        <p class="text-slate-200">This game needs 3D graphics (WebGL), which are switched off or not available in this browser.</p>
        <p class="text-slate-300 mt-3">Please open it in an up-to-date Chrome, Safari, Edge or Firefox, or on another device.</p>
      </div>
    </div>`;
}

let game;
let scene;
try {
  scene = new MapScene(canvas, stage, {
    onPick: (id, pos) => game.handlePick(id, pos),
    onHover: (id, pos) => game.handleHover(id, pos),
  });
} catch (err) {
  showNo3D();
  throw err;
}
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
  // buttons opt out via touch-action: manipulation; swallowing their second tap would drop fast presses
  if (e.target.closest?.('button, input, label')) return;
  const now = Date.now();
  if (now - lastTouchEnd < 300) e.preventDefault();
  lastTouchEnd = now;
}, { passive: false });

// handy for debugging / automated tests
window.__game = game;
window.__scene = scene;
