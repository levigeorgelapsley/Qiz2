"use strict";

// Qiz: a panel quiz hosted on one phone. The host reads each question aloud,
// taps whoever buzzes, then taps the answer they gave. The obvious-but-wrong
// "trap" answer costs points, and the host can award bonus points for
// interesting answers at any time.

const SAVE_KEY = "qiz.game.v1";
const SEEN_KEY = "qiz.seen.v1";
const BEST_KEY = "qiz.best.v1";
const DIFF_KEY = "qiz.difficulty.v1";
// Solo game types: the standard game, or General Ignorance only.
const SOLO = {
  standard: { mainCount: 10, giCount: 5, label: "Standard" },
  gi: { mainCount: 0, giCount: 10, label: "General Ignorance only" },
};
const DIFFICULTIES = { easy: 1, medium: 2, hard: 3, mixed: null };
const DIFF_LABELS = { easy: "Easy", medium: "Medium", hard: "Hard", mixed: "Mixed" };
const LEVEL_NAMES = { 1: "Easy", 2: "Medium", 3: "Hard" };
const NAMES_KEY = "qiz.players.v1";
const TOPICS_KEY = "qiz.topics.v1";
const TOPICS = {
  animals: "Animals",
  space: "Space",
  chemistry: "Chemistry",
  body: "Human body",
  science: "Science & nature",
  history: "History",
  geography: "Geography",
  food: "Food & drink",
  culture: "Words & culture",
};
const COLORS = ["#ff8a3d", "#4dc3ff", "#c77dff", "#3ddc84", "#ff5c8a", "#ffd23f"];
const POINTS_CORRECT = 10;
const POINTS_TRAP = -10;
const POINTS_INTERESTING = 5;
const UNDO_LIMIT = 60;

let questions = [];
let byId = new Map();
let state = null;        // the saved game
let undoStack = [];
let awardMode = false;   // next scoreboard tap awards interesting points
let setup = loadSetup();
let ui = { screen: "home", menu: false, menuJustOpened: false, keepScroll: false };

// ---------- helpers ----------

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function readJSON(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}

function save() {
  if (state) localStorage.setItem(SAVE_KEY, JSON.stringify(state));
  else localStorage.removeItem(SAVE_KEY);
}

function loadSetup() {
  const names = readJSON(NAMES_KEY, null);
  return {
    names: Array.isArray(names) && names.length >= 2 ? names : ["", "", ""],
    difficulty: DIFFICULTIES.hasOwnProperty(localStorage.getItem(DIFF_KEY)) ? localStorage.getItem(DIFF_KEY) : "mixed",
    topics: loadTopics(),
    mainCount: 10,
    giCount: 5,
  };
}

function loadTopics() {
  const saved = readJSON(TOPICS_KEY, null);
  const valid = Array.isArray(saved) ? Object.keys(TOPICS).filter(t => saved.includes(t)) : [];
  return valid.length ? valid : Object.keys(TOPICS);
}
function saveTopics() { localStorage.setItem(TOPICS_KEY, JSON.stringify(setup.topics)); }

function signed(n) { return n > 0 ? `+${n}` : String(n); }

// ---------- sound and feedback ----------

let audio = null;
function ctx() {
  if (!audio) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    audio = new AC();
  }
  if (audio.state === "suspended") audio.resume();
  return audio;
}

