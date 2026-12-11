// Two-core concurrent listening over 8 audio channels. The pool starts two
// persistent worker threads (startup is excluded from the timing), and the
// measured span is from handing the buffers over to the visible deviation
// verdict coming back. P95 must stay under 130 ms.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PitchWorkerPool, percentile } from "../src/pitch-worker-pool.js";
import { synthesizeSample } from "../src/measure.js";
import { midiToFrequency } from "../src/pitch.js";

const SAMPLE_RATE = 48000;
const CHANNELS = 8;
const BUDGET_MS = 130;
const ROUNDS = 120;

function makeJobs() {
  const jobs = [];
  for (let channel = 0; channel < CHANNELS; channel++) {
    const targetFreq = midiToFrequency(60 + channel);
    const centsOffset = (channel % 3) - 1; // -1, 0, +1 ... some in tune, some off
    jobs.push({
      channel,
      targetFreq,
      sampleRate: SAMPLE_RATE,
      toleranceCents: 5,
      samples: synthesizeSample(targetFreq, SAMPLE_RATE, 0.25, { centsOffset }),
    });
  }
  return jobs;
}

test("two-worker pool keeps 8-channel P95 visible-deviation latency under 130 ms", async () => {
  const pool = new PitchWorkerPool({ size: 2 });
  await pool.warmup();
  try {
    const allLatencies = [];
    const workerUsage = new Set();
    let firstBatch = null;
    for (let round = 0; round < ROUNDS; round++) {
      const batch = await pool.measureAll(makeJobs());
      if (round === 0) firstBatch = batch;
      assert.equal(batch.results.length, CHANNELS);
      for (const result of batch.results) {
        assert.equal(typeof result.cents, "number");
        workerUsage.add(result.workerId);
      }
      allLatencies.push(...batch.latencies);
    }

    // Both cores really participate.
    assert.deepEqual([...workerUsage].sort(), [0, 1]);

    // Every channel's result comes back tagged with its own channel id and a
    // verdict against its own target: no cross-channel routing.
    for (const result of firstBatch.results) {
      const job = makeJobs()[result.channel];
      assert.ok(Math.abs(result.targetFreq - job.targetFreq) < 1e-9);
      assert.equal(result.channel >= 0 && result.channel < CHANNELS, true);
      assert.equal(typeof result.inTune, "boolean");
    }

    const p95 = percentile(allLatencies, 95);
    const p50 = percentile(allLatencies, 50);
    const max = Math.max(...allLatencies);
    console.log(
      `pool: ${ROUNDS} rounds x ${CHANNELS} channels on 2 workers, ` +
        `p50 ${p50.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms, max ${max.toFixed(2)} ms`,
    );
    assert.ok(p95 < BUDGET_MS, `p95 ${p95.toFixed(2)} ms exceeds ${BUDGET_MS} ms`);
  } finally {
    await pool.terminate();
  }
});

test("per-channel deviations measured in workers match the reference cents", async () => {
  const pool = new PitchWorkerPool({ size: 2 });
  await pool.warmup();
  try {
    const batch = await pool.measureAll(makeJobs());
    for (const result of batch.results) {
      const expected = (result.channel % 3) - 1;
      assert.ok(Math.abs(result.cents - expected) < 1, `channel ${result.channel}`);
    }
  } finally {
    await pool.terminate();
  }
});
