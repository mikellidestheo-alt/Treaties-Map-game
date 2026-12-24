import * as THREE from 'three';
import { REGIONS } from '../data/geo.js';
import {
  TREATIES, TREATY_BY_ID, MANDATE_CLASSES, COMPARISON, COMPARISON_REGION_STYLE, COMPARISON_LEGEND,
} from '../data/treaties.js';
import { sound } from '../audio.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const TURKEY_COLOR = '#38bdf8';
const ARAB_IDS = ['palestine', 'transjordan', 'iraq', 'hejaz', 'yemen', 'syria_lebanon'];
const RETURNED = ['smyrna', 'eastern_thrace', 'straits'];
const TURKEY_SUBREGIONS = ['smyrna', 'eastern_thrace', 'straits', 'dodecanese_adalia'];

const SAVE_KEY = 'peace-treaties-3d';
const MAX_POINTS = 100;
const MIN_POINTS = 10;
const RANKS = [
  [90, 'Plenipotentiary', 'You could have chaired the conference.'],
  [75, 'Ambassador', 'The great powers want you at the table.'],
  [55, 'Delegate', 'A solid grasp of the new borders.'],
  [30, 'Attaché', 'You know the headlines; now learn the maps.'],
  [0, 'Observer', 'Every diplomat starts in the public gallery.'],
];
const starsFor = (pct) => (pct >= 85 ? 3 : pct >= 60 ? 2 : pct >= 30 ? 1 : 0);
const starsHtml = (n) => `<span aria-label="${n} of 3 stars">${'★'.repeat(n)}<span class="text-white/20">${'★'.repeat(3 - n)}</span></span>`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const shuffle = (a) => {
  const r = [...a];
  for (let i = r.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
};

export class Game {
  constructor(scene) {
    this.scene = scene;
    this.treaty = TREATIES[0];
    this.theatre = 'all';
    this.phase = 'welcome'; // asking | answered | browse | summary | welcome
    this.queue = [];
    this.q = null;
    // treatyId -> regionId -> points earned
    this.found = Object.fromEntries(TREATIES.map((t) => [t.id, {}]));
    // treatyId -> regionId -> { wrong, hint, tried }: survives skipping, so penalties cannot be dodged
    this.attempts = Object.fromEntries(TREATIES.map((t) => [t.id, {}]));
    this.roundSet = []; // questions the current round covers (the chosen theatre)
    this.streak = 0;
    this.bestStreak = 0;
    this.compare = false;
    this.compareT = 0;
    this.drawerOpen = false;
    this.toastTimer = null;
  }

  // ------------------------------------------------------------------ setup
  init() {
    this.load();
    this.bindUI();
    this.updateHeader();
    this.refreshStyles();
    this.setTheatreButtons();
    this.renderCompare();
    this.scene.setPickEnabled(true);
    this.watchLayout();
    this.showWelcome();
  }

  // ------------------------------------------------------------------ saved progress
  load() {
    try {
      const d = JSON.parse(localStorage.getItem(SAVE_KEY));
      if (!d) return;
      for (const t of TREATIES) {
        for (const { region } of t.questions) {
          const pts = d.found?.[t.id]?.[region];
          if (Number.isFinite(pts)) this.found[t.id][region] = Math.min(MAX_POINTS, Math.max(MIN_POINTS, pts));
          const a = d.attempts?.[t.id]?.[region];
          if (a) {
            this.attempts[t.id][region] = {
              wrong: Math.max(0, Number(a.wrong) || 0),
              hint: !!a.hint,
              tried: Array.isArray(a.tried) ? a.tried.filter((id) => Object.hasOwn(REGIONS, id)) : [],
            };
          }
        }
      }
      if (Object.hasOwn(TREATY_BY_ID, d.treaty)) this.treaty = TREATY_BY_ID[d.treaty];
      this.streak = Number(d.streak) || 0;
      this.bestStreak = Number(d.bestStreak) || 0;
      sound.enabled = d.sound !== false;
      $('guideToggle').checked = d.guide !== false;
    } catch {
      /* no storage, or an unreadable save: start fresh */
    }
  }

  save() {
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({
        treaty: this.treaty.id, found: this.found, attempts: this.attempts,
        streak: this.streak, bestStreak: this.bestStreak, sound: sound.enabled, guide: $('guideToggle').checked,
      }));
    } catch {
      /* storage unavailable: the game still works, it just will not be remembered */
    }
  }

  // ------------------------------------------------------------------ derived progress
  doneCount(t) { return Object.keys(this.found[t.id]).length; }
  treatyScore(t) { return Object.values(this.found[t.id]).reduce((a, b) => a + b, 0); }
  treatyPct(t) { return Math.round((this.treatyScore(t) / (t.questions.length * MAX_POINTS)) * 100); }
  remaining(t) { return t.questions.filter((x) => !(x.region in this.found[t.id])); }

  /** What the current question has cost so far. */
  get attempt() {
    const all = this.attempts[this.treaty.id];
    return (all[this.q.region] ??= { wrong: 0, hint: false, tried: [] });
  }

  /**
   * The card a found territory shows, or null. A territory the current treaty still asks about stays
   * anonymous even if another treaty (Sèvres / Lausanne share some) already unlocked it.
   */
  solvedCard(id) {
    const own = this.treaty.questions.find((x) => x.region === id);
    if (own) return id in this.found[this.treaty.id] ? { treaty: this.treaty, q: own } : null;
    for (const t of TREATIES) {
      if (id in this.found[t.id]) return { treaty: t, q: t.questions.find((x) => x.region === id) };
    }
    return null;
  }

  // ------------------------------------------------------------------ layout
  watchLayout() {
    const ro = new ResizeObserver(() => this.layout());
    for (const id of ['hud', 'nav', 'prompt', 'idle', 'drawer', 'compare']) ro.observe($(id));
    window.addEventListener('resize', () => this.layout());
    this.layout();
  }

  /** Measure the HUD so panels sit clear of it and the map is centred in the space left over. */
  layout() {
    const W = window.innerWidth;
    const H = window.innerHeight;
    const hud = $('hud').offsetHeight;
    const nav = $('nav').offsetHeight;
    document.documentElement.style.setProperty('--hud-h', `${hud}px`);
    document.documentElement.style.setProperty('--nav-h', `${nav}px`);
    const inset = { top: hud, bottom: nav, left: 0, right: 0 };
    const wide = W >= 768 || H <= 500;
    const prompt = $('prompt').offsetHeight || $('idle').offsetHeight;
    if (!wide) inset.top += prompt;
    if (this.drawerOpen) {
      if (wide) inset.right = $('drawer').offsetWidth;
      else inset.bottom += $('drawer').offsetHeight;
    }
    if (this.compare) {
      if (wide) inset.left = $('compare').offsetWidth;
      else if (!this.drawerOpen) inset.bottom += $('compare').offsetHeight;
    }
    this.scene.setInsets(inset);
  }

  bindUI() {
    $('treatyBtn').onclick = () => this.showTreatyMenu();
    $('briefBtn').onclick = () => this.showBriefing(false);
    $('helpBtn').onclick = () => this.showHelp();
    $('soundBtn').onclick = () => {
      sound.enabled = !sound.enabled;
      this.updateSoundButton();
      this.save();
      sound.click();
    };
    this.updateSoundButton();
    $('guideToggle').onchange = () => {
      this.save();
      if ($('guideToggle').checked && this.phase === 'asking' && !this.compare) this.goToView(this.q.view);
    };
    $('zoomIn').onclick = () => this.scene.zoomBy(0.7);
    $('zoomOut').onclick = () => this.scene.zoomBy(1 / 0.7);
    $('recentre').onclick = () => this.recentre();
    $('idleContinue').onclick = () => this.continueGame();
    $('idleMenu').onclick = () => this.showTreatyMenu();
    $('hintBtn').onclick = () => this.useHint();
    $('skipBtn').onclick = () => this.skip();
    $('dClose').onclick = () => this.closeDrawer();
    $('dNext').onclick = () => this.onNext();
    $('compareBtn').onclick = () => this.toggleCompare();
    $('cClose').onclick = () => this.toggleCompare(false);
    $('cSlider').oninput = (e) => {
      this.stopPlay();
      this.applyComparison(e.target.value / 100);
    };
    $('cPlay').onclick = () => this.playCompare();
    document.querySelectorAll('[data-theatre]').forEach((b) => {
      b.onclick = () => this.setTheatre(b.dataset.theatre);
    });
    document.querySelectorAll('[data-view]').forEach((b) => {
      b.onclick = () => {
        sound.click();
        this.goToView(b.dataset.view);
      };
    });
    $('modal').addEventListener('pointerdown', (e) => {
      if (e.target === $('modal') && this.modalDismissable) this.closeModal();
    });
    window.addEventListener('keydown', (e) => this.onKey(e));
  }

  onKey(e) {
    const modalOpen = !$('modal').classList.contains('hidden');
    if (e.key === 'Escape') {
      if (modalOpen) {
        if (this.modalDismissable) this.closeModal();
      } else this.closeDrawer();
      return;
    }
    if (modalOpen || e.ctrlKey || e.metaKey || e.altKey || e.target.matches?.('input[type=range]')) return;
    const views = ['europe', 'africa', 'middle_east', 'asia_pacific', 'world'];
    const key = e.key.toLowerCase();
    if (views[key - 1]) this.goToView(views[key - 1]);
    else if (key === '0') this.recentre();
    else if (key === '+' || key === '=') this.scene.zoomBy(0.7);
    else if (key === '-') this.scene.zoomBy(1 / 0.7);
    else if (key === 'h' && !this.compare) this.useHint();
    else if (key === 's' && !this.compare) this.skip();
    else if ((key === 'enter' || key === 'n') && this.drawerOpen && !e.repeat && !e.target.closest?.('button')) this.onNext();
  }

  updateSoundButton() {
    $('soundBtn').textContent = sound.enabled ? '🔊' : '🔇';
    $('soundBtn').setAttribute('aria-pressed', String(sound.enabled));
  }

  goToView(name) {
    this.scene.setView(name);
    this.markView(name);
  }

  recentre() {
    this.goToView(this.compare ? 'middle_east' : this.phase === 'asking' ? this.q.view : this.scene.currentView ?? 'world');
  }

  markView(name) {
    document.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-current', String(b.dataset.view === name)));
  }

  // ------------------------------------------------------------------ modal helpers
  openModal(html, { dismissable = true, onDismiss = null } = {}) {
    this.modalDismissable = dismissable;
    $('modalCard').innerHTML = html;
    $('modal').classList.remove('hidden');
    $('modal').classList.add('flex');
    this.onDismiss = onDismiss;
    this.clearToast();
    $('modalCard').scrollTop = 0;
    $('modalCard').focus({ preventScroll: true });
    return $('modalCard');
  }

  closeModal() {
    $('modal').classList.add('hidden');
    $('modal').classList.remove('flex');
    const after = this.onDismiss;
    this.onDismiss = null;
    after?.();
  }

  showWelcome() {
    this.phase = 'welcome';
    const found = TREATIES.reduce((n, t) => n + this.doneCount(t), 0);
    const total = TREATIES.reduce((n, t) => n + t.questions.length, 0);
    const touch = window.matchMedia?.('(pointer: coarse)').matches;
    const resume = found > 0;
    const card = this.openModal(
      `<div class="text-center">
        <div class="text-4xl mb-1">🌍</div>
        <h1 class="text-2xl font-bold">Peace Treaties 3D</h1>
        <p class="text-amber-300 text-sm mb-3">Paris, 1919 – Lausanne, 1923</p>
      </div>
      <p class="text-sm text-slate-200 mb-3">After the First World War the victors redrew the maps of Europe, Africa, the Middle East and the Pacific. Find each lost territory, colony or mandate on the 3D map to unlock its textbook card.</p>
      <ul class="text-sm text-slate-300 space-y-1.5 mb-4">
        ${touch
    ? `<li>👆 <b>Tap</b> the territory you think is correct</li>
        <li>✋ <b>Drag</b> to move the map &middot; <b>pinch</b> to zoom &middot; <b>twist</b> to tilt</li>`
    : `<li>👆 <b>Click</b> the territory you think is correct</li>
        <li>✋ <b>Drag</b> to move the map &middot; <b>scroll</b> to zoom &middot; <b>right-drag</b> to tilt</li>`}
        <li>🎯 Each find is worth <b>100 points</b>; wrong guesses and hints cost you</li>
      </ul>
      ${resume ? `<div class="rounded-xl bg-white/5 p-3 mb-3 text-sm flex items-center"><span>Your progress: <b>${found} of ${total}</b> found</span><span class="ml-auto text-amber-300 font-semibold">${this.totalScore()} pts</span></div>` : ''}
      <div class="modal-foot">
        <button id="mStart" class="btn-primary w-full">${resume ? 'Continue' : 'Start with the Treaty of Versailles'}</button>
        <button id="mMenu" class="w-full mt-2 text-sm text-slate-300 hover:text-white py-2">Choose a different treaty</button>
      </div>`,
      { dismissable: false },
    );
    card.querySelector('#mStart').onclick = () => { if (resume) this.continueGame(); else this.startTreaty('versailles'); };
    card.querySelector('#mMenu').onclick = () => this.showTreatyMenu();
  }

  /** Pick up at the current treaty, or the first unfinished one after it. */
  continueGame() {
    const i = TREATIES.indexOf(this.treaty);
    const t = [...TREATIES.slice(i), ...TREATIES.slice(0, i)].find((x) => this.remaining(x).length);
    if (t) this.startTreaty(t.id);
    else this.showFinal();
  }

  showHelp() {
    const card = this.openModal(
      `<h2 class="text-xl font-bold mb-2">How to play</h2>
      <ul class="text-sm text-slate-200 space-y-2 mb-3">
        <li><b>Goal:</b> locate the territory named in the prompt. A correct answer scores up to 100 points.</li>
        <li><b>Wrong answer:</b> −30 points each (minimum 10). The answer is never revealed. Territories you have ruled out turn dull red, and tapping one again costs nothing.</li>
        <li><b>Hint:</b> a geographic clue for −20 points.</li>
        <li><b>Skip:</b> the question comes back later in the round, with its hint and penalties intact.</li>
        <li><b>Streak 🔥:</b> consecutive finds with no mistakes and no hint.</li>
        <li><b>All / Europe / Colonies:</b> practise only European losses or only overseas colonies and mandates.</li>
        <li><b>Guide camera:</b> flies to the right part of the world for each question. Switch it off for a tougher game.</li>
        <li><b>Mandates:</b> Class A (Arab lands, nearly ready for independence), Class B (central Africa) and Class C (South West Africa and the Pacific, governed as part of the mandatory power).</li>
        <li><b>Touch:</b> drag to pan, pinch to zoom, two-finger twist to tilt.</li>
        <li><b>Mouse:</b> left-drag pans, right-drag tilts, scroll zooms.</li>
        <li><b>Keyboard:</b> H hint · S skip · Enter next · 1–5 regions · + − zoom · 0 re-centre.</li>
      </ul>
      <div class="modal-foot"><button id="mOk" class="btn-primary w-full">Back to the map</button></div>`,
    );
    card.querySelector('#mOk').onclick = () => this.closeModal();
  }

  showTreatyMenu() {
    sound.click();
    const rows = TREATIES.map((t) => {
      const done = this.doneCount(t);
      const total = t.questions.length;
      return `<button data-t="${t.id}" class="w-full text-left rounded-xl bg-white/5 hover:bg-white/10 p-3 flex items-center gap-3 border ${
        t.id === this.treaty.id ? 'border-white/40' : 'border-transparent'
      }">
        <span class="w-3 h-3 rounded-full shrink-0" style="background:${t.accent}"></span>
        <span class="flex-1 min-w-0">
          <span class="block font-semibold text-sm">${esc(t.name)}</span>
          <span class="block text-xs text-slate-400">${esc(t.defeated)} · ${esc(t.date)}</span>
          <span class="block mt-1.5 h-1 rounded-full bg-white/10 overflow-hidden"><span class="block h-full rounded-full" style="width:${(done / total) * 100}%;background:${t.accent}"></span></span>
        </span>
        <span class="text-xs text-slate-300 tabular-nums text-right">${done === total ? `<span class="text-amber-300 text-sm">${starsHtml(starsFor(this.treatyPct(t)))}</span>` : `${done}/${total}`}<br><span class="text-amber-300">${this.treatyScore(t)} pts</span></span>
      </button>`;
    }).join('');
    const any = TREATIES.some((t) => this.doneCount(t) || Object.keys(this.attempts[t.id]).length);
    // the menu can be opened from a screen with nothing behind it: closing returns there
    const back = { welcome: () => this.showWelcome(), summary: () => this.enterBrowse() }[this.phase] ?? null;
    const card = this.openModal(
      `<h2 class="text-xl font-bold mb-3">Choose a treaty</h2><div class="space-y-2 mb-3">${rows}</div>
      <div class="flex gap-2">
        <button id="mClose" class="flex-1 text-sm text-slate-300 hover:text-white py-2">Close</button>
        ${any ? '<button id="mReset" class="flex-1 text-sm text-slate-400 hover:text-white py-2">Reset all progress</button>' : ''}
      </div>`,
      { onDismiss: back },
    );
    card.querySelectorAll('[data-t]').forEach((b) => {
      b.onclick = () => this.startTreaty(b.dataset.t);
    });
    card.querySelector('#mClose').onclick = () => this.closeModal();
    const reset = card.querySelector('#mReset');
    if (reset) {
      reset.onclick = () => {
        if (!reset.dataset.armed) {
          reset.dataset.armed = '1';
          reset.textContent = 'Tap again to erase everything';
          reset.classList.add('text-red-300');
          return;
        }
        this.phase = 'welcome'; // before the question is dropped: styling reads it while asking
        this.streak = 0;
        this.bestStreak = 0;
        this.q = null;
        this.toggleCompare(false);
        this.setDrawer(false);
        this.treaty = TREATIES[0];
        for (const t of TREATIES) this.resetTreaty(t.id);
        this.showWelcome();
        this.updatePrompt();
      };
    }
  }

  showBriefing(startAfter = false) {
    const t = this.treaty;
    const terms = t.terms
      .map(([k, v]) => `<li class="flex gap-2"><span class="font-semibold w-24 shrink-0" style="color:${t.accent}">${esc(k)}</span><span>${esc(v)}</span></li>`)
      .join('');
    const card = this.openModal(
      `<div class="text-[11px] uppercase tracking-wider font-semibold" style="color:${t.accent}">${esc(t.date)} · ${esc(t.defeated)}</div>
      <h2 class="text-2xl font-bold mb-2">${esc(t.name)}</h2>
      <p class="text-sm text-slate-200 mb-3">${esc(t.blurb)}</p>
      <h3 class="text-xs uppercase tracking-wider text-slate-400 mb-1">Key terms</h3>
      <ul class="text-sm text-slate-200 space-y-1.5 mb-4">${terms}</ul>
      <div class="modal-foot"><button id="mGo" class="btn-primary w-full">${!startAfter ? 'Back to the map' : this.doneCount(t) ? `Continue · ${this.remaining(t).length} left →` : 'Start round →'}</button></div>`,
      { dismissable: !startAfter },
    );
    card.querySelector('#mGo').onclick = () => {
      sound.click();
      this.closeModal();
      if (startAfter) this.beginRound();
    };
  }

  // ------------------------------------------------------------------ treaties & rounds
  startTreaty(id) {
    sound.click();
    this.toggleCompare(false);
    this.treaty = TREATY_BY_ID[id];
    this.phase = 'briefing';
    this.q = null;
    this.queue = [];
    if (!this.hasTheatre(this.theatre)) this.theatre = 'all';
    this.setTheatreButtons();
    this.setDrawer(false);
    this.updateHeader();
    this.updatePrompt();
    this.refreshStyles();
    this.save();
    this.goToView(this.treaty.questions[0].view);
    if (this.remaining(this.treaty).length) this.showBriefing(true);
    else {
      this.theatre = 'all';
      this.setTheatreButtons();
      this.roundSet = this.treaty.questions;
      this.finishRound({ quiet: true }); // already complete: show its results and the replay options
    }
  }

  hasTheatre(th) { return th === 'all' || this.treaty.questions.some((x) => x.theatre === th); }

  inTheatre(list) { return this.theatre === 'all' ? list : list.filter((x) => x.theatre === this.theatre); }

  beginRound() {
    const left = this.remaining(this.treaty);
    let pool = this.inTheatre(left);
    if (!pool.length && left.length) {
      this.toast(`You have found every ${this.theatre === 'europe' ? 'European territory' : 'colony'} in this treaty. Here are the rest.`);
      this.theatre = 'all';
      this.setTheatreButtons();
      pool = left;
    }
    this.roundSet = this.inTheatre(this.treaty.questions);
    this.queue = shuffle(pool);
    // Lausanne: ask about the whole of Anatolia first, before its sub-regions are shown
    if (this.treaty.isLausanne) {
      this.queue.sort((a, b) => (b.region === 'turkey_1923') - (a.region === 'turkey_1923'));
    }
    this.nextQuestion();
  }

  nextQuestion() {
    this.setDrawer(false);
    this.clearToast();
    if (!this.queue.length) {
      this.finishRound();
      return;
    }
    this.q = this.queue.shift();
    this.phase = 'asking';
    this.refreshStyles();
    $('qText').textContent = `Find: ${REGIONS[this.q.region].name}`;
    this.setFeedback('');
    this.updatePrompt();
    this.updateHeader();
    if ($('guideToggle').checked) this.goToView(this.q.view);
  }

  pointsFor({ wrong, hint }) {
    return Math.max(MAX_POINTS - 30 * wrong - (hint ? 20 : 0), MIN_POINTS);
  }

  currentPoints() { return this.pointsFor(this.attempt); }

  setFeedback(msg) {
    $('qFeedback').textContent = msg;
    $('qFeedback').classList.toggle('hidden', !msg);
  }

  updatePrompt() {
    const show = this.phase === 'asking' && !this.compare;
    $('prompt').classList.toggle('hidden', !show);
    $('idle').classList.toggle('hidden', !(this.phase === 'browse' && !this.compare));
    this.updateCompareLock();
    this.layout();
    if (!show) return;
    const a = this.attempt;
    const total = this.roundSet.length;
    const n = this.roundSet.filter((x) => x.region in this.found[this.treaty.id]).length + 1;
    $('qCount').textContent = `${this.treaty.short} · ${n} of ${total}`;
    $('qPts').textContent = `Worth ${this.currentPoints()} pts`;
    $('qClue').textContent = a.hint ? `💡 ${this.q.clue}` : '';
    $('qClue').classList.toggle('hidden', !a.hint);
    const cost = this.currentPoints() - this.pointsFor({ ...a, hint: true });
    $('hintBtn').disabled = a.hint;
    $('hintBtn').textContent = a.hint ? '💡 Hint used' : cost ? `💡 Hint (−${cost})` : '💡 Hint (free)';
    $('skipBtn').textContent = this.queue.length ? 'Skip' : 'End round';
    $('qStreak').textContent = `🔥 ${this.streak}`;
    $('qStreak').title = `${this.streak} first-try finds in a row`;
    $('qStreak').classList.toggle('hidden', this.streak < 2);
    this.layout();
  }

  /** The comparison labels the map, so it stays shut while a question it would answer is open. */
  compareLocked() { return this.phase === 'asking' && ['sevres', 'lausanne'].includes(this.treaty.id); }

  updateCompareLock() {
    $('compareBtn').classList.toggle('opacity-40', this.compareLocked());
    $('compareBtn').setAttribute('aria-disabled', String(this.compareLocked()));
  }

  totalScore() { return TREATIES.reduce((n, t) => n + this.treatyScore(t), 0); }

  updateHeader() {
    const t = this.treaty;
    $('treatyTitle').textContent = t.name;
    $('treatyDate').textContent = `${t.date} · ${t.defeated}`;
    $('treatyDot').style.background = t.accent;
    $('score').textContent = this.totalScore();
    const done = this.doneCount(t);
    const all = t.questions.length;
    $('progress').style.width = `${(done / all) * 100}%`;
    $('progress').style.background = t.accent;
    $('progressBar').setAttribute('aria-valuemax', all);
    $('progressBar').setAttribute('aria-valuenow', done);
    $('progressText').textContent = `${done} / ${all}`;
  }

  setTheatre(th) {
    sound.click();
    if (th === this.theatre && this.phase === 'asking' && !this.compare) return;
    this.toggleCompare(false);
    this.theatre = th;
    this.setTheatreButtons();
    if (this.remaining(this.treaty).length) this.beginRound();
    else this.toast('This treaty is complete. Pick another, or replay it from the treaty menu.');
  }

  setTheatreButtons() {
    document.querySelectorAll('[data-theatre]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.theatre === this.theatre));
      b.disabled = !this.hasTheatre(b.dataset.theatre);
    });
  }

  // ------------------------------------------------------------------ interaction
  handleHover(id, pos) {
    const tip = $('tip');
    const reveal = id && (this.compare || this.solvedCard(id));
    if (!reveal || !pos) {
      tip.classList.add('hidden');
      return;
    }
    tip.textContent = REGIONS[id].name;
    tip.classList.remove('hidden');
    tip.style.left = `${Math.min(pos.x + 14, window.innerWidth - 180)}px`;
    tip.style.top = `${pos.y + 14}px`;
  }

  handlePick(id, pos) {
    $('tip').classList.add('hidden');
    if (this.compare) return this.pickCompare(id);
    if (this.phase === 'asking') return this.answer(id, pos);
    if (!id) return;
    const s = this.solvedCard(id);
    if (s) {
      sound.click();
      this.scene.bump(id);
      this.openCard(s.q, s.treaty);
    } else if (this.phase === 'answered') {
      this.toast('Press "Next question" to continue.');
    } else {
      this.toast('Not found yet. Locate it in a round to unlock its card.');
    }
  }

  answer(id, pos) {
    const q = this.q;
    if (!id) {
      this.toast('Tap one of the lighter, outlined territories.');
      return;
    }
    const a = this.attempt;
    if (id === q.region) {
      const pts = this.currentPoints();
      this.streak = pts === MAX_POINTS ? this.streak + 1 : 0;
      this.bestStreak = Math.max(this.bestStreak, this.streak);
      this.completeQuestion(pts, pos);
      return;
    }
    // slips that teach nothing new are free: territories already labelled, or already ruled out
    if (this.solvedCard(id)) {
      this.setFeedback('You have already found that one. No points lost.');
      this.updatePrompt();
      return;
    }
    if (a.tried.includes(id)) {
      this.setFeedback('You have already ruled that one out. No points lost.');
      this.updatePrompt();
      return;
    }
    const before = this.currentPoints();
    a.wrong++;
    a.tried.push(id);
    this.streak = 0;
    const loss = before - this.currentPoints();
    sound.wrong();
    this.scene.setTried(id, true);
    this.scene.flashWrong(id);
    this.floater(pos, loss ? `−${loss}` : '✗', true);
    $('promptCard').classList.remove('shake');
    void $('promptCard').offsetWidth;
    $('promptCard').classList.add('shake');
    this.setFeedback(`Not quite. ${loss ? `−${loss} points, keep looking.` : 'Keep looking.'}`);
    this.updatePrompt();
    this.save();
  }

  useHint() {
    if (this.phase !== 'asking' || this.attempt.hint) return;
    this.attempt.hint = true;
    this.streak = 0;
    sound.click();
    this.updatePrompt();
    this.save();
  }

  skip() {
    if (this.phase !== 'asking') return;
    sound.click();
    if (this.queue.length) this.queue.push(this.q);
    this.nextQuestion(); // with nothing queued this ends the round, without revealing the answer
  }

  completeQuestion(points, pos) {
    const q = this.q;
    const t = this.treaty;
    this.phase = 'answered';
    this.found[t.id][q.region] = points;
    delete this.attempts[t.id][q.region];
    this.save();
    this.refreshStyles();
    this.scene.celebrate(q.region, t.accent);
    this.updateHeader();
    this.updatePrompt();
    sound.correct();
    this.floater(pos ?? this.scene.regionScreenPos(q.region), `+${points}`, false);
    $('score').classList.remove('flash-good');
    void $('score').offsetWidth;
    $('score').classList.add('flash-good');
    this.openCard(q, t, { points });
  }

  // ------------------------------------------------------------------ drawer
  openCard(q, treaty, { points = null } = {}) {
    const def = REGIONS[q.region];
    const c = q.card;
    $('dTreaty').textContent = `${treaty.short} · ${treaty.date}`;
    $('dTreaty').style.color = treaty.accent;
    $('dTitle').textContent = def.name;
    const mandate = c.mandate ? MANDATE_CLASSES[c.mandate] : null;
    const chipColors = { A: '#34d399', B: '#fbbf24', C: '#f472b6' };
    $('dBody').innerHTML = `
      <div class="flex flex-wrap gap-1.5">
        <span class="chip bg-white/10">${esc(c.lostBy)} → <b>${esc(c.gainer)}</b></span>
        ${mandate ? '' : `<span class="chip" style="background:${treaty.accent}33;color:${treaty.accent}">${esc(c.status)}</span>`}
        ${mandate ? `<span class="chip" style="background:${chipColors[c.mandate]}33;color:${chipColors[c.mandate]}">Class ${c.mandate} mandate</span>` : ''}
      </div>
      ${points !== null ? `<div class="text-amber-300 font-semibold">+${points} points${points === MAX_POINTS ? ` · first try${this.streak > 1 ? ` · 🔥 ${this.streak} in a row` : ''}` : ''}</div>` : ''}
      <p class="leading-relaxed text-slate-100">${esc(c.summary)}</p>
      <div>
        <h3 class="text-xs uppercase tracking-wider text-slate-400 mb-1">Key points</h3>
        <ul class="list-disc pl-5 space-y-0.5 text-slate-200">${c.points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
      </div>
      ${mandate ? `<div class="rounded-lg bg-white/5 p-2.5 text-xs text-slate-300"><b style="color:${chipColors[c.mandate]}">${mandate.label}.</b> ${esc(mandate.text)}</div>` : ''}
      `;
    $('dBody').scrollTop = 0;
    const last = !this.queue.length;
    const btn = $('dNext');
    // while an answer is pending, the card must always offer a way forward
    if (this.phase !== 'answered') {
      btn.textContent = 'Close';
      btn.dataset.mode = 'close';
    } else {
      btn.textContent = last ? 'Finish round ✓' : 'Next question →';
      btn.dataset.mode = 'next';
    }
    btn.style.display = '';
    this.setDrawer(true);
  }

  openCompareCard(row) {
    $('dTreaty').textContent = 'Sèvres → Lausanne';
    $('dTreaty').style.color = '#38bdf8';
    $('dTitle').textContent = row.topic;
    const tone = { gain: ['Regained at Lausanne', '#34d399'], mixed: ['Partly regained', '#fbbf24'], loss: ['Not overturned', '#f87171'] }[row.outcome];
    $('dBody').innerHTML = `
      <span class="chip" style="background:${tone[1]}33;color:${tone[1]}">${tone[0]}</span>
      <div class="rounded-lg bg-cyan-500/10 border border-cyan-400/30 p-3"><div class="text-xs uppercase text-cyan-300 mb-1">Sèvres, Aug 1920</div>${esc(row.sevres)}</div>
      <div class="rounded-lg bg-blue-500/10 border border-blue-400/30 p-3"><div class="text-xs uppercase text-blue-300 mb-1">Lausanne, Jul 1923</div>${esc(row.lausanne)}</div>`;
    $('dNext').textContent = 'Close';
    $('dNext').dataset.mode = 'close';
    this.setDrawer(true);
  }

  setDrawer(open) {
    this.drawerOpen = open;
    $('drawer').classList.toggle('open', open);
    $('drawer').setAttribute('aria-hidden', String(!open));
    if (open) this.clearToast();
    this.layout();
  }

  /** Dismissing the card right after an answer moves on, as if "Next" had been pressed. */
  closeDrawer() {
    if (this.drawerOpen && this.phase === 'answered' && !this.compare && $('dNext').dataset.mode === 'next') {
      this.nextQuestion();
      return;
    }
    this.setDrawer(false);
  }

  onNext() {
    sound.click();
    if ($('dNext').dataset.mode === 'next') this.nextQuestion();
    else this.setDrawer(false);
  }

  // ------------------------------------------------------------------ round end
  finishRound({ quiet = false } = {}) {
    const t = this.treaty;
    this.phase = 'summary';
    this.q = null;
    this.refreshStyles();
    this.updatePrompt();
    this.updateHeader();
    this.save();
    if (!quiet) sound.fanfare();
    const mine = this.found[t.id];
    const set = this.roundSet;
    const got = set.filter((x) => x.region in mine);
    const missed = set.filter((x) => !(x.region in mine));
    const weak = got.filter((x) => mine[x.region] < MAX_POINTS);
    const score = got.reduce((n, x) => n + mine[x.region], 0);
    const pct = Math.round((score / (set.length * MAX_POINTS)) * 100);
    const partial = set.length < t.questions.length;
    const elsewhere = this.remaining(t).length - missed.length;
    const allDone = TREATIES.every((x) => !this.remaining(x).length);
    const idx = TREATIES.indexOf(t);
    const next = [...TREATIES.slice(idx + 1), ...TREATIES.slice(0, idx)].find((x) => this.remaining(x).length);
    const part = partial ? (this.theatre === 'europe' ? 'Europe' : 'Colonies') : '';
    const title = missed.length ? 'Round over' : `${esc(t.short)}${part ? `: ${part}` : ''} complete`;

    // the most useful next step comes first and is the only amber button
    const actions = [];
    if (missed.length) actions.push(['mMissed', `Find the ${missed.length} you missed`]);
    else if (elsewhere) actions.push(['mRest', `Continue this treaty · ${elsewhere} left →`]);
    if (t.isLausanne && !missed.length) actions.push(['mCompare', '⚖️ Compare with Sèvres']);
    if (allDone) actions.push(['mFinal', '🏛️ See your final verdict']);
    if (next) actions.push(['mNext', `Next: ${esc(next.name)} →`]);
    if (weak.length) actions.push(['mWeak', `↻ Retry ${plural(weak.length, 'imperfect answer')}`]);
    actions.push(['mExplore', 'Explore the map']);

    const rows = set.map((x) => {
      const pts = mine[x.region];
      const tone = pts === undefined ? 'text-slate-400' : pts === MAX_POINTS ? 'text-emerald-300' : 'text-amber-300';
      return `<li class="flex gap-2 py-1 border-b border-white/5 last:border-0"><span class="flex-1 min-w-0">${esc(REGIONS[x.region].name)}</span><span class="shrink-0 tabular-nums ${tone}">${pts === undefined ? 'not found' : pts === MAX_POINTS ? '✓ 100' : pts}</span></li>`;
    }).join('');
    const card = this.openModal(
      `<div class="text-center">
        <div class="text-3xl tracking-widest mb-1 text-amber-300">${starsHtml(starsFor(pct))}</div>
        <h2 class="text-2xl font-bold">${title}</h2>
        <p class="text-slate-300 text-sm mb-3">${got.length} of ${set.length} territories located</p>
      </div>
      <div class="grid grid-cols-3 gap-2 text-center mb-3">
        <div class="rounded-xl bg-white/5 p-2"><div class="text-xl font-bold text-amber-300">${score}</div><div class="text-[11px] text-slate-400">of ${set.length * MAX_POINTS} points</div></div>
        <div class="rounded-xl bg-white/5 p-2"><div class="text-xl font-bold">${got.length - weak.length}</div><div class="text-[11px] text-slate-400">first try</div></div>
        <div class="rounded-xl bg-white/5 p-2"><div class="text-xl font-bold">🔥 ${this.bestStreak}</div><div class="text-[11px] text-slate-400">best streak</div></div>
      </div>
      <details class="rounded-xl bg-white/5 px-3 py-2 mb-3 text-sm"><summary class="cursor-pointer text-slate-300">Territory by territory</summary><ul class="mt-1">${rows}</ul></details>
      <div class="space-y-2">
        ${actions.map(([id, label], i) => `<button id="${id}" class="${i ? 'btn-secondary' : 'btn-primary w-full'}">${label}</button>`).join('')}
        <div class="flex gap-2">
          <button id="mReplay" class="flex-1 text-sm text-slate-300 hover:text-white py-2">Replay from zero</button>
          <button id="mMenu" class="flex-1 text-sm text-slate-300 hover:text-white py-2">All treaties</button>
        </div>
      </div>`,
      { dismissable: false },
    );
    const on = (id, fn) => card.querySelector(`#${id}`)?.addEventListener('click', () => { sound.click(); fn(); });
    on('mMissed', () => { this.closeModal(); this.beginRound(); });
    on('mRest', () => { this.closeModal(); this.theatre = 'all'; this.setTheatreButtons(); this.beginRound(); });
    on('mWeak', () => {
      for (const x of weak) delete mine[x.region];
      this.updateHeader();
      this.save();
      this.closeModal();
      this.beginRound();
    });
    on('mCompare', () => { this.enterBrowse(); this.toggleCompare(true); });
    on('mFinal', () => this.showFinal());
    on('mNext', () => this.startTreaty(next.id));
    on('mExplore', () => { this.enterBrowse(); this.goToView('world'); });
    on('mReplay', () => { this.resetTreaty(t.id); this.startTreaty(t.id); });
    on('mMenu', () => this.showTreatyMenu());
  }

  /** Free look at the map between rounds. */
  enterBrowse() {
    this.closeModal();
    this.phase = 'browse';
    this.q = null;
    $('idleContinue').textContent = TREATIES.some((t) => this.remaining(t).length) ? 'Continue' : 'Final verdict';
    this.updatePrompt();
  }

  /** Every treaty finished: one overall grade. */
  showFinal() {
    this.phase = 'summary';
    this.updatePrompt();
    const max = TREATIES.reduce((n, t) => n + t.questions.length, 0) * MAX_POINTS;
    const pct = Math.round((this.totalScore() / max) * 100);
    const [, rank, line] = RANKS.find(([min]) => pct >= min);
    const rows = TREATIES.map((t) => `<li class="flex items-center gap-2 py-1"><span class="w-2.5 h-2.5 rounded-full" style="background:${t.accent}"></span><span class="flex-1">${esc(t.short)}</span><span class="text-amber-300">${starsHtml(starsFor(this.treatyPct(t)))}</span><span class="w-12 text-right tabular-nums text-slate-300">${this.treatyPct(t)}%</span></li>`).join('');
    const card = this.openModal(
      `<div class="text-center">
        <div class="text-4xl mb-1">🏛️</div>
        <div class="text-[11px] uppercase tracking-wider text-slate-400">All six treaties signed</div>
        <h2 class="text-2xl font-bold text-amber-300">${rank}</h2>
        <p class="text-sm text-slate-200 mb-3">${line}</p>
      </div>
      <div class="rounded-xl bg-white/5 p-3 mb-3 text-center"><span class="text-xl font-bold text-amber-300">${this.totalScore()}</span> <span class="text-sm text-slate-300">of ${max} points · best streak 🔥 ${this.bestStreak}</span></div>
      <ul class="text-sm mb-4">${rows}</ul>
      <button id="mExplore" class="btn-primary w-full">Explore the finished map</button>
      <button id="mMenu" class="w-full mt-2 text-sm text-slate-300 hover:text-white py-2">Improve a treaty</button>`,
      { dismissable: false },
    );
    card.querySelector('#mExplore').onclick = () => { sound.click(); this.enterBrowse(); this.goToView('world'); };
    card.querySelector('#mMenu').onclick = () => this.showTreatyMenu();
  }

  resetTreaty(id) {
    this.found[id] = {};
    this.attempts[id] = {};
    this.updateHeader();
    this.refreshStyles();
    this.save();
  }

  // ------------------------------------------------------------------ map styling
  /** Single source of truth for how every region looks. */
  refreshStyles() {
    const sc = this.scene;
    const lausanneRound = this.treaty.isLausanne;
    for (const id of Object.keys(REGIONS)) {
      sc.resetStyle(id);
      sc.setHint(id, false);
      sc.setVisible(id, id !== 'turkey_1923');
    }
    if (lausanneRound || this.compare) sc.setVisible('turkey_1923', true);
    if (this.compare) {
      this.applyComparison(this.compareT);
    } else {
      // Anatolia question: hide its sub-regions so the whole shape can be picked
      if (this.phase === 'asking' && this.q?.region === 'turkey_1923') {
        for (const id of TURKEY_SUBREGIONS) sc.setVisible(id, false);
      }
      for (const id of Object.keys(REGIONS)) {
        const s = this.solvedCard(id);
        if (s) sc.markSolved(id, s.treaty.accent);
      }
      // Anatolia is the base layer: keep it below Smyrna, Thrace and the Straits so they can be seen and picked
      sc.setStyle('turkey_1923', { depth: 0.045 });
      if (this.phase === 'asking') for (const id of this.attempt.tried) if (!this.solvedCard(id)) sc.setTried(id, true);
    }
    this.refreshLabels();
  }

  refreshLabels() {
    const sc = this.scene;
    sc.clearLabels();
    if (this.compare) {
      for (const id of ['turkey_1923', 'syria_lebanon', 'iraq', 'hejaz', 'yemen']) {
        sc.showLabel(id, REGIONS[id].name.replace(/ \(.*\)/, ''), null);
      }
      return;
    }
    // the current territory goes last, which gives its label priority when names collide
    const ids = Object.keys(REGIONS).sort((a, b) => (a === this.q?.region) - (b === this.q?.region));
    for (const id of ids) {
      const s = this.solvedCard(id);
      if (!s || !sc.regions[id].visible) continue;
      sc.showLabel(id, REGIONS[id].name.replace(/ \(.*\)/, ''), s.treaty.accent);
    }
  }

  // ------------------------------------------------------------------ Lausanne comparison
  toggleCompare(force) {
    const on = force ?? !this.compare;
    if (on === this.compare) return;
    if (on && this.compareLocked()) {
      this.toast('The comparison would give this answer away. Finish or skip out of the round first.');
      return;
    }
    sound.click();
    this.compare = on;
    $('compareBtn').setAttribute('aria-pressed', String(on));
    $('compare').classList.toggle('hidden', !on);
    this.setDrawer(false);
    if (on) {
      this.compareT = 0;
      $('cSlider').value = 0;
      this.goToView('middle_east');
    } else this.stopPlay();
    this.updatePrompt();
    this.refreshStyles();
    this.layout();
    // leaving comparison mid-answer: bring back the card that holds "Next question"
    if (!on && this.phase === 'answered' && this.q) this.openCard(this.q, this.treaty);
    if (!on && this.phase === 'asking' && $('guideToggle').checked) this.goToView(this.q.view);
  }

  applyComparison(t) {
    this.compareT = t;
    const sc = this.scene;
    const base = new THREE.Color('#5d7894');
    const turkey = new THREE.Color(TURKEY_COLOR);
    sc.setVisible('turkey_1923', true);
    sc.setStyle('turkey_1923', { color: base.clone().lerp(turkey, t), depth: 0.03 + 0.15 * t });
    for (const [id, col] of Object.entries(COMPARISON_REGION_STYLE)) {
      const c = new THREE.Color(col);
      if (RETURNED.includes(id)) {
        sc.setStyle(id, { color: c.clone().lerp(turkey, t), depth: 0.17 + 0.03 * t, solved: true });
      } else {
        sc.setStyle(id, { color: c, depth: 0.13, solved: true });
      }
    }
    $('cSlider').value = Math.round(t * 100);
    this.highlightRows(t);
  }

  highlightRows(t) {
    document.querySelectorAll('#cRows [data-row]').forEach((el) => {
      el.querySelector('.c-sevres').style.opacity = t < 0.5 ? '1' : '0.45';
      el.querySelector('.c-lausanne').style.opacity = t >= 0.5 ? '1' : '0.45';
    });
  }

  renderCompare() {
    $('cLegend').innerHTML = COMPARISON_LEGEND.map(([c, l]) => `<span class="inline-flex items-center gap-1"><i class="w-2.5 h-2.5 rounded-sm inline-block" style="background:${c}"></i>${esc(l)}</span>`).join('')
      + `<span class="inline-flex items-center gap-1"><i class="w-2.5 h-2.5 rounded-sm inline-block" style="background:${TURKEY_COLOR}"></i>Turkey</span>`;
    const icon = { gain: '✓', mixed: '≈', loss: '✗' };
    const tone = { gain: 'text-emerald-300', mixed: 'text-amber-300', loss: 'text-red-300' };
    $('cRows').innerHTML = COMPARISON.map((r, i) => `
      <button data-row="${i}" class="w-full text-left rounded-lg bg-white/5 hover:bg-white/10 p-2 text-xs">
        <div class="flex items-center gap-1.5 mb-1"><span class="font-semibold text-sm">${esc(r.topic)}</span><span class="ml-auto font-bold ${tone[r.outcome]}">${icon[r.outcome]}</span></div>
        <div class="grid grid-cols-2 gap-2">
          <div class="c-sevres text-cyan-100 transition-opacity"><span class="text-cyan-300 font-semibold">Sèvres:</span> ${esc(r.sevres)}</div>
          <div class="c-lausanne text-blue-100 transition-opacity"><span class="text-blue-300 font-semibold">Lausanne:</span> ${esc(r.lausanne)}</div>
        </div>
      </button>`).join('');
    document.querySelectorAll('#cRows [data-row]').forEach((el) => {
      el.onclick = () => {
        const row = COMPARISON[el.dataset.row];
        sound.click();
        if (row.region) {
          this.scene.focusRegion(row.region, 4.5);
          this.scene.bump(row.region);
        }
      };
    });
  }

  pickCompare(id) {
    if (!id) return;
    const row = COMPARISON.find((r) => r.region === id) ?? (ARAB_IDS.includes(id) ? COMPARISON.find((r) => r.topic === 'Arab provinces') : null);
    this.scene.bump(id);
    sound.click();
    if (row) this.openCompareCard(row);
    else this.toast(`${REGIONS[id].name} is outside the Sèvres/Lausanne settlement.`);
  }

  playCompare() {
    if (this.playing) return this.stopPlay();
    this.playing = true;
    $('cPlay').textContent = '⏸';
    let t = this.compareT >= 0.99 ? 0 : this.compareT;
    let last = performance.now();
    const step = (now) => {
      if (!this.playing) return;
      t = Math.min(1, t + (now - last) / 5000);
      last = now;
      this.applyComparison(t);
      if (t >= 1) this.stopPlay();
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  stopPlay() {
    this.playing = false;
    $('cPlay').textContent = '▶';
  }

  // ------------------------------------------------------------------ small UI helpers
  toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.style.opacity = '1';
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => (el.style.opacity = '0'), 3200);
  }

  clearToast() {
    clearTimeout(this.toastTimer);
    $('toast').style.opacity = '0';
  }

  floater(pos, text, bad) {
    if (!pos) return;
    const el = document.createElement('div');
    el.className = `floater${bad ? ' bad' : ''}`;
    el.textContent = text;
    el.style.left = `${pos.x}px`;
    el.style.top = `${pos.y}px`;
    $('floaters').appendChild(el);
    setTimeout(() => el.remove(), 1500);
  }
}