function tone(freq, start, dur, type = "sine", vol = 0.2) {
  const ac = ctx();
  if (!ac) return;
  const t = ac.currentTime + start;
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(vol, t + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(gain).connect(ac.destination);
  osc.start(t);
  osc.stop(t + dur + 0.05);
}

const sounds = {
  // A two-tone alarm for falling into the trap.
  trap() { for (let i = 0; i < 4; i++) { tone(440, i * 0.32, 0.3, "sawtooth", 0.25); tone(330, i * 0.32 + 0.16, 0.16, "sawtooth", 0.25); } },
  good() { tone(660, 0, 0.18); tone(880, 0.12, 0.35); },
  wrong() { tone(150, 0, 0.35, "square", 0.12); },
  bonus() { tone(990, 0, 0.12); tone(1320, 0.08, 0.2); },
};

function flash(kind, text, sub) {
  const el = document.getElementById("flash");
  el.hidden = false;
  el.className = "";
  el.replaceChildren(h("div", {}, text, sub ? h("small", {}, sub) : null));
  void el.offsetWidth; // restart the animation
  el.className = kind;
  clearTimeout(flash.timer);
  flash.timer = setTimeout(() => { el.hidden = true; }, 1600);
}

// Keep the screen awake during a game.
let wakeLock = null;
async function keepAwake() {
  try {
    if (state && state.phase !== "end" && "wakeLock" in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => { wakeLock = null; });
    }
  } catch { /* not allowed right now; harmless */ }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") keepAwake(); });

// ---------- game logic ----------

// Picks `count` questions from a round, from the chosen topics, at the chosen
// difficulty (fewer if the topics don't have enough). Unseen
// questions at that difficulty come first, then seen ones, and only if the
// level runs out entirely does it borrow from the nearest level.
function pickQuestions(round, count, difficulty = "mixed", topics = Object.keys(TOPICS)) {
  if (count <= 0) return [];
  const target = DIFFICULTIES[difficulty] ?? null;
  const dist = q => (target == null ? 0 : Math.abs((q.difficulty ?? 2) - target));
  const pool = questions.filter(q => q.round === round && topics.includes(q.topic));
  const exact = pool.filter(q => dist(q) === 0);
  const seen = new Set(readJSON(SEEN_KEY, []));
  if (exact.filter(q => !seen.has(q.id)).length < count) {
    // Ran out of unseen questions at this level: forget them and start again.
    exact.forEach(q => seen.delete(q.id));
    localStorage.setItem(SEEN_KEY, JSON.stringify([...seen]));
  }
  return shuffle(pool)
    .map(q => ({ q, key: dist(q) * 2 + (seen.has(q.id) ? 1 : 0) }))
    .sort((a, b) => a.key - b.key) // stable, so the shuffle survives within each group
    .slice(0, count)
    .map(x => x.q.id);
}

function readBest() {
  const v = readJSON(BEST_KEY, null);
  if (typeof v === "number") return { "standard:mixed": v }; // from before difficulty levels
  return v && typeof v === "object" ? v : {};
}
function bestKey(variant, difficulty) { return `${variant}:${difficulty}`; }

function markSeen(id) {
  const seen = new Set(readJSON(SEEN_KEY, []));
  seen.add(id);
  localStorage.setItem(SEEN_KEY, JSON.stringify([...seen]));
}

function startGame(names, mode = "panel", variant = "standard") {
  const counts = mode === "solo" ? SOLO[variant] : setup;
  const difficulty = setup.difficulty;
  const topics = setup.topics.slice();
  const main = pickQuestions("main", counts.mainCount, difficulty, topics).map(id => ({ id, round: "main" }));
  const gi = pickQuestions("gi", counts.giCount, difficulty, topics).map(id => ({ id, round: "gi" }));
  if (!main.length && !gi.length) {
    alert("None of the chosen topics have questions for this game. Pick more topics in the menu.");
    return;
  }
  ui.menu = false;
  state = {
    mode,
    variant,
    difficulty,
    allTopics: topics.length === Object.keys(TOPICS).length,
    stats: { correct: 0, traps: 0 },
    players: names.map((name, i) => ({ name, score: 0, color: COLORS[i % COLORS.length] })),
    queue: main.concat(gi),
    idx: -1,
    phase: "start",
    q: null,
  };
  undoStack = [];
  if (mode === "panel") localStorage.setItem(NAMES_KEY, JSON.stringify(names));
  keepAwake();
  advance();
}

function roundOf(i) { return state.queue[i]?.round; }

function advance() {
  awardMode = false;
  const next = state.idx + 1;
  if (next >= state.queue.length) {
    state.phase = "end";
    state.q = null;
  } else if (state.phase !== "intro" && roundOf(next) !== roundOf(state.idx)) {
    state.phase = "intro"; // show the round card before the first question of a new round
  } else {
    state.idx = next;
    const q = byId.get(state.queue[next].id);
    state.phase = "question";
    state.q = {
      order: shuffle(q.options.map((_, i) => i)),
      tried: {},        // option index -> "trap" | "wrong"
      buzzer: null,     // player index answering now
      resolved: false,
      winner: null,     // player index who got it right
      picked: null,     // solo: the option the player chose
    };
    markSeen(q.id);
  }
  save();
  render();
}

function isSolo() { return state?.mode === "solo"; }

function startSolo(variant = "standard") {
  startGame(["You"], "solo", variant);
}

function startRound() {
  advance(); // phase is "intro", so this moves on to the round's first question
}

function snapshot() {
  undoStack.push(JSON.stringify(state));
  if (undoStack.length > UNDO_LIMIT) undoStack.shift();
}

function undo() {
  if (!undoStack.length) return;
  state = JSON.parse(undoStack.pop());
  awardMode = false;
  save();
  render();
}

function tapPlayer(i) {
  if (awardMode) {
    snapshot();
    state.players[i].score += POINTS_INTERESTING;
    awardMode = false;
    sounds.bonus();
    flash("good", `${state.players[i].name} ${signed(POINTS_INTERESTING)}`, "Interesting!");
    save();
    render();
    return;
  }
  if (isSolo() || state.phase !== "question" || state.q.resolved) return;
  state.q.buzzer = state.q.buzzer === i ? null : i;
  render();
}

function tapOption(opt) {
  const q = byId.get(state.queue[state.idx].id);
  const s = state.q;
  if (isSolo()) s.buzzer = 0;
  if (s.resolved || s.tried[opt] || s.buzzer == null) return;
  if (!isSolo()) snapshot();
  const p = state.players[s.buzzer];
  const who = isSolo() ? "" : `${p.name} `;
  state.stats ??= { correct: 0, traps: 0 };
  if (opt === q.answer) {
    const pts = q.points ?? POINTS_CORRECT;
    p.score += pts;
    s.resolved = true;
    s.winner = s.buzzer;
    state.stats.correct++;
    sounds.good();
    flash("good", "Correct!", `${who}${signed(pts)}`);
  } else if (opt === q.trap) {
    p.score += POINTS_TRAP;
    s.tried[opt] = "trap";
    state.stats.traps++;
    sounds.trap();
    navigator.vibrate?.([200, 100, 200, 100, 400]);
    flash("trap", "The obvious answer!", `${who}${signed(POINTS_TRAP)}`);
  } else {
    s.tried[opt] = "wrong";
    sounds.wrong();
  }
  if (isSolo()) { s.picked = opt; s.resolved = true; } // one choice per question when playing alone
  s.buzzer = null;
  save();
  render();
}

function reveal() {
  snapshot();
  state.q.resolved = true;
  state.q.buzzer = null;
  save();
  render();
}

function endGameEarly() {
  if (!confirm(isSolo() ? "End this game and see your score?" : "End this game and show the scores?")) return;
  if (!isSolo()) snapshot();
  state.phase = "end";
  save();
  render();
}

function quit() {
  if (state && state.phase !== "end" && !confirm("Abandon this game?")) return;
  state = null;
  undoStack = [];
  save();
  wakeLock?.release();
  render();
}

// ---------- views ----------

function render() {
  const app = document.getElementById("app");
  const drawerScroll = document.querySelector(".drawer")?.scrollTop ?? 0;
  let view;
  if (!state) view = ui.screen === "panel" ? panelView() : homeView();
  else if (state.phase === "intro") view = introView();
  else if (state.phase === "question") view = questionView();
  else view = endView();
  app.replaceChildren(...[view].flat(Infinity).filter(Boolean));
  // The menu lives outside <main> so the page underneath can't be tabbed into.
  document.getElementById("menu-root").replaceChildren(...(ui.menu && !state ? menuView() : []));
  document.body.classList.toggle("menu-open", ui.menu && !state);
  if (ui.menu && !state) {
    const drawer = document.querySelector(".drawer");
    drawer.scrollTop = drawerScroll;
    if (ui.menuJustOpened) { drawer.classList.add("enter"); drawer.querySelector("button")?.focus(); }
    ui.menuJustOpened = false;
  } else if (!ui.keepScroll) {
    window.scrollTo(0, 0);
  }
  ui.keepScroll = false;
}

function openMenu() { ui.menu = true; ui.menuJustOpened = true; ui.keepScroll = true; render(); }
function closeMenu() { ui.menu = false; ui.keepScroll = true; render(); document.querySelector(".menu-button")?.focus(); }
document.addEventListener("keydown", e => { if (e.key === "Escape" && ui.menu) closeMenu(); });

function allTopics() { return setup.topics.length === Object.keys(TOPICS).length; }

function settingsSummary() {
  const topics = allTopics() ? "All topics"
    : setup.topics.length === 1 ? TOPICS[setup.topics[0]]
    : `${setup.topics.length} topics`;
  return `${DIFF_LABELS[setup.difficulty]} · ${topics}`;
}

function bestFor(variant) {
  if (!allTopics()) return "";
  const b = readBest()[bestKey(variant, setup.difficulty)];
  return b != null ? ` Best: ${b}.` : "";
}

function resumeCard() {
  const saved = readJSON(SAVE_KEY, null);
  if (!saved || saved.phase === "end") return null;
  const label = saved.mode === "solo"
    ? `Game in progress (${SOLO[saved.variant ?? "standard"].label}): ${saved.players[0].score} points, question ${Math.max(saved.idx + 1, 1)} of ${saved.queue.length}`
    : `Game in progress: ${saved.players.map(p => `${p.name} ${p.score}`).join(", ")}`;
  return h("div", { class: "card" },
    h("p", {}, label),
    h("div", { class: "row" },
      h("button", { class: "primary", onclick: () => { state = saved; undoStack = []; keepAwake(); render(); } }, "Resume"),
      h("button", { class: "ghost", onclick: () => { localStorage.removeItem(SAVE_KEY); render(); } }, "Discard"),
    ),
  );
}

function homeView() {
  return [
    h("header", { class: "topbar" },
      h("h1", {}, "Qiz"),
      h("button", {
        class: "menu-button", "aria-label": "Menu: difficulty, topics, play with friends",
        "aria-expanded": String(ui.menu), "aria-controls": "menu", onclick: openMenu,
      }, h("span", { "aria-hidden": "true" }, "☰")),
    ),
    h("p", { class: "muted" }, "The quiz where the obvious answer loses points."),
    h("button", { class: "primary wide hero", onclick: () => startSolo("standard") }, "Play now"),
    h("p", { class: "muted small center" },
      `${SOLO.standard.mainCount} questions, then ${SOLO.standard.giCount} General Ignorance.${bestFor("standard")}`),
    h("button", { class: "wide gi-button", onclick: () => startSolo("gi") }, "General Ignorance only"),
    h("p", { class: "muted small center" },
      `${SOLO.gi.giCount} questions everyone thinks they know the answer to.${bestFor("gi")}`),
    h("button", { class: "settings-chip", onclick: openMenu }, settingsSummary(), h("span", { class: "muted" }, " · change")),
    resumeCard(),
    h("button", { class: "link", onclick: () => { ui.screen = "panel"; render(); } }, "Playing with friends? Host a panel game →"),
  ];
}

function panelView() {
  const names = setup.names;
  const list = h("div", { class: "stack" });
  const drawList = () => {
    list.replaceChildren(...names.map((n, i) => h("div", { class: "player-row" },
      h("span", { class: "dot", style: `background:${COLORS[i % COLORS.length]}` }),
      h("input", {
        type: "text", value: n, placeholder: `Player ${i + 1}`, maxlength: 16,
        "aria-label": `Player ${i + 1} name`,
        oninput: e => { names[i] = e.target.value; },
      }),
      h("button", {
        class: "ghost", "aria-label": `Remove player ${i + 1}`, disabled: names.length <= 2,
        onclick: () => { names.splice(i, 1); drawList(); },
      }, "✕"),
    )));
  };
  drawList();

  const seg = (label, key, values) => h("div", { class: "stack" },
    h("div", { class: "muted small" }, label),
    h("div", { class: "seg" }, values.map(v => h("button", {
      "aria-pressed": String(setup[key] === v),
      onclick: e => {
        setup[key] = v;
        e.target.parentElement.querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String(b === e.target)));
      },
    }, String(v)))),
  );

  return [
    h("header", { class: "topbar" },
      h("button", { class: "ghost back", onclick: () => { ui.screen = "home"; render(); } }, "← Back"),
      h("button", { class: "menu-button", "aria-label": "Menu", "aria-expanded": String(ui.menu), onclick: openMenu },
        h("span", { "aria-hidden": "true" }, "☰")),
    ),
    h("h2", { class: "section", style: "margin-top:8px" }, "Play with friends"),
    h("p", { class: "muted small" }, "One phone hosts: read the questions out, tap who answered and what they said."),
    h("div", { class: "card stack" },
      h("h2", {}, "Panel"),
      list,
      h("button", {
        class: "ghost wide", disabled: names.length >= COLORS.length,
        onclick: () => { names.push(""); drawList(); },
      }, "+ Add player"),
    ),
    h("div", { class: "card stack" },
      h("h2", {}, "Game"),
      seg("Main questions", "mainCount", [5, 10, 15, 20]),
      seg("General Ignorance (final round)", "giCount", [0, 3, 5, 8]),
      h("button", { class: "settings-chip", onclick: openMenu }, settingsSummary(), h("span", { class: "muted" }, " · change")),
    ),
    h("button", {
      class: "primary wide",
      onclick: () => startGame(names.map((n, i) => n.trim() || `Player ${i + 1}`)),
    }, "Start panel game"),
  ];
}

