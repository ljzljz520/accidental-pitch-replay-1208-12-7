#!/usr/bin/env node
// Generates the 24-segment accidental stream and the per-beat pitch table.
// Usage: node tools/gen-fixtures.js
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseScore, buildPitchTable, buildDeclarationSteps, buildOffsetPoints } from "../src/engine.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

const keys = [60, 62, 64, 65, 67, 69, 71, 72];
const scopes = ["first", "last", "all", "first", "last", "all", "first", "last"];
const accidentals = ["+1", "-1"];

const lines = [
  "# 24 segments, each raises an accidental then restores it.",
  "# Every segment is a repeated measure; scope controls which pass the",
  "# accidental declaration takes effect in.",
  "tempo:120",
  "meter:4/4",
];

for (let segment = 0; segment < 24; segment++) {
  const key = keys[segment % keys.length];
  const scope = scopes[segment % scopes.length];
  const accidental = accidentals[segment % accidentals.length];
  const restore = accidental.startsWith("+") ? "=" : "=";
  lines.push("");
  lines.push(`# segment ${String(segment + 1).padStart(2, "0")}: key ${key}, scope ${scope}`);
  lines.push(`scope:${scope}`);
  lines.push(
    `|: k${key}${accidental}:1 k${key}:1 k${key}${restore}:1 k${key}:1 :|`,
  );
}

lines.push("");
const text = lines.join("\n");
const scorePath = join(root, "fixtures", "score-24.txt");
mkdirSync(join(root, "fixtures"), { recursive: true });
writeFileSync(scorePath, text);

const score = parseScore(text);
const table = buildPitchTable(score);
const declarations = buildDeclarationSteps(score);
const points = buildOffsetPoints(score);

writeFileSync(
  join(root, "fixtures", "pitch-table.json"),
  JSON.stringify(
    {
      generatedFrom: "fixtures/score-24.txt",
      tempo: 120,
      meter: "4/4",
      durationBeats: score.durationBeats,
      noteCount: table.length,
      instances: score.instances.map((instance) => ({
        id: instance.id,
        sourceMeasureIndex: instance.sourceMeasureIndex,
        pass: instance.pass,
        passCount: instance.passCount,
        repeatId: instance.repeatId,
        scope: instance.scope,
        startBeat: instance.startBeat,
        endBeat: instance.endBeat,
      })),
      declarations,
      offsetPoints: points,
      table,
    },
    null,
    2,
  ),
);

const csvHeader = "index,beat,instanceBeat,measure,pass,key,offset,midi,freq,token,effective";
const csvRows = table.map((row) =>
  [row.index, row.beat, row.instanceBeat, row.measure, row.pass, row.key, row.offset, row.midiPitch, row.freq, row.token, row.effective ? 1 : 0].join(","),
);
writeFileSync(join(root, "fixtures", "pitch-table.csv"), [csvHeader, ...csvRows].join("\n") + "\n");

// Tuning-card acceptance fixture: 20 measures, one instrument per beat, all
// the same model (key 60). Meter changes midway so card records prove they
// capture the time signature in force at their own beat.
const tuningLines = ["# 20 same-model instruments, one measure each, for tuning card dispatch.", "tempo:120", "meter:4/4"];
for (let measure = 0; measure < 20; measure++) {
  if (measure === 10) tuningLines.push("meter:3/4");
  tuningLines.push(`k60:1 |`);
}
const tuningText = tuningLines.join("\n");
writeFileSync(join(root, "fixtures", "score-tuning.txt"), tuningText + "\n");

console.log(`wrote ${table.length} events, ${score.instances.length} measure instances, ${declarations.length} declarations`);
console.log(`declarations effective: ${declarations.filter((d) => d.effective).length}, skipped: ${declarations.filter((d) => !d.effective).length}`);
