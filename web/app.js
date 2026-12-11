import {
  loadBoard,
  nowState,
  jumpTargets,
  declarationList,
  keyInspector,
  pitchAtBeat,
  midiName,
  offsetLabel,
  formatFreq,
  formatCents,
  segmentAtBeat,
} from "./board.js";
import { ScoreParser } from "../src/engine.js";
import { midiToFrequency } from "../src/pitch.js";
import { initTuningPanel } from "./tuning.js";

const COLORS = ["#5ec8ff", "#ffb545", "#6ee7a8", "#c792ff"];

const els = {};
for (const id of [
  "play", "stop", "tempo", "tempoValue", "progress", "progressSegments", "progressMarks",
  "beatLabel", "instanceLabel", "jumpBefore", "jumpAfter", "jumpSelect", "scopeBadge",
  "nowPass", "nowNotes", "declarationFocus", "auditionBefore", "auditionAfter", "auditionCompare",
  "segments", "keySelect", "keyCompare", "pitchTable", "tableCount", "eventCount", "pendingToken",
  "errorCount", "streamStep", "streamPlay", "streamReset", "streamStatus", "streamFeed", "declarationList",
]) {
  els[id] = document.getElementById(id);
}

const state = {
  board: null,
  beat: 0,
  tempo: 120,
  selectedKey: null,
  playing: false,
  audio: null,
  lastSoundingBeat: null,
};

let boardModule = null;

async function boot() {
  const text = await fetch("../fixtures/score-24.txt").then((res) => {
    if (!res.ok) throw new Error(`score fetch failed: ${res.status}`);
    return res.text();
  });
  state.board = loadBoard(text);
  state.selectedKey = state.board.keys[0];
  boardModule = { text };

  const max = state.board.durationBeats;
  els.progress.max = String(max);
  els.progress.value = "0";
  renderProgressDecor();

  els.tempo.value = String(state.tempo);
  els.tempoValue.textContent = String(state.tempo);

  renderSegments();
  renderKeyOptions();
  renderTable();
  renderStream();
  setBeat(0);
  bindEvents();
  window.__board = {
    state,
    board: state.board,
    setBeat,
    nowState: (beat) => nowState(state.board, beat),
    pitchAtBeat: (beat, key) => pitchAtBeat(state.board, beat, key),
    jumpTargets: (beat) => jumpTargets(state.board, beat),
  };
  window.__tuning = await initTuningPanel();
}

function bindEvents() {
  els.progress.addEventListener("input", () => setBeat(Number(els.progress.value)));
  els.play.addEventListener("click", togglePlay);
  els.stop.addEventListener("click", () => stopPlayback(true));
  els.tempo.addEventListener("input", () => {
    state.tempo = Number(els.tempo.value);
    els.tempoValue.textContent = String(state.tempo);
    if (state.playing) restartFromCurrentBeat();
  });

  els.jumpBefore.addEventListener("click", () => {
    const targets = jumpTargets(state.board, state.beat);
    setBeat(targets.beforeDeclaration);
  });
  els.jumpAfter.addEventListener("click", () => {
    const targets = jumpTargets(state.board, state.beat);
    setBeat(targets.afterDeclaration);
  });
  els.jumpSelect.addEventListener("change", () => {
    const beat = Number(els.jumpSelect.value);
    if (Number.isFinite(beat)) setBeat(beat);
  });

  els.auditionBefore.addEventListener("click", () => auditionCurrent("before"));
  els.auditionAfter.addEventListener("click", () => auditionCurrent("after"));
  els.auditionCompare.addEventListener("click", () => auditionCurrent("compare"));

  els.keySelect.addEventListener("change", () => {
    state.selectedKey = Number(els.keySelect.value);
    renderKeyCompare();
  });

  els.streamStep.addEventListener("click", () => streamStep(1));
  els.streamPlay.addEventListener("click", startStreamPlay);
  els.streamReset.addEventListener("click", renderStream);

  document.addEventListener("keydown", (event) => {
    if (event.target.matches("input, select, textarea")) return;
    if (event.code === "Space") {
      event.preventDefault();
      togglePlay();
    } else if (event.code === "ArrowLeft") {
      setBeat(Math.max(0, state.beat - 0.5));
    } else if (event.code === "ArrowRight") {
      setBeat(Math.min(state.board.durationBeats, state.beat + 0.5));
    }
  });
}