function topicNote(matching, atLevel) {
  const level = DIFFICULTIES[setup.difficulty] != null ? DIFF_LABELS[setup.difficulty].toLowerCase() : null;
  let note = `${matching.length} questions in ${allTopics() ? "all topics" : "these topics"}`;
  if (level) note += `, ${atLevel.length} of them ${level}`;
  note += ".";
  if (level && atLevel.length < matching.length && atLevel.length < 40) note += ` Other levels fill in if ${level} runs out.`;
  const main = matching.filter(q => q.round === "main").length;
  const gi = matching.filter(q => q.round === "gi").length;
  if (main < SOLO.standard.mainCount || gi < SOLO.gi.giCount) note += " Some games will be shorter than usual.";
  if (!allTopics()) note += " Best scores only count with all topics.";
  return note;
}

function menuView() {
  const matching = questions.filter(q => setup.topics.includes(q.topic));
  const atLevel = matching.filter(q => DIFFICULTIES[setup.difficulty] == null || q.difficulty === DIFFICULTIES[setup.difficulty]);
  const toggleTopic = t => {
    const on = setup.topics.includes(t);
    if (on && setup.topics.length === 1) return; // keep at least one
    setup.topics = on ? setup.topics.filter(x => x !== t) : Object.keys(TOPICS).filter(x => x === t || setup.topics.includes(x));
    saveTopics();
    render();
  };
  const best = readBest();
  const bestRows = Object.keys(SOLO).flatMap(v => Object.keys(DIFFICULTIES)
    .filter(d => best[bestKey(v, d)] != null)
    .map(d => h("li", {}, h("span", {}, `${SOLO[v].label} · ${DIFF_LABELS[d]}`), h("strong", {}, best[bestKey(v, d)]))));

  return [
    h("div", { class: "scrim", onclick: closeMenu }),
    h("aside", { class: "drawer", id: "menu", role: "dialog", "aria-modal": "true", "aria-label": "Menu" },
      h("div", { class: "drawer-head" },
        h("h2", {}, "Menu"),
        h("button", { class: "ghost close", "aria-label": "Close menu", onclick: closeMenu }, "✕"),
      ),

      h("section", { class: "stack" },
        h("h3", {}, "Difficulty"),
        h("div", { class: "seg" }, Object.keys(DIFFICULTIES).map(d => h("button", {
          "aria-pressed": String(setup.difficulty === d),
          onclick: () => { setup.difficulty = d; localStorage.setItem(DIFF_KEY, d); render(); },
        }, DIFF_LABELS[d]))),
      ),

      h("section", { class: "stack" },
        h("div", { class: "row-between" },
          h("h3", {}, "Topics"),
          h("button", {
            class: "link small", disabled: allTopics(),
            onclick: () => { setup.topics = Object.keys(TOPICS); saveTopics(); render(); },
          }, "Select all"),
        ),
        h("div", { class: "chips" }, Object.entries(TOPICS).map(([t, label]) => h("button", {
          class: "chip-toggle", "aria-pressed": String(setup.topics.includes(t)), onclick: () => toggleTopic(t),
        }, label))),
        h("p", { class: "muted small" }, topicNote(matching, atLevel)),
      ),

      h("section", { class: "stack" },
        h("h3", {}, "Play with friends"),
        h("p", { class: "muted small" }, "One phone hosts a panel game for 2–6 players."),
        h("button", { class: "wide", onclick: () => { ui.menu = false; ui.screen = "panel"; render(); } }, "Set up a panel game"),
      ),

      bestRows.length ? h("section", { class: "stack" },
        h("h3", {}, "Your best scores"),
        h("ul", { class: "best-list" }, bestRows),
      ) : null,

      h("section", { class: "stack" },
        h("details", {},
          h("summary", {}, "How to play"),
          h("p", {}, "On your own: tap Play now and pick an answer for each question. You get one choice; " +
            `right scores ${POINTS_CORRECT}, the obvious-but-wrong trap costs ${-POINTS_TRAP}, anything else scores nothing.`),
          h("p", {}, "With friends: one phone, one host. The host reads each question and the options out loud. " +
            "When a panellist answers, tap their name, then the answer they gave. A plain wrong answer scores nothing " +
            "and the question stays open for the others."),
          h("p", {}, `Tap ★ then a name to give ${POINTS_INTERESTING} points for an interesting answer, right or wrong. ` +
            "↶ undoes the last scoring tap."),
          h("p", {}, "The last round is General Ignorance: questions everybody thinks they know the answer to. " +
            "Scores below zero are allowed and encouraged."),
        ),
      ),
    ),
  ];
}

