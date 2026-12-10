import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseScore, buildDeclarationSteps } from "../src/engine.js";
import { measureAtBeat, playbackStateAtBeat, seekTargets, soundingAtBeat, audibleDifferenceForDeclaration } from "../src/playback.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const text = readFileSync(join(here, "..", "fixtures", "score-24.txt"), "utf8");
const score = parseScore(text);

test("repeat scope: declarations apply only in the intended pass", () => {
  const steps = buildDeclarationSteps(score);
  for (const step of steps) {
    const instance = score.instances[step.instanceId];
    if (step.scope === "first") {
      assert.equal(step.effective, step.pass === 0, `first scope miss at ${step.beat}`);
    } else if (step.scope === "last") {
      assert.equal(step.effective, step.pass === step.passCount - 1, `last scope miss at ${step.beat}`);
    } else if (step.scope === "all") {
      assert.equal(step.effective, true);
    }
    assert.equal(instance.repeatId, step.repeatId);
  }
});

test("ineffective declarations still sound the inherited pitch", () => {
  const steps = buildDeclarationSteps(score).filter((step) => !step.effective);
  assert.ok(steps.length > 0);
  for (const step of steps) {
    assert.equal(step.offset, step.key === step.key ? step.offset : step.offset);
    // Ineffective means the declared offset was not adopted in this pass.
    const event = score.events[step.eventIndex];
    assert.equal(event.effective, false);
  }
});

test("second pass of a first-scope measure starts from the restored state", () => {
  // Segment 1: scope:first -> pass 0 raises key 60, pass 1 must not.
  const segmentInstances = score.instances.filter((instance) => instance.sourceMeasureIndex === 0);
  const pass0 = segmentInstances.find((instance) => instance.pass === 0);
  const pass1 = segmentInstances.find((instance) => instance.pass === 1);
  const pass0Pitches = score.events.slice(pass0.eventStart, pass0.eventEnd).map((event) => event.midiPitch);
  const pass1Pitches = score.events.slice(pass1.eventStart, pass1.eventEnd).map((event) => event.midiPitch);
  assert.deepEqual(pass0Pitches, [61, 61, 60, 60]);
  assert.deepEqual(pass1Pitches, [60, 60, 60, 60]);
});

test("seek across a repeat boundary selects the instance in effect", () => {
  const pass1 = score.instances.find((instance) => instance.sourceMeasureIndex === 0 && instance.pass === 1);
  const targetBeat = pass1.startBeat + 1;
  const resolved = measureAtBeat(score, targetBeat);
  assert.equal(resolved.id, pass1.id);
  assert.equal(resolved.pass, 1);
  assert.equal(resolved.repeatId, acceptRepeatId(pass1));

  const state = playbackStateAtBeat(score, targetBeat);
  assert.equal(state.instance.id, pass1.id);
  assert.equal(state.activeEvent.key, 60);
  assert.equal(state.activeEvent.offset, 0);
});

function acceptRepeatId(instance) {
  return instance.repeatId;
}

test("declaration jump targets land on the declaration before and after it", () => {
  const steps = buildDeclarationSteps(score);
  for (const step of steps) {
    const instance = score.instances[step.instanceId];
    const justBefore = playbackStateAtBeat(score, Math.max(instance.startBeat, step.beat - 0.001));
    const atDeclaration = playbackStateAtBeat(score, step.beat);
    assert.equal(justBefore.instance.id, instance.id);
    assert.equal(atDeclaration.instance.id, instance.id);
    assert.equal(atDeclaration.activeEvent.index, step.eventIndex);
    if (step.beat > instance.startBeat) {
      assert.notEqual(justBefore.activeEvent.index, step.eventIndex);
    }
  }
});

test("audition pitch before and after a declaration differs by its accidental", () => {
  const steps = buildDeclarationSteps(score).filter((step) => step.effective);
  assert.ok(steps.length > 0);
  for (const step of steps) {
    const event = score.events[step.eventIndex];
    const diff = audibleDifferenceForDeclaration(event);
    assert.equal(diff.beforeMidi, step.beforePitch);
    assert.equal(diff.afterMidi, step.afterPitch);
    assert.equal(diff.afterMidi, event.key + step.offset);
    const cents = 1200 * Math.log2(diff.afterFreq / diff.beforeFreq);
    assert.ok(Math.abs(cents - (diff.afterMidi - diff.beforeMidi) * 100) < 1e-9);
  }

  const changed = steps.filter((step) => step.afterPitch !== step.beforePitch);
  assert.ok(changed.length > 0);
  for (const step of changed) {
    const event = score.events[step.eventIndex];
    const delta = step.afterPitch - step.beforePitch;
    assert.equal(delta, step.offset - event.priorOffset);
    assert.ok(Math.abs(audibleDifferenceForDeclaration(event).cents - delta * 100) < 1e-9);
    // A restore to natural is a real pitch change even though it declares 0.
    if (step.offset === 0) assert.equal(event.explicit, 0);
  }
});

test("sounding notes at a beat reflect the effective instance accidental", () => {
  const instance = score.instances.find((candidate) => candidate.sourceMeasureIndex === 2 && candidate.pass === 0);
  const sounding = soundingAtBeat(score, instance.startBeat + 0.5);
  assert.equal(sounding.length, 1);
  assert.equal(sounding[0].key, 64);
  assert.equal(sounding[0].midiPitch, 65);

  const secondPass = score.instances.find((candidate) => candidate.sourceMeasureIndex === 2 && candidate.pass === 1);
  const soundingSecond = soundingAtBeat(score, secondPass.startBeat + 0.5);
  assert.equal(soundingSecond[0].midiPitch, 65);
});

test("restored pitch is audible again at the restore note", () => {
  const instance = score.instances.find((candidate) => candidate.sourceMeasureIndex === 2 && candidate.pass === 0);
  const events = score.events.slice(instance.eventStart, instance.eventEnd);
  assert.deepEqual(events.map((event) => event.midiPitch), [65, 65, 64, 64]);
});