function setBeat(beat) {
  const max = state.board.durationBeats;
  state.beat = Math.min(Math.max(beat, 0), max);
  els.progress.value = String(state.beat);
  renderNow();
  renderTableHighlight();
  if (state.playing) restartFromCurrentBeat();
}

function renderProgressDecor() {
  els.progressSegments.innerHTML = "";
  const board = state.board;
  const total = board.durationBeats;
  for (const segment of board.segments) {
    const span = document.createElement("span");
    const width = ((segment.endBeat - segment.startBeat) / total) * 100;
    span.style.flex = String(width);
    span.style.background = `hsl(${(segment.index * 47) % 360} 45% 32%)`;
    span.title = `第 ${segment.index + 1} 段 · ${segment.scope}`;
    els.progressSegments.append(span);
  }

  els.progressMarks.innerHTML = "";
  for (const step of board.declarations) {
    const mark = document.createElement("i");
    const pct = (step.beat / total) * 100;
    mark.style.left = `${pct}%`;
    mark.className = !step.effective ? "ineffective" : step.offset === 0 ? "restore" : "";
    mark.title = `${step.token} · ${step.effective ? "生效" : "本遍不生效"}`;
    els.progressMarks.append(mark);
  }
}

function renderNow() {
  const now = nowState(state.board, state.beat);
  if (!now) return;
  const segment = segmentAtBeat(state.board, state.beat);

  els.beatLabel.textContent = `第 ${formatBeat(state.beat)} 拍 / 共 ${state.board.durationBeats}`;
  els.instanceLabel.textContent = `小节 ${now.sourceMeasureIndex + 1} · 第 ${now.pass + 1}/${now.passCount} 遍`;
  els.scopeBadge.textContent = scopeLabel(now.scope);
  els.scopeBadge.className = `badge ${scopeClass(now.scope)}`;

  els.nowPass.innerHTML = "";
  for (const instance of segment.instances) {
    const chip = document.createElement("span");
    chip.className = `pass-chip ${instance.id === now.instanceId ? "current" : ""}`;
    chip.textContent = `第 ${instance.pass + 1} 遍 · 拍 ${formatBeat(instance.startBeat)}`;
    const tag = document.createElement("span");
    tag.className = "scope-tag";
    tag.textContent = instance.id === now.instanceId ? "← 当前" : "";
    chip.append(tag);
    els.nowPass.append(chip);
  }

  els.nowNotes.innerHTML = "";
  for (const note of now.notes) {
    const card = document.createElement("div");
    card.className = "note-card";
    if (note.sounding) card.classList.add("sounding");
    if (note.offset > 0) card.classList.add("raise");
    if (note.explicit !== null && !note.effective) card.classList.add("ineffective");
    if (note.offset === 0 && note.explicit === 0) card.classList.add("restore");
    card.innerHTML = `
      <div class="token">${escapeHtml(note.token)}</div>
      <div class="name">${note.name}</div>
      <div class="offset">${note.offsetLabel} · ${formatFreq(note.freq)}</div>
    `;
    card.addEventListener("click", () => setBeat(note.index === undefined ? state.beat : beatOfEvent(note)));
    els.nowNotes.append(card);
  }

  const active = now.activeDeclaration;
  if (active) {
    const delta = active.deltaCents;
    const cls = active.effective ? (delta === 0 ? "restore" : delta > 0 ? "raise" : "raise") : "ineffective";
    els.declarationFocus.innerHTML = active.effective
      ? `声明 <strong>${escapeHtml(active.token)}</strong>：${active.beforeName} (${formatFreq(active.beforeFreq)})
         → <strong>${active.afterName}</strong> (${formatFreq(active.afterFreq)})
         <span class="delta ${cls}">${formatCents(active.cents)}</span>`
      : `声明 <strong>${escapeHtml(active.token)}</strong> 在第 ${now.pass + 1} 遍
         <span class="ineffective-note">不生效</span>，实际仍是 ${active.afterName} (${formatFreq(active.afterFreq)})`;
  } else {
    els.declarationFocus.innerHTML = `<span class="muted">本小节在本遍没有变音声明；所听音高继承前面已生效的声明。</span>`;
  }

  const jump = jumpTargets(state.board, state.beat);
  els.jumpSelect.innerHTML = "";
  for (const target of jump.targets) {
    const option = document.createElement("option");
    option.value = String(target.beat);
    option.textContent = `${target.label} · 拍 ${formatBeat(target.beat)}`;
    els.jumpSelect.append(option);
  }
  const nearest = jump.targets.reduce((best, target) =>
    Math.abs(target.beat - state.beat) < Math.abs(best.beat - state.beat) ? target : best, jump.targets[0]);
  if (nearest) els.jumpSelect.value = String(nearest.beat);

  renderKeyCompare();
  renderDeclarationList();
}