function scoreboard({ pickable }) {
  return h("div", { class: "scores" }, state.players.map((p, i) => {
    const selected = state.q && state.q.buzzer === i;
    const classes = ["chip"];
    if (selected) classes.push("selected");
    if (!isSolo() && (awardMode || (pickable && state.q.buzzer == null))) classes.push("pulse");
    return h("button", {
      class: classes.join(" "), style: `--c:${p.color}`,
      "aria-pressed": selected ? "true" : null,
      onclick: () => tapPlayer(i),
    },
      h("span", { class: "name" }, p.name),
      h("span", { class: "pts" + (p.score < 0 ? " neg" : "") }, p.score),
    );
  }));
}

function toolbar(extra = []) {
  if (isSolo()) return h("div", { class: "toolbar" }, h("button", { class: "ghost", onclick: endGameEarly }, "End game"));
  return h("div", { class: "toolbar" },
    h("button", {
      class: awardMode ? "on" : "", "aria-pressed": String(awardMode),
      title: `Give ${POINTS_INTERESTING} points for an interesting answer`,
      onclick: () => { awardMode = !awardMode; render(); },
    }, `★ ${signed(POINTS_INTERESTING)}`),
    h("button", { onclick: undo, disabled: !undoStack.length, title: "Undo the last scoring tap" }, "↶ Undo"),
    ...extra,
    h("button", { class: "ghost", onclick: endGameEarly }, "End"),
  );
}

