// Acceptance: 20 instruments of the same model. Six are detuned and each must
// receive its own card routed to its own serial number; retuning and retesting
// keep every before/after round on file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseScore } from "../src/engine.js";
import { createTuningSession, restoreSession, targetAtBeat } from "../src/tuning-cards.js";
import { synthesizeSample } from "../src/measure.js";

const SAMPLE_RATE = 48000;
const INSTRUMENT_COUNT = 20;
const DETUNED_SERIALS = [3, 7, 9, 12, 16, 19];

function buildScore() {
  // 20 measures, one instrument per measure, all the same model (key 60).
  const lines = ["tempo:120", "meter:4/4"];
  for (let i = 0; i < INSTRUMENT_COUNT; i++) lines.push("k60:1 |");
  return parseScore(lines.join("\n"));
}

const score = buildScore();
// Each measure is one beat long, so instrument i's target is read at beat i.
const beats = Array.from({ length: INSTRUMENT_COUNT }, (_, i) => i);

function makeSession() {
  let tick = 0;
  const session = createTuningSession(score, { clock: () => ++tick });
  for (let i = 0; i < INSTRUMENT_COUNT; i++) {
    session.issueCard({ instrumentId: `SN-${i}`, beat: beats[i] });
  }
  return session;
}

function detuneFor(serialIndex) {
  // Fixed, distinct offsets so a routed card carries an identifiable result.
  return [-18, 12, -9, 22, -14, 8][DETUNED_SERIALS.indexOf(serialIndex)];
}

test("issues exactly one card per instrument and never double-issues", () => {
  const session = makeSession();
  const cards = session.listCards();
  assert.equal(cards.length, INSTRUMENT_COUNT);
  assert.equal(new Set(cards.map((card) => card.cardId)).size, INSTRUMENT_COUNT);
  assert.equal(new Set(cards.map((card) => card.instrumentId)).size, INSTRUMENT_COUNT);

  for (let i = 0; i < INSTRUMENT_COUNT; i++) {
    assert.throws(
      () => session.issueCard({ instrumentId: `SN-${i}`, beat: beats[i] }),
      (error) => error.code === "card-already-exists",
    );
  }
});

test("every card target is read from the stream state at its beat", () => {
  const session = makeSession();
  for (let i = 0; i < INSTRUMENT_COUNT; i++) {
    const card = session.getCard(`SN-${i}`);
    const target = targetAtBeat(score, beats[i]);
    assert.deepEqual(card.target, target);
    assert.equal(card.target.key, 60);
    assert.equal(card.target.meterLabel, "4/4");
    assert.equal(card.target.targetFreq, score.events[i].freq);
  }
});

test("the six detuned instruments each land on their own card, never swapped", () => {
  const session = makeSession();
  for (let i = 0; i < INSTRUMENT_COUNT; i++) {
    const detuned = DETUNED_SERIALS.includes(i);
    const cents = detuned ? detuneFor(i) : 0;
    const card = session.getCard(`SN-${i}`);
    const round = session.recordTest(`SN-${i}`, {
      samples: synthesizeSample(card.target.targetFreq, SAMPLE_RATE, 0.4, { centsOffset: cents }),
      sampleRate: SAMPLE_RATE,
    });
    assert.equal(round.inTune, !detuned, `SN-${i} verdict`);
    assert.equal(round.kind, "test");
  }

  const outOfTune = session.outOfTuneCards();
  assert.deepEqual(
    outOfTune.map((card) => Number(card.instrumentId.slice(3))).sort((a, b) => a - b),
    [...DETUNED_SERIALS].sort((a, b) => a - b),
  );

  for (const serial of DETUNED_SERIALS) {
    const card = session.getCard(`SN-${serial}`);
    assert.equal(card.status, "needs-retune");
    const measuredCents = card.rounds[0].cents;
    assert.ok(Math.abs(measuredCents - detuneFor(serial)) < 1, `SN-${serial} must keep its own deviation`);
  }

  // In-tune instruments must not appear in the retune worklist.
  const worklistIds = new Set(outOfTune.map((card) => card.instrumentId));
  for (let i = 0; i < INSTRUMENT_COUNT; i++) {
    if (!DETUNED_SERIALS.includes(i)) assert.equal(worklistIds.has(`SN-${i}`), false);
  }
});

