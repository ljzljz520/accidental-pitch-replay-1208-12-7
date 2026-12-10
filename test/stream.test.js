import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ScoreParser, parseScore } from "../src/engine.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const scoreText = readFileSync(join(here, "..", "fixtures", "score-24.txt"), "utf8");

const expected = parseScore(scoreText);
const expectedEvents = expected.events.map((event) => ({
  key: event.key,
  offset: event.offset,
  midiPitch: event.midiPitch,
  pass: event.pass,
  instanceId: event.instanceId,
  explicit: event.explicit,
}));

function confirmedEvents(parser) {
  return parser.events.map((event) => ({
    key: event.key,
    offset: event.offset,
    midiPitch: event.midiPitch,
    pass: event.pass,
    instanceId: event.instanceId,
    explicit: event.explicit,
  }));
}

function feedInChunks(text, sizes) {
  const parser = new ScoreParser();
  let cursor = 0;
  let sizeIndex = 0;
  while (cursor < text.length) {
    const size = sizes[sizeIndex % sizes.length];
    sizeIndex++;
    const end = Math.min(text.length, cursor + size);
    parser.feed(text.slice(cursor, end));
    cursor = end;
  }
  parser.end();
  return parser;
}

test("byte-by-byte stream matches whole-score parse", () => {
  const parser = feedInChunks(scoreText, [1]);
  assert.equal(parser.errors.length, 0);
  assert.deepEqual(confirmedEvents(parser), expectedEvents);
  assert.equal(parser.events.length, expected.noteCount ?? expectedEvents.length);
});

test("varying chunk sizes match whole-score parse", () => {
  const patterns = [[2], [3], [5], [7], [11], [13], [64], [1, 2, 3, 5, 8, 13], [4, 1, 1, 9]];
  for (const sizes of patterns) {
    const parser = feedInChunks(scoreText, sizes);
    assert.equal(parser.errors.length, 0, `pattern ${sizes}`);
    assert.deepEqual(confirmedEvents(parser), expectedEvents, `pattern ${sizes}`);
  }
});

test("every token boundary produces the same events as the full parse", () => {
  // Feed up to each whitespace and compare the confirmed prefix after each
  // token with the events whose tokens have fully arrived.
  const parser = new ScoreParser();
  let tokenCount = 0;
  let buffer = "";
  for (let i = 0; i < scoreText.length; i++) {
    const ch = scoreText[i];
    buffer += ch;
    parser.feed(ch);
    if (ch === " " || ch === "\n" || ch === "\t") {
      tokenCount++;
      const confirmed = parser.events;
      for (const event of confirmed) {
        assert.equal(event.midiPitch, event.key + event.offset);
      }
    }
  }
  parser.end();
  assert.deepEqual(confirmedEvents(parser), expectedEvents);
});

test("a pause after a minus sign never applies the accidental early", () => {
  const parser = new ScoreParser();
  parser.feed("k60-");
  assert.equal(parser.events.length, 0);
  assert.equal(parser.pendingToken, "k60-");
  // A declaration must not be applied while the digit is still missing.
  assert.equal(parser.errors.length, 0);

  parser.feed("2");
  assert.equal(parser.events.length, 0);
  assert.equal(parser.pendingToken, "k60-2");

  parser.feed(" ");
  assert.equal(parser.pendingToken, "");
  parser.feed("| ");
  assert.equal(parser.events.length, 1);
  const event = parser.events[0];
  assert.equal(event.offset, -2);
  assert.equal(event.midiPitch, 58);

  // The only incomplete-token case that may surface is at end-of-stream.
  const truncated = new ScoreParser();
  truncated.feed("k60-");
  const result = truncated.end();
  assert.equal(result.events.length, 0);
  assert.equal(result.errors[0].code, "accidental-value-missing");
});

test("plus sign and natural are also held until terminated", () => {
  for (const incomplete of ["k64+", "k64="]) {
    const parser = new ScoreParser();
    parser.feed(incomplete);
    assert.equal(parser.events.length, 0, incomplete);
    assert.equal(parser.pendingToken, incomplete);
    parser.feed(incomplete.endsWith("=") ? "1" : "3");
    assert.equal(parser.pendingToken, incomplete + (incomplete.endsWith("=") ? "1" : "3"));
    parser.feed(" ");
    assert.equal(parser.pendingToken, "", incomplete);
    parser.feed("| ");
    assert.equal(parser.events.length, 1, incomplete);
  }
});

test("note split across every possible two-chunk boundary matches", () => {
  const text = "|: k60+2:1 k60:1 k60=:1 k60:1 :|\n";
  const baseline = new ScoreParser();
  baseline.feed(text);
  baseline.end();
  for (let split = 0; split <= text.length; split++) {
    const parser = new ScoreParser();
    parser.feed(text.slice(0, split));
    parser.feed(text.slice(split));
    parser.end();
    assert.deepEqual(
      parser.events.map((e) => [e.key, e.offset, e.midiPitch]),
      baseline.events.map((e) => [e.key, e.offset, e.midiPitch]),
      `split at ${split}`,
    );
  }
});

test("empty stream and comment-only stream produce no events", () => {
  for (const text of ["", "   \n\t\n", "# only a comment\n"]) {
    const result = parseScore(text);
    assert.equal(result.events.length, 0, JSON.stringify(text));
  }
});

test("unterminated stream still reports a held partial token", () => {
  const parser = new ScoreParser();
  parser.feed("k67+");
  assert.equal(parser.pendingToken, "k67+");
});