function introView() {
  const nextRound = roundOf(state.idx + 1);
  const isGi = nextRound === "gi";
  const count = state.queue.filter(x => x.round === nextRound).length;
  return [
    scoreboard({ pickable: false }),
    h("div", { class: "big-title" }, isGi ? "General Ignorance" : "Main round"),
    h("div", { class: "card" },
      isGi
        ? h("p", {}, `${count} questions everyone thinks they know. The obvious answer is almost always wrong, and it costs ${-POINTS_TRAP} points.`)
        : isSolo()
          ? h("p", {}, `${count} questions, one choice each. Right answers score ${POINTS_CORRECT}. Watch out for the obvious-but-wrong answer: it costs ${-POINTS_TRAP}.`)
          : h("p", {}, `${count} questions. Right answers score ${POINTS_CORRECT}, the obvious wrong answer costs ${-POINTS_TRAP}, and interesting answers can earn a bonus.`),
    ),
    h("button", { class: "primary wide", onclick: startRound }, "Begin"),
    toolbar(),
  ];
}

function questionView() {
  const q = byId.get(state.queue[state.idx].id);
  const s = state.q;
  const isGi = state.queue[state.idx].round === "gi";
  const num = state.idx + 1;
  const total = state.queue.length;

  let prompt;
  if (isSolo()) {
    if (!s.resolved) prompt = "Pick an answer.";
    else if (s.picked === q.answer) prompt = `Correct! +${q.points ?? POINTS_CORRECT}`;
    else if (s.picked === q.trap) prompt = `The obvious answer. ${POINTS_TRAP}`;
    else prompt = "Not quite. No points.";
  } else if (s.resolved) prompt = s.winner != null ? `${state.players[s.winner].name} got it.` : "Answer revealed.";
  else if (awardMode) prompt = "Tap a player to award the interesting-answer bonus.";
  else if (s.buzzer == null) prompt = "Who's answering? Tap their name.";
  else prompt = `What did ${state.players[s.buzzer].name} say?`;

  const letters = "ABCDEF";
  const options = h("div", { class: "options" }, s.order.map((opt, pos) => {
    const tried = s.tried[opt];
    const cls = ["option"];
    let tag = null;
    if (s.resolved && opt === q.answer) { cls.push("correct"); tag = "Answer"; }
    else if (tried === "trap" || (s.resolved && opt === q.trap)) { cls.push("trap"); tag = "Trap"; }
    else if (tried === "wrong") cls.push("wrong");
    if (isSolo() && s.resolved && opt === s.picked) { cls.push("picked"); tag = tag ? `${tag} · yours` : "Yours"; }
    return h("button", {
      class: cls.join(" "),
      disabled: !isSolo() && !s.resolved && (s.buzzer == null || !!tried) ? true : null,
      onclick: () => tapOption(opt),
    },
      h("span", { class: "letter" }, letters[pos]),
      h("span", {}, q.options[opt]),
      tag ? h("span", { class: "tag" }, tag) : null,
    );
  }));

  return [
    scoreboard({ pickable: !s.resolved }),
    h("div", { class: "meta" },
      h("span", {}, `Question ${num} of ${total}`),
      h("span", {},
        isGi ? h("span", { class: "badge" }, "General Ignorance") : null,
        isGi ? " · " : null,
        LEVEL_NAMES[q.difficulty] ?? ""),
    ),
    h("div", { class: "question" }, q.q),
    h("div", { class: "prompt" }, prompt),
    options,
    s.resolved
      ? [
          h("div", { class: "card fact" }, h("p", {}, q.fact)),
          h("button", { class: "primary wide", onclick: advance }, num === total ? (isSolo() ? "See your score" : "Final scores") : "Next question"),
        ]
      : isSolo() ? null
      : h("button", { class: "ghost wide", style: "margin-top:12px", onclick: reveal }, "Nobody knows: reveal"),
    toolbar(),
  ];
}