test("send-back, retest and archive retain the full before/after comparison", () => {
  const session = makeSession();
  for (const serial of DETUNED_SERIALS) {
    const card0 = session.getCard(`SN-${serial}`);
    session.recordTest(`SN-${serial}`, {
      samples: synthesizeSample(card0.target.targetFreq, SAMPLE_RATE, 0.4, { centsOffset: detuneFor(serial) }),
      sampleRate: SAMPLE_RATE,
      note: "initial inspection",
    });
    const sent = session.sendBackForRetune(`SN-${serial}`, "adjust bridge pin");
    assert.equal(sent.status, "retuning");
    assert.equal(sent.retuneNote, "adjust bridge pin");
    assert.ok(sent.sentBackAt > sent.issuedAt);

    const retest = session.recordRetest(`SN-${serial}`, {
      samples: synthesizeSample(card0.target.targetFreq, SAMPLE_RATE, 0.4, { centsOffset: 0 }),
      sampleRate: SAMPLE_RATE,
      note: "after adjustment",
    });
    assert.equal(retest.kind, "retest");
    assert.equal(retest.inTune, true);

    const comparison = session.roundComparison(`SN-${serial}`);
    assert.equal(comparison.rounds.length, 2);
    assert.equal(comparison.changes.length, 1);
    const change = comparison.changes[0];
    assert.equal(change.fromRound, 1);
    assert.equal(change.toRound, 2);
    assert.equal(change.fromInTune, false);
    assert.equal(change.toInTune, true);
    assert.ok(Math.abs(change.centsImprovement - detuneFor(serial)) < 1);

    const archived = session.archive(`SN-${serial}`);
    assert.equal(archived.status, "archived");
    assert.ok(archived.archivedAt >= archived.sentBackAt);
    assert.equal(archived.rounds[0].note, "initial inspection");
    assert.equal(archived.rounds[1].note, "after adjustment");
  }
  assert.equal(session.outOfTuneCards().length, 0);
});

test("cannot send an in-tune instrument back for retuning", () => {
  const session = makeSession();
  const card = session.getCard("SN-0");
  session.recordTest("SN-0", {
    samples: synthesizeSample(card.target.targetFreq, SAMPLE_RATE, 0.4),
    sampleRate: SAMPLE_RATE,
  });
  assert.throws(() => session.sendBackForRetune("SN-0"), (error) => error.code === "already-in-tune");
});

test("archived JSON restores every card and both rounds identically", () => {
  const session = makeSession();
  for (const serial of DETUNED_SERIALS) {
    const card = session.getCard(`SN-${serial}`);
    session.recordTest(`SN-${serial}`, {
      samples: synthesizeSample(card.target.targetFreq, SAMPLE_RATE, 0.4, { centsOffset: detuneFor(serial) }),
      sampleRate: SAMPLE_RATE,
    });
    session.sendBackForRetune(`SN-${serial}`);
    session.recordRetest(`SN-${serial}`, {
      samples: synthesizeSample(card.target.targetFreq, SAMPLE_RATE, 0.4),
      sampleRate: SAMPLE_RATE,
    });
    session.archive(`SN-${serial}`);
  }
  const json = session.toJSON();
  const restored = restoreSession(score, json);
  assert.deepEqual(restored.toJSON(), json);
  for (const serial of DETUNED_SERIALS) {
    const card = restored.getCard(`SN-${serial}`);
    assert.equal(card.status, "archived");
    assert.equal(card.rounds.length, 2);
    assert.equal(card.rounds[0].kind, "test");
    assert.equal(card.rounds[1].kind, "retest");
  }
});

test("a failed measurement never overwrites the card history", () => {
  const session = makeSession();
  const card = session.getCard("SN-0");
  const good = session.recordTest("SN-0", {
    samples: synthesizeSample(card.target.targetFreq, SAMPLE_RATE, 0.4, { centsOffset: 30 }),
    sampleRate: SAMPLE_RATE,
  });
  assert.equal(good.roundNo, 1);
  assert.throws(
    () => session.recordTest("SN-0", { samples: new Float64Array(3), sampleRate: SAMPLE_RATE }),
    (error) => error.code === "sample-too-short",
  );
  assert.equal(session.getCard("SN-0").rounds.length, 1);
});
