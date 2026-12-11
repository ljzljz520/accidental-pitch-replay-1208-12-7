// Tuning-card panel: issues one card per instrument from the parsed accidental
// stream, simulates the recorded sample, sends out-of-tune instruments back for
// retuning, and keeps every before/after round on the card. Pure logic lives in
// src/tuning-cards.js and src/measure.js so node tests cover the same code path.
import { parseScore } from "../src/engine.js";
import { createTuningSession } from "../src/tuning-cards.js";
import { synthesizeSample } from "../src/measure.js";
import { midiName, formatFreq } from "./board.js";

const SAMPLE_RATE = 48000;
const INSTRUMENT_COUNT = 20;
const DETUNED_SERIALS = [3, 7, 9, 12, 16, 19];
const DETUNE_CENTS = [-18, 12, -9, 22, -14, 8];

const STATUS_LABEL = {
  issued: "待测试",
  "needs-retune": "需重调",
  retuning: "返修中",
  passed: "已达标",
  archived: "已归档",
};

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export async function initTuningPanel() {
  const text = await fetch("../fixtures/score-tuning.txt").then((res) => {
    if (!res.ok) throw new Error(`tuning score fetch failed: ${res.status}`);
    return res.text();
  });
  const board = { score: parseScore(text) };
  const root = document.getElementById("tuningPanel");
  const els = {
    issue: root.querySelector("#tcIssue"),
    testAll: root.querySelector("#tcTestAll"),
    retune: root.querySelector("#tcRetune"),
    retest: root.querySelector("#tcRetest"),
    archive: root.querySelector("#tcArchive"),
    export: root.querySelector("#tcExport"),
    summary: root.querySelector("#tcSummary"),
    list: root.querySelector("#tcList"),
    output: root.querySelector("#tcOutput"),
  };

  let session = null;

  function detuneFor(serialIndex) {
    const position = DETUNED_SERIALS.indexOf(serialIndex);
    return position === -1 ? 0 : DETUNE_CENTS[position];
  }

  // The rehearsal section has one instrument per performance beat; each card
  // reads its target from the stream state at that beat.
  function beats() {
    return board.score.events.slice(0, INSTRUMENT_COUNT).map((event) => event.instanceAbsBeat);
  }

  function measure(card, centsOffset) {
    const samples = synthesizeSample(card.target.targetFreq, SAMPLE_RATE, 0.4, { centsOffset });
    return { samples, sampleRate: SAMPLE_RATE };
  }

  function issueAll() {
    session = createTuningSession(board.score);
    beats().forEach((beat, index) => session.issueCard({ instrumentId: `SN-${index}`, beat }));
    render();
  }

  function testAll() {
    if (!session) issueAll();
    for (const card of session.listCards()) {
      if (card.rounds.length > 0) continue;
      const serial = Number(card.instrumentId.slice(3));
      session.recordTest(card.instrumentId, measure(card, detuneFor(serial)));
    }
    render();
  }

  function retuneOutstanding() {
    for (const card of session.outOfTuneCards()) {
      session.sendBackForRetune(card.instrumentId, "按首轮偏差调整");
    }
    render();
  }

  function retestOutstanding() {
    for (const card of session.listCards()) {
      if (card.status !== "retuning") continue;
      session.recordRetest(card.instrumentId, measure(card, 0));
    }
    render();
  }

  function archivePassed() {
    for (const card of session.listCards()) {
      if (card.status === "passed") session.archive(card.instrumentId);
    }
    render();
  }

  function exportArchive() {
    if (!session) return;
    els.output.textContent = JSON.stringify(session.toJSON(), null, 2);
  }

  function render() {
    const cards = session ? session.listCards() : [];
    const counts = cards.reduce((acc, card) => {
      acc[card.status] = (acc[card.status] || 0) + 1;
      return acc;
    }, {});
    els.summary.textContent = cards.length
      ? `共 ${cards.length} 张 · 待测试 ${counts.issued || 0} · 需重调 ${(counts["needs-retune"] || 0) + (counts.retuning || 0)} · 已达标 ${counts.passed || 0} · 已归档 ${counts.archived || 0}`
      : "尚未出单";

    els.list.innerHTML = "";
    for (const card of cards) {
      const row = document.createElement("div");
      row.className = `tc-card status-${card.status}`;
      const target = card.target;
      const last = card.rounds[card.rounds.length - 1];
      const first = card.rounds[0];
      row.innerHTML = `
        <div class="tc-head">
          <span class="tc-id">${escapeHtml(card.cardId)}</span>
          <span class="tc-serial">${escapeHtml(card.instrumentId)}</span>
          <span class="tc-status">${STATUS_LABEL[card.status]}</span>
        </div>
        <div class="tc-target">目标 ${midiName(target.midiPitch)} · ${formatFreq(target.targetFreq)}
          · 拍号 ${escapeHtml(target.meterLabel)} · 第 ${target.pass + 1}/${target.passCount} 遍 · token ${escapeHtml(target.token)}</div>
        <div class="tc-rounds">
          ${card.rounds
            .map(
              (round) => `<span class="tc-round ${round.inTune ? "ok" : "bad"}">
                ${round.kind === "test" ? "初测" : "复测"}#${round.roundNo}
                ${round.cents >= 0 ? "+" : ""}${round.cents.toFixed(1)} 音分
                ${round.inTune ? "达标" : "走音"}</span>`,
            )
            .join("") || '<span class="muted">无测试记录</span>'}
        </div>
        ${first && last && card.rounds.length > 1 ? `<div class="tc-delta">前后对比：${first.cents.toFixed(1)} → ${last.cents.toFixed(1)} 音分（改善 ${(first.cents - last.cents).toFixed(1)}）</div>` : ""}
      `;
      els.list.append(row);
    }
  }

  els.issue.addEventListener("click", issueAll);
  els.testAll.addEventListener("click", testAll);
  els.retune.addEventListener("click", retuneOutstanding);
  els.retest.addEventListener("click", retestOutstanding);
  els.archive.addEventListener("click", archivePassed);
  els.export.addEventListener("click", exportArchive);

  return {
    issueAll,
    testAll,
    retuneOutstanding,
    retestOutstanding,
    archivePassed,
    exportArchive,
    get session() {
      return session;
    },
  };
}
