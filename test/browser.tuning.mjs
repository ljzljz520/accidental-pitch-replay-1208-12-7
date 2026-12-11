import { chromium } from "playwright";
import assert from "node:assert/strict";

const base = process.env.BASE_URL || "http://localhost:8080";
const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
page.on("console", (message) => {
  if (message.type() === "error") errors.push(`console: ${message.text()}`);
});

await page.goto(`${base}/web/index.html`, { waitUntil: "networkidle" });
await page.waitForFunction(() => window.__tuning && window.__tuning.session === null);

await page.click("#tcIssue");
const issued = await page.evaluate(() => window.__tuning.session.listCards());
assert.equal(issued.length, 20);
assert.equal(new Set(issued.map((card) => card.cardId)).size, 20);

await page.click("#tcTestAll");
const afterTest = await page.evaluate(() => {
  const session = window.__tuning.session;
  return {
    out: session.outOfTuneCards().map((card) => card.instrumentId),
    summary: document.getElementById("tcSummary").textContent,
  };
});
assert.deepEqual(afterTest.out, ["SN-12", "SN-16", "SN-19", "SN-3", "SN-7", "SN-9"].sort());
assert.match(afterTest.summary, /需重调 6/);

// Each detuned card keeps its own measured deviation; cards are not swapped.
const deviations = await page.evaluate(() =>
  window.__tuning.session.listCards()
    .filter((card) => !card.rounds[0].inTune)
    .map((card) => [card.instrumentId, Math.round(card.rounds[0].cents)]),
);
const bySerial = Object.fromEntries(deviations);
assert.equal(bySerial["SN-3"], -18);
assert.equal(bySerial["SN-7"], 12);
assert.equal(bySerial["SN-9"], -9);
assert.equal(bySerial["SN-12"], 22);
assert.equal(bySerial["SN-16"], -14);
assert.equal(bySerial["SN-19"], 8);

await page.click("#tcRetune");
await page.click("#tcRetest");
const retested = await page.evaluate(() =>
  window.__tuning.session
    .listCards()
    .filter((card) => card.rounds.length === 2)
    .map((card) => ({ id: card.instrumentId, status: card.status, kinds: card.rounds.map((r) => r.kind) })),
);
assert.equal(retested.length, 6);
for (const card of retested) {
  assert.equal(card.status, "passed");
  assert.deepEqual(card.kinds, ["test", "retest"]);
}

await page.click("#tcArchive");
await page.click("#tcExport");
const archive = await page.evaluate(() => JSON.parse(document.getElementById("tcOutput").textContent));
assert.equal(archive.cards.length, 20);
const archived = archive.cards.filter((card) => card.status === "archived");
assert.equal(archived.length, 6);
for (const card of archived) assert.equal(card.rounds.length, 2);

assert.equal(errors.length, 0, errors.join("\n"));
await browser.close();
console.log("tuning panel ok: 20 cards, 6 retuned, archived with both rounds");