function soloEndView() {
  const score = state.players[0].score;
  const variant = state.variant ?? "standard";
  const difficulty = state.difficulty ?? "mixed";
  const countsForBest = state.allTopics !== false; // a topic-limited game isn't comparable
  if (countsForBest && !state.bestSaved) {
    const best = readBest();
    const key = bestKey(variant, difficulty);
    state.prevBest = best[key] ?? null;
    if (state.prevBest == null || score > state.prevBest) {
      best[key] = score;
      localStorage.setItem(BEST_KEY, JSON.stringify(best));
    }
    state.bestSaved = true;
    save();
  }
  const newBest = state.prevBest == null || score > state.prevBest;
  const { correct = 0, traps = 0 } = state.stats ?? {};
  let verdict;
  if (score < 0) verdict = "In the red. A proud tradition.";
  else if (traps === 0) verdict = "Not fooled once. Suspiciously good.";
  else if (correct >= state.queue.length * 0.7) verdict = "Very interesting.";
  else verdict = "Not bad at all.";
  const label = `${variant === "gi" ? "General Ignorance, " : ""}${DIFF_LABELS[difficulty].toLowerCase()}`;
  const shareText = `I scored ${score} on Qiz (${label}) and fell for the obvious answer ${traps} time${traps === 1 ? "" : "s"}.`;
  return [
    h("div", { class: "big-title" }, `${score} points`),
    h("p", { class: "muted" }, verdict),
    h("p", { class: "muted small" }, `${SOLO[variant].label} · ${DIFF_LABELS[difficulty]}${countsForBest ? "" : " · chosen topics"}`),
    h("div", { class: "card" },
      h("p", {}, `Right: ${correct} of ${state.queue.length}`),
      h("p", {}, `Fell for the obvious answer: ${traps}`),
      countsForBest
        ? h("p", { class: newBest ? "badge" : "muted" }, newBest ? "New personal best!" : `Your best: ${Math.max(state.prevBest, score)}`)
        : h("p", { class: "muted" }, "Best scores only count with all topics."),
    ),
    h("div", { class: "stack", style: "margin-top:20px" },
      h("button", { class: "primary wide", onclick: () => startSolo(variant) }, "Play again"),
      navigator.share
        ? h("button", { class: "wide", onclick: () => navigator.share({ text: shareText, url: location.href.split("#")[0] }).catch(() => {}) }, "Share your score")
        : null,
      h("button", { class: "ghost wide", onclick: quit }, "Back to start"),
    ),
  ];
}

