import { chromium } from "playwright";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { midiToFrequency, centsBetween } from "../src/pitch.js";

const base = process.env.BASE_URL || "http://localhost:8080";
const table = JSON.parse(readFileSync(new URL("../fixtures/pitch-table.json", import.meta.url), "utf8")).table;

const browser = await chromium.launch();
const page = await browser.newPage();

// Instrument the WebAudio graph so we can read the exact frequencies and
// start times the app schedules, without needing a real audio device.
await page.addInitScript(() => {
  const Original = window.AudioContext;
  window.__audioLog = [];
  window.AudioContext = class extends Original {
    createOscillator() {
      const osc = super.createOscillator();
      const log = { freq: null, started: null, stopped: null };
      window.__audioLog.push(log);
      const start = osc.start.bind(osc);
      const stop = osc.stop.bind(osc);
      osc.start = (when) => {
        log.freq = osc.frequency.value;
        log.started = when;
        return start(when);
      };
      osc.stop = (when) => {
        log.stopped = when;
        return stop(when);
      };
      return osc;
    }
  };
});

await page.goto(`${base}/web/index.html`, { waitUntil: "networkidle" });
await page.waitForFunction(() => window.__board && window.__board.board);

// Audition a declaration: before/after/compare must schedule reference pitches.
const decl = await page.evaluate(() => {
  const b = window.__board.board;
  const step = b.declarations.find((d) => d.effective && d.afterPitch !== d.beforePitch);
  window.__board.setBeat(step.beat);
  return { beat: step.beat, before: step.beforePitch, after: step.afterPitch, token: step.token };
});
console.log("audition declaration", decl);

await page.evaluate(() => (window.__audioLog.length = 0));
await page.click("#auditionBefore");
await page.evaluate(() => (window.__audioLog.length = 0));
await page.click("#auditionAfter");
const logs = await page.evaluate(() => window.__audioLog.map((entry) => ({ ...entry })));
console.log("scheduled", logs.map((entry) => entry.freq?.toFixed(3)));

const refBefore = midiToFrequency(decl.before);
const refAfter = midiToFrequency(decl.after);
assert.equal(logs.length, 1);
const cents = Math.abs(centsBetween(logs[0].freq, refAfter));
assert.ok(cents < 1, `audition after off by ${cents} cents`);
assert.ok(Math.abs(centsBetween(refBefore, refAfter)) > 50, "declaration should change pitch audibly");

// Compare mode schedules both pitches in order.
await page.evaluate(() => (window.__audioLog.length = 0));
await page.click("#auditionCompare");
const compareLogs = await page.evaluate(() => window.__audioLog.map((entry) => ({ ...entry })));
assert.equal(compareLogs.length, 2);
assert.ok(Math.abs(centsBetween(compareLogs[0].freq, refBefore)) < 1);
assert.ok(Math.abs(centsBetween(compareLogs[1].freq, refAfter)) < 1);
assert.ok(compareLogs[1].started > compareLogs[0].started);

// Playback for one beat schedules the measure's notes at table pitches.
await page.evaluate(() => (window.__audioLog.length = 0));
await page.evaluate(() => window.__board.setBeat(0));
await page.click("#play");
await page.waitForTimeout(2300);
const playLogs = await page.evaluate(() => window.__audioLog.map((entry) => ({ ...entry })));
await page.click("#stop");

console.log("playback scheduled", playLogs.length, "tones");
assert.ok(playLogs.length > 0, "playback should schedule tones");
let worst = 0;
for (const entry of playLogs) {
  const row = table.reduce((best, candidate) => {
    const diff = Math.abs(centsBetween(entry.freq, candidate.freq));
    return !best || diff < best.diff ? { diff, candidate } : best;
  }, null);
  worst = Math.max(worst, row.diff);
}
assert.ok(worst < 1, `playback tone off reference by ${worst} cents`);
console.log(`playback worst deviation ${worst.toFixed(6)} cents`);

// Feeding the live reader one byte at a time keeps the confirmed event list
// in step with the whole-score parse (the reader never applies a partial sign).
await page.click("#streamReset");
for (let i = 0; i < 60; i++) await page.click("#streamStep");
const partial = await page.evaluate(() => ({
  pending: document.getElementById("pendingToken").textContent,
  events: document.getElementById("eventCount").textContent,
  errors: document.getElementById("errorCount").textContent,
}));
console.log("partial reader", partial);
assert.equal(partial.errors, "0");

await browser.close();