function renderDeclarationList() {
  els.declarationList.innerHTML = "";
  const rows = declarationList(state.board, state.beat);
  for (const row of rows) {
    const segment = state.board.segments.find(
      (candidate) => candidate.instances.some((instance) => instance.id === row.instanceId),
    );
    const item = document.createElement("div");
    item.className = `decl-row ${row.current ? "current" : ""} ${row.effective ? "effective" : "ineffective"}`;
    item.dataset.beat = String(row.beat);
    item.innerHTML = `
      <span class="beat">拍 ${formatBeat(row.beat)}</span>
      <span class="token">${escapeHtml(row.token)}</span>
      <span class="seg">第 ${segment ? segment.index + 1 : "?"} 段 · 第 ${row.pass + 1} 遍</span>
      <span class="state">${row.effective ? "生效" : "不生效"}</span>
      <span class="freq">声明 ${offsetLabel(row.explicit)} · 实发 ${formatFreq(row.freq)}</span>
    `;
    item.addEventListener("click", () => setBeat(row.beat));
    els.declarationList.append(item);
  }
  const current = els.declarationList.querySelector(".decl-row.current");
  if (current) current.scrollIntoView({ block: "nearest" });
}

function beatOfEvent(note) {
  const event = state.board.score.events[note.index];
  return event ? event.instanceAbsBeat : state.beat;
}

function renderSegments() {
  els.segments.innerHTML = "";
  for (const segment of state.board.segments) {
    const button = document.createElement("button");
    button.className = "segment";
    const declaration = state.board.declarations.find(
      (step) => segment.instances.some((instance) => instance.id === step.instanceId),
    );
    button.innerHTML = `
      <div class="segment-head">
        <span>第 ${segment.index + 1} 段</span>
        <span>${scopeLabel(segment.scope)} · 生效 ${segment.effectiveCount}/${segment.declarationCount}</span>
      </div>
      <div class="segment-token">${segment.notes.map((note) => escapeHtml(note.token)).join(" ")}</div>
      <div class="segment-pitches">${segment.notes
        .map((note) => `<span class="pitch-pill ${note.offset === 0 ? "restore" : "raise"}">${midiName(note.midiPitch)} ${offsetLabel(note.offset)}</span>`)
        .join("")}</div>
    `;
    button.addEventListener("click", () => {
      const jump = declaration
        ? Math.max(segment.instances[0].startBeat, declaration.beat - 0.001)
        : segment.instances[0].startBeat;
      setBeat(jump);
      highlightSegment(segment.index);
    });
    els.segments.append(button);
  }
  highlightSegment(0);
}

function highlightSegment(index) {
  const buttons = [...els.segments.querySelectorAll(".segment")];
  buttons.forEach((button, i) => button.classList.toggle("current", i === index));
}

function renderKeyOptions() {
  els.keySelect.innerHTML = "";
  for (const key of state.board.keys) {
    const option = document.createElement("option");
    option.value = String(key);
    option.textContent = `${midiName(key)} (MIDI ${key})`;
    els.keySelect.append(option);
  }
  els.keySelect.value = String(state.selectedKey);
  renderKeyCompare();
}

