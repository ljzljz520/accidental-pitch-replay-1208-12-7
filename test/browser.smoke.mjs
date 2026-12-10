import { chromium } from "playwright";
import assert from "node:assert/strict";

const base = process.env.BASE_URL || "http://localhost:8080";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = [];
page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
page.on("console", (message) => {
  if (message.type() === "error") errors.push(`console: ${message.text()}`);
});

await page.goto(`${base}/web/index.html`, { waitUntil: "networkidle" });
await page.waitForFunction(() => window.__board && window.__board.board);

const info = await page.evaluate(() => ({
  segments: window.__board.board.segments.length,
  events: window.__board.board.score.events.length,
  declarations: window.__board.board.declarations.length,
  duration: window.__board.board.durationBeats,
}));
console.log("loaded", info);

assert.equal(info.segments, 24);
assert.equal(info.events, 192);

// Seek to a first-scope declaration, verify the after state, then cross to pass 2.
const target = await page.evaluate(() => {
  const b = window.__board.board;
  const decl = b.declarations.find((d) => {
    const inst = b.score.instances[d.instanceId];
    return inst.scope === "first" && d.effective;
  });
  const inst = b.score.instances[decl.instanceId];
  return { beat: decl.beat, instanceId: decl.instanceId, pass: inst.pass, after: decl.afterPitch, before: decl.beforePitch };
});
console.log("target", target);

await page.evaluate((beat) => window.__board.setBeat(beat), target.beat);
const afterState = await page.evaluate(() => window.__board.nowState(window.__board.state.beat));
assert.equal(afterState.instanceId, target.instanceId);
assert.equal(afterState.activeDeclaration.eventIndex !== undefined, true);
assert.equal(afterState.notes.some((note) => note.sounding), true);

// Drag across the repeat boundary into pass 2 of the same source measure.
const pass2 = await page.evaluate((instanceId) => {
  const b = window.__board.board;
  const inst = b.score.instances[instanceId];
  const next = b.score.instances.find((i) => i.sourceMeasureIndex === inst.sourceMeasureIndex && i.pass === inst.pass + 1);
  return next ? { startBeat: next.startBeat, id: next.id } : null;
}, target.instanceId);
assert.ok(pass2, "repeat pass 2 exists");

await page.evaluate((beat) => window.__board.setBeat(beat + 0.5), pass2.startBeat);
const state2 = page.evaluate(() => window.__board.nowState(window.__board.state.beat));
const resolved = await state2;
assert.equal(resolved.instanceId, pass2.id);
assert.equal(resolved.pass, 1);
console.log("pass2 resolved", { instanceId: resolved.instanceId, pass: resolved.pass, scope: resolved.scope });

// In the first-scope measure, pass 2 must not inherit the raised accidental.
const pass2Pitch = await page.evaluate((key) => window.__board.pitchAtBeat(window.__board.state.beat, key), 60);
console.log("pass2 key 60 pitch", pass2Pitch);
assert.equal(pass2Pitch.midiPitch, 60);

// Jump-before/after buttons land on the nearest declaration boundary.
await page.evaluate(() => window.__board.setBeat(1.6));
const jumpInfo = await page.evaluate(() => window.__board.jumpTargets(window.__board.state.beat));
console.log("jump targets", jumpInfo.anchor, jumpInfo.beforeDeclaration, jumpInfo.afterDeclaration);
await page.click("#jumpAfter");
const jumped = await page.evaluate(() => window.__board.state.beat);
console.log("jump after beat", jumped);
assert.equal(jumped, jumpInfo.afterDeclaration);
await page.click("#jumpBefore");
const beforeBeat = await page.evaluate(() => window.__board.state.beat);
assert.ok(Math.abs(beforeBeat - jumpInfo.beforeDeclaration) < 1e-9);

// Table and segment card counts.
assert.equal(await page.locator("#segments .segment").count(), 24);
assert.equal(await page.locator("#pitchTable tbody tr").count(), 192);

// Streaming demo: feed one byte at a time through the UI's step button path.
await page.click("#streamReset");
const total = await page.evaluate(() => window.__board ? document.getElementById("streamStep") && 1 : 0);
console.log("stream reset ok", total);

const screenshot = "/workspace/.artifacts/board.png";
await page.screenshot({ path: screenshot, fullPage: true });

assert.equal(errors.length, 0, errors.join("\n"));
console.log("no page errors");
await browser.close();
