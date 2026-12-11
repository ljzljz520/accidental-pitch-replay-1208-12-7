// Two-core listening pool: a fixed pair of worker threads shares the audio
// channels round-robin. The pool is created once and kept warm so the measured
// latency covers only the listening work (buffer hand-off, estimation,
// deviation verdict), never thread startup.
import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";

const workerFile = fileURLToPath(new URL("./worker-pitch.js", import.meta.url));

export function percentile(values, p) {
  if (!values.length) throw new Error("percentile of empty set");
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index];
}

export class PitchWorkerPool {
  constructor({ size = 2, workerPath = workerFile } = {}) {
    this.size = size;
    this.next = 0;
    this.jobSerial = 0;
    this.pending = new Map();
    this.workers = [];
    for (let workerId = 0; workerId < size; workerId++) {
      const worker = new Worker(workerPath);
      worker.on("message", (message) => this.onMessage(message));
      this.workers.push({ worker, id: workerId, busy: false });
    }
  }

  onMessage(message) {
    if (message.kind === "ready") return;
    const job = this.pending.get(message.jobId);
    if (!job) return;
    this.pending.delete(message.jobId);
    const slot = this.workers.find((entry) => entry.id === message.workerId);
    if (slot) slot.busy = false;
    job.resolve({ channel: message.channel, workerId: message.workerId, ...message.result });
  }

  async warmup() {
    await Promise.all(
      this.workers.map(
        ({ worker, id }) =>
          new Promise((resolve, reject) => {
            const onMessage = (message) => {
              if (message.kind === "ready" && message.workerId === id) {
                worker.off("error", onError);
                resolve();
              }
            };
            const onError = (error) => reject(error);
            worker.once("error", onError);
            worker.on("message", onMessage);
            worker.postMessage({ kind: "warmup", workerId: id });
          }),
      ),
    );
  }

  // One listening job per channel. Resolves to per-channel results in the same
  // order as the input jobs, each stamped with the worker that handled it.
  async measureAll(jobs) {
    const latencies = new Array(jobs.length);
    const started = process.hrtime.bigint();
    const results = await Promise.all(
      jobs.map((job) => {
        const jobId = ++this.jobSerial;
        const slot = this.workers[this.next % this.size];
        this.next++;
        slot.busy = true;
        return new Promise((resolve) => {
          this.pending.set(jobId, { resolve, channel: job.channel });
          slot.worker.postMessage({
            jobId,
            workerId: slot.id,
            channel: job.channel,
            targetFreq: job.targetFreq,
            samples: job.samples,
            sampleRate: job.sampleRate,
            toleranceCents: job.toleranceCents,
          });
        }).then((result) => {
          latencies[job.channel] = Number(process.hrtime.bigint() - started) / 1e6;
          return result;
        });
      }),
    );
    return { results, latencies, p95Ms: percentile(latencies, 95) };
  }

  async terminate() {
    await Promise.all(this.workers.map(({ worker }) => worker.terminate()));
    this.pending.clear();
  }
}
