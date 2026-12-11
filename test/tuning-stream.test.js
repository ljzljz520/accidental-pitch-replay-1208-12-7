// Transport cut tests. The feed may switch from byte-by-byte frames to burst
// packets at any moment, including mid-accidental and mid-note. While bytes are
// missing no card target may move; once the gap is filled every card's pitch
// and meter must equal a one-shot decode of the whole section.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ScoreParser, parseScore } from "../src/engine.js";
import { createTuningSession, targetAtBeat } from "../src/tuning-cards.js";
function buildMixedScore() {
  return [
    "tempo:120",
    "meter:3/4",
    "|: k60+2:1 k60:1 k60=:1 :|",
    "meter:6/8",
    "scope:first",
    "|: k62-1:1 k62:1 k62=:1 :|",
    "meter:4/4",
    "k64+1:1 k64:1 |",
  ].join("\n");
}

const scoreText = buildMixedScore();
const baseline = parseScore(scoreText);
// One card per sounding event, addressed by its performance beat.
const beats = baseline.events.map((event) => event.instanceAbsBeat);

function feedInChunks(text, sizes) {
  const parser = new ScoreParser();
  let cursor = 0;
  let index = 0;
  while (cursor < text.length) {
    const size = sizes[index % sizes.length];
    index++;
    const end = Math.min(text.length, cursor + size);
    parser.feed(text.slice(cursor, end));
    cursor = end;
  }
  return parser.end();
}

function cardTargets(score) {
  const session = createTuningSession(score, { clock: () => 0 });
  return beats.map((beat, i) => session.issueCard({ instrumentId: `INST-${i}`, beat }).target);
}

const expectedTargets = cardTargets(baseline);

test("byte-mode to burst-mode switch at every chunk pattern yields identical cards", () => {
  const patterns = [
    [1],
    [1, 1, 1, 64],
    [64, 1],
    [1, 2, 3, 5, 8, 13, 64],
    [7],
    [13, 1, 1, 200],
  ];
  for (const sizes of patterns) {
    const score = feedInChunks(scoreText, sizes);
    assert.equal(score.errors.length, 0, `pattern ${sizes} should not error`);
    assert.deepEqual(cardTargets(score), expectedTargets, `pattern ${sizes}`);
  }
});

test("a cut inside an accidental never changes a card until the bytes arrive", () => {
  const token = "k60+2";
  const cut = scoreText.indexOf(token) + token.length - 1; // cut between '+' and '2'
  const parser = new ScoreParser();
  parser.feed(scoreText.slice(0, cut));
  assert.equal(parser.pendingToken, "k60+");

  // Only fully confirmed events may be addressed, and they already match the
  // one-shot decode; the cut declaration has not moved any card.
  const confirmedBeats = parser.events.map((event) => event.instanceAbsBeat);
  for (const beat of confirmedBeats) {
    const target = targetAtBeat(
      { events: parser.events, instances: parser.instances },
      beat,
    );
    const expected = expectedTargets.find((candidate) => candidate.beat === target.beat);
    assert.deepEqual(target, expected);
  }
  assert.ok(parser.events.length < baseline.events.length);

  // Complete the stream; the previously cut declaration resolves exactly.
  parser.feed(scoreText.slice(cut));
  const completed = parser.end();
  assert.equal(completed.errors.length, 0);
  assert.deepEqual(cardTargets(completed), expectedTargets);
});

test("every possible two-chunk boundary keeps pitch and meter identical", () => {
  for (let split = 0; split <= scoreText.length; split++) {
    const parser = new ScoreParser();
    parser.feed(scoreText.slice(0, split));
    parser.feed(scoreText.slice(split));
    const score = parser.end();
    assert.equal(score.errors.length, 0, `split ${split}`);
    const targets = cardTargets(score);
    assert.deepEqual(
      targets.map((target) => [target.midiPitch, target.meterLabel, target.offset, target.pass, target.scope]),
      expectedTargets.map((target) => [target.midiPitch, target.meterLabel, target.offset, target.pass, target.scope]),
      `split ${split}`,
    );
  }
});

test("burst frames that swallow whole repeat blocks still match the one-shot decode", () => {
  // First frame byte mode, then one giant burst for the remainder.
  for (let burstStart = 0; burstStart < 40; burstStart++) {
    const parser = new ScoreParser();
    parser.feed(scoreText.slice(0, burstStart));
    parser.feed(scoreText.slice(burstStart));
    const score = parser.end();
    assert.deepEqual(cardTargets(score), expectedTargets, `burst at ${burstStart}`);
  }
});

test("held partial accidental at end-of-stream errors instead of guessing a pitch", () => {
  const parser = new ScoreParser();
  parser.feed("meter:4/4 k60-");
  const result = parser.end();
  assert.equal(result.events.length, 0);
  assert.equal(result.errors[0].code, "accidental-value-missing");
});

test("cards carry the meter label in force at their own beat", () => {
  const labels = expectedTargets.map((target) => target.meterLabel);
  assert.ok(labels.includes("3/4"));
  assert.ok(labels.includes("6/8"));
  assert.ok(labels.includes("4/4"));
  const meter68 = expectedTargets.find((target) => target.meterLabel === "6/8");
  assert.equal(meter68.key, 62);
});