function renderKeyCompare() {
  const inspector = keyInspector(state.board, state.selectedKey);
  els.keyCompare.innerHTML = `
    <div class="key-row key-head" style="background:transparent;border-color:transparent;cursor:default">
      <span>拍</span><span>token</span><span>实际音名</span><span>频率</span><span>遍</span><span class="cents">相对本位</span>
    </div>`;
  for (const row of inspector) {
    const instance = state.board.score.instances[row.instanceId];
    const inInstance = state.beat >= instance.startBeat && state.beat < instance.endBeat;
    const nextInInstance = inspector.find((candidate) =>
      candidate.instanceId === row.instanceId && candidate.beat > row.beat);
    const current = inInstance && state.beat >= row.beat && (!nextInInstance || state.beat < nextInInstance.beat);
    const element = document.createElement("div");
    element.className = `key-row ${current ? "current" : ""}`;
    const tag = !row.effective && row.offset !== 0 ? "ineffective" : row.offset === 0 ? "restore" : "";
    const stateText = row.effective ? "声明 · 生效" : row.offset === 0 ? "本位" : "声明 · 不生效";
    element.innerHTML = `
      <span class="beat">${formatBeat(row.beat)}</span>
      <span class="token">${escapeHtml(row.token)}</span>
      <span class="name">${row.name}</span>
      <span class="freq">${formatFreq(row.freq)}</span>
      <span class="tag ${tag}">第 ${row.pass + 1} 遍 · ${stateText}</span>
      <span class="cents">${formatCents(row.centsFromNatural)}</span>
    `;
    element.addEventListener("click", () => setBeat(row.beat));
    els.keyCompare.append(element);
  }
  if (!inspector.length) {
    els.keyCompare.innerHTML += `<div class="muted">该键名在本谱中未出现。</div>`;
  }
}

function renderTable() {
  const rows = state.board.table;
  els.tableCount.textContent = `${rows.length} 条事件`;
  const tbody = els.pitchTable.querySelector("tbody");
  tbody.innerHTML = "";
  for (const row of rows) {
    const tr = document.createElement("tr");
    const cls = row.offset === 0 ? "restore" : row.offset > 0 ? "raise" : "raise";
    tr.dataset.beat = String(row.instanceBeat);
    tr.innerHTML = `
      <td>${row.index}</td>
      <td>${formatBeat(row.beat)}</td>
      <td>${row.measure + 1}</td>
      <td>${row.pass + 1}</td>
      <td>${midiName(row.key)}</td>
      <td class="${cls}">${offsetLabel(row.offset)}</td>
      <td>${row.midiPitch}</td>
      <td>${row.freq.toFixed(2)}</td>
      <td class="${row.effective ? "" : "ineffective"}">${row.effective ? "是" : "—"}</td>
    `;
    tr.addEventListener("click", () => setBeat(row.instanceBeat));
    tbody.append(tr);
  }
  renderTableHighlight();
}

function renderTableHighlight() {
  const rows = els.pitchTable.querySelectorAll("tbody tr");
  let last = null;
  for (const row of rows) {
    row.classList.remove("current");
    if (Number(row.dataset.beat) <= state.beat) last = row;
  }
  if (last) last.classList.add("current");
}

// ---- WebAudio ----

function audioContext() {
  if (!state.audio) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    state.audio = new Ctx();
  }
  if (state.audio.state === "suspended") state.audio.resume();
  return state.audio;
}

function tone(freq, when, duration, { gain = 0.16, type = "triangle" } = {}) {
  const ctx = audioContext();
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  amp.gain.setValueAtTime(0.0001, when);
  amp.gain.exponentialRampToValueAtTime(gain, when + 0.012);
  amp.gain.setValueAtTime(gain, when + Math.max(0.02, duration - 0.05));
  amp.gain.exponentialRampToValueAtTime(0.0001, when + duration);
  osc.connect(amp).connect(ctx.destination);
  osc.start(when);
  osc.stop(when + duration + 0.02);
}

function auditionCurrent(mode) {
  const ctx = audioContext();
  const now = nowState(state.board, state.beat);
  const declaration = now?.activeDeclaration || nearestDeclaration();
  if (!declaration) return;
  const t0 = ctx.currentTime + 0.05;
  const dur = 0.55;
  if (mode === "compare") {
    tone(declaration.beforeFreq, t0, dur);
    tone(declaration.afterFreq, t0 + dur + 0.08, dur);
  } else {
    tone(mode === "before" ? declaration.beforeFreq : declaration.afterFreq, t0, dur + 0.2);
  }
}

function nearestDeclaration() {
  let best = null;
  for (const step of state.board.declarations) {
    const distance = Math.abs(step.beat - state.beat);
    if (!best || distance < Math.abs(best.beat - state.beat)) best = step;
  }
  return best;
}

let rafHandle = null;
let playedUntil = 0;

function togglePlay() {
  if (state.playing) stopPlayback(false);
  else startPlayback();
}

