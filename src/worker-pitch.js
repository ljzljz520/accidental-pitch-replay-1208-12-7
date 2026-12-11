// Worker entry: pitch estimation off the main thread. Messages are plain
// structured-clone values, so each channel's buffer stays attached to its
// channel id and the measured frequency can never be routed to another card.
import { parentPort } from "node:worker_threads";
import { evaluateSample } from "./measure.js";

// This module is a worker entry: parentPort only exists inside a Worker.
if (parentPort) {
  parentPort.on("message", (message) => {
    if (message.kind === "warmup") {
      parentPort.postMessage({ kind: "ready", workerId: message.workerId });
      return;
    }
    const { jobId, channel, targetFreq, samples, sampleRate, toleranceCents } = message;
    const result = evaluateSample(samples, sampleRate, targetFreq, { toleranceCents });
    parentPort.postMessage({ kind: "result", jobId, channel, workerId: message.workerId, result });
  });
}