function endView() {
  wakeLock?.release();
  if (isSolo()) return soloEndView();
  const ranked = state.players.map((p, i) => ({ ...p, i })).sort((a, b) => b.score - a.score);
  const top = ranked[0].score;
  const winners = ranked.filter(p => p.score === top);
  return [
    h("div", { class: "big-title" }, winners.length > 1 ? "It's a tie!" : `${winners[0].name} wins!`),
    h("ol", { class: "results" }, ranked.map(p => h("li", {
      class: p.score === top ? "winner" : "", style: `--c:${p.color}`,
    }, h("span", {}, p.name), h("span", { class: p.score < 0 ? "neg" : "" }, p.score)))),
    ranked.at(-1).score < 0 ? h("p", { class: "muted" }, `${ranked.at(-1).name} finishes in the red. Very well done.`) : null,
    h("div", { class: "stack", style: "margin-top:20px" },
      h("button", { class: "primary wide", onclick: () => startGame(state.players.map(p => p.name)) }, "Play again, same panel"),
      h("button", { class: "ghost wide", onclick: quit }, "New game"),
    ),
  ];
}

// ---------- boot ----------

async function boot() {
  try {
    const res = await fetch("questions.json", { cache: "no-cache" });
    questions = await res.json();
  } catch (e) {
    document.getElementById("app").replaceChildren(
      h("h1", {}, "Qiz"), h("p", {}, "Couldn't load the questions. Check your connection and reload."));
    return;
  }
  byId = new Map(questions.map(q => [q.id, q]));
  const saved = readJSON(SAVE_KEY, null);
  // Drop a saved game whose questions no longer exist (question file changed).
  if (saved && saved.queue?.some(x => !byId.has(x.id))) localStorage.removeItem(SAVE_KEY);
  render();
}

if ("serviceWorker" in navigator && location.protocol !== "file:") {
  // When a new version's service worker takes over, reload once so the page
  // runs the new code. The game is saved, so nothing is lost. (No reload on the
  // very first install, when there was no controller before.)
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadController && !reloaded) { reloaded = true; location.reload(); }
  });
  navigator.serviceWorker.register("sw.js", { updateViaCache: "none" })
    .then(reg => {
      // Check for a new version whenever the app comes back to the foreground.
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") reg.update().catch(() => {});
      });
    })
    .catch(() => {});
}
boot();