function startPlayback() {
  audioContext();
  state.playing = true;
  els.play.textContent = "暂停";
  playedUntil = state.beat;
  state.audioStart = state.audio.currentTime;
  state.beatStart = state.beat;
  rafHandle = requestAnimationFrame(tickPlayback);
}

function restartFromCurrentBeat() {
  if (!state.playing) return;
  state.audioStart = state.audio.currentTime;
  state.beatStart = state.beat;
  playedUntil = state.beat;
}

function stopPlayback(move) {
  state.playing = false;
  els.play.textContent = "播放";
  if (rafHandle) cancelAnimationFrame(rafHandle);
  rafHandle = null;
  if (move && state.audio) {
    // Audible tones stop; the score itself is silent once transport stops.
  }
}

function tickPlayback() {
  if (!state.playing) return;
  const ctx = audioContext();
  const beatsPerSecond = state.tempo / 60;
  const elapsed = ctx.currentTime - state.audioStart;
  const beat = state.beatStart + elapsed * beatsPerSecond;
  if (beat >= state.board.durationBeats) {
    setBeat(state.board.durationBeats);
    stopPlayback(false);
    return;
  }

  if (beat > playedUntil) {
    const events = state.board.score.events.filter(
      (event) => event.instanceAbsBeat > playedUntil && event.instanceAbsBeat <= beat,
    );
    const scheduleLag = 0.03;
    for (const event of events) {
      const offsetSeconds = (event.instanceAbsBeat - beat) / beatsPerSecond;
      const when = ctx.currentTime + scheduleLag + Math.max(0, offsetSeconds);
      const duration = Math.max(0.06, (event.durationBeats / beatsPerSecond) * 0.92);
      tone(event.freq, when, duration, { gain: 0.14, type: "triangle" });
    }
    playedUntil = beat;
  }

  state.beat = beat;
  els.progress.value = String(beat);
  renderNow();
  renderTableHighlight();
  rafHandle = requestAnimationFrame(tickPlayback);
}

// ---- Streaming reader demo ----

const stream = { parser: null, cursor: 0, timer: null };

function renderStream() {
  if (stream.timer) {
    clearInterval(stream.timer);
    stream.timer = null;
  }
  stream.parser = new ScoreParser();
  stream.cursor = 0;
  updateStreamStatus("等待送入");
  els.streamFeed.textContent = "";
}

function streamStep(bytes) {
  if (!stream.parser) renderStream();
  const text = boardModule.text;
  const end = Math.min(text.length, stream.cursor + bytes);
  stream.parser.feed(text.slice(stream.cursor, end));
  stream.cursor = end;
  updateStreamStatus(`已送入 ${stream.cursor}/${text.length} 字节`);
  if (stream.cursor >= text.length) {
    const result = stream.parser.end();
    stream.parser = null;
    updateStreamStatus(`读取完成 · ${result.events.length} 条事件 · ${result.errors.length} 个错误`);
  }
  renderStreamStatus();
}

function updateStreamStatus(message) {
  els.streamStatus.textContent = message;
}

function renderStreamStatus() {
  const parser = stream.parser;
  els.eventCount.textContent = parser ? String(parser.events.length) : String(state.board.score.events.length);
  els.errorCount.textContent = parser ? String(parser.errors.length) : "0";
  if (parser) {
    const pending = parser.pendingToken;
    els.pendingToken.textContent = pending || "—";
    els.streamFeed.textContent = (boardModule.text.slice(0, stream.cursor) + (pending ? ` ⟨${pending}⟩` : ""))
      .slice(-400);
  } else {
    els.pendingToken.textContent = "—";
  }
}

function startStreamPlay() {
  renderStream();
  stream.timer = setInterval(() => {
    if (!stream.parser) {
      clearInterval(stream.timer);
      stream.timer = null;
      return;
    }
    streamStep(1);
    renderStreamStatus();
  }, 18);
}

// ---- helpers ----

function formatBeat(beat) {
  return Number.isInteger(beat) ? String(beat) : beat.toFixed(2);
}

function scopeLabel(scope) {
  return { all: "所有遍生效", first: "仅第一遍生效", last: "仅最后一遍生效", none: "不生效" }[scope] || scope;
}

function scopeClass(scope) {
  return { all: "raise", first: "restore", last: "restore" }[scope] || "";
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

boot().catch((error) => {
  document.body.innerHTML = `<main><h2>加载失败</h2><p class="muted">${escapeHtml(error.message)}</p></main>`;
});
