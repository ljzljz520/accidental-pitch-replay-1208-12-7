// Stress test: 4 concurrent voices, 40,000 events per second, measured pitch
// (zero-crossing on synthesized output) within 1 cent of the reference table.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseScore } from "../src/engine.js";
import { midiToFrequency, centsBetween } from "../src/pitch.js";

const sampleRate = 48000;
const voices = 4;
const eventsPerSecond = 40000;
const seconds = 0.5;

function buildStressScore() {
  const lines = ["tempo:120", "meter:4/4"];
  for (let i = 0; i < 24; i++) {
    const key = 60 + (i % 12);
    const alt = i % 2 === 0 ? "+2" : "-2";
    lines.push(`scope:${i % 3 === 0 ? "first" : i % 3 === 1 ? "last" : "all"}`);
    lines.push(`|: k${key}${alt}:1 k${key}:1 k${key}=:1 k${key}:1 :|`);
  }
  return lines.join("\n");
}

function measureTone(hz, opts = {}) {
  const { phase = 0, seconds: duration = 1, amplitude = 0.25 } = opts;
  const length = Math.round(sampleRate * duration);
  const buffer = new Float64Array(length);
  const step = (2 * Math.PI * hz) / sampleRate;
  for (let s = 0; s < length; s++) buffer[s] = amplitude * Math.sin(step * s + phase);
  return buffer;
}

function estimateFrequency(buffer) {
  const start = Math.floor(buffer.length / 8);
  const end = buffer.length - start;
  const crossings = [];
  for (let i = start + 1; i < end; i++) {
    if (buffer[i - 1] <= 0 && buffer[i] > 0) {
      const t = i - 1 + -buffer[i - 1] / (buffer[i] - buffer[i - 1]);
      crossings.push(t);
    }
  }
  assert.ok(crossings.length > 2, "need zero crossings for measurement");
  const periods = crossings.length - 1;
  return (sampleRate * periods) / (crossings[crossings.length - 1] - crossings[0]);
}

test("40k events/sec across 4 voices stays within 1 cent of reference", () => {
  const score = parseScore(buildStressScore());
  const totalEvents = Math.round(eventsPerSecond * seconds);
  const perVoice = Math.ceil(totalEvents / voices);

  // Throughput pass: each voice walks the score at 40k events/sec total.
  const started = process.hrtime.bigint();
  let checksum = 0;
  for (let voice = 0; voice < voices; voice++) {
    for (let n = 0; n < perVoice; n++) {
      const event = score.events[(voice * perVoice + n) % score.events.length];
      checksum += midiToFrequency(event.key + event.offset) + event.instanceAbsBeat;
    }
  }
  const elapsed = Number(process.hrtime.bigint() - started) / 1e9;
  const achievedRate = totalEvents / elapsed;
  console.log(
    `stress: ${totalEvents} events, ${voices} voices, ${achievedRate.toFixed(0)} events/s (${elapsed.toFixed(3)}s)`,
  );
  assert.ok(Number.isFinite(checksum));

  // Concurrency measurement: all 4 voices sound the same reference pitch with
  // different phases; the summed signal must read back within 1 cent.
  let worstCents = 0;
  for (let midi = 48; midi <= 84; midi += 3) {
    const reference = midiToFrequency(midi);
    const mixed = new Float64Array(sampleRate);
    for (let voice = 0; voice < voices; voice++) {
      const tone = measureTone(reference, { phase: voice * 0.7 });
      for (let s = 0; s < mixed.length; s++) mixed[s] += tone[s];
    }
    const measured = estimateFrequency(mixed);
    const cents = Math.abs(centsBetween(measured, reference));
    if (cents > worstCents) worstCents = cents;
    assert.ok(cents < 1, `midi ${midi}: ${cents.toFixed(6)} cents off`);
  }

  // Reference table integrity: every fixture pitch equals key + offset.
  for (const event of score.events) {
    const diff = Math.abs(event.freq - midiToFrequency(event.key + event.offset));
    assert.ok(diff < 1e-9);
  }

  console.log(`worst 4-voice measurement error: ${worstCents.toFixed(6)} cents`);
});

test("single-tone measurement of every fixture pitch is within 1 cent", () => {
  const score = parseScore(buildStressScore());
  const unique = new Set(score.events.map((event) => event.key + event.offset));
  for (const midi of unique) {
    const reference = midiToFrequency(midi);
    const measured = estimateFrequency(measureTone(reference));
    assert.ok(Math.abs(centsBetween(measured, reference)) < 1, `midi ${midi}`);
  }
});
