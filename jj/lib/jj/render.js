import fs from "fs";
import os from "os";
import path from "path";
import { spawnSync } from "child_process";
import { Worker } from "worker_threads";
import { fileURLToPath } from "url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const AUDIO_URL = "https://cdn.nekohime.site/file/1fqmdhl7.mp3";
const TIMEOUT = 30 * 60 * 1000;

async function findFfmpeg() {
  const bins = [process.env.FFMPEG_PATH, "ffmpeg"];
  try {
    const mod = await import("ffmpeg-static");
    if (mod.default && fs.existsSync(mod.default)) bins.push(mod.default);
  } catch {}
  const bin = bins.filter(Boolean).find((b) => spawnSync(b, ["-version"]).status === 0);
  if (!bin) throw new Error("ffmpeg tidak ditemukan");
  return bin;
}

async function loadAudio() {
  const bundled = path.join(DIR, "audio.m4a");
  if (fs.existsSync(bundled)) return { path: bundled, offset: 0, volume: 1 };
  const cached = path.join(os.tmpdir(), "jj_audio_1fqmdhl7.mp3");
  if (fs.existsSync(cached) && fs.statSync(cached).size > 1024) return { path: cached, offset: 0.266, volume: 1.5 };
  const res = await fetch(AUDIO_URL, { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`Gagal unduh lagu (${res.status})`);
  fs.writeFileSync(cached, Buffer.from(await res.arrayBuffer()));
  return { path: cached, offset: 0.266, volume: 1.5 };
}

async function render(photos, onProgress) {
  const [audio, ffmpegPath] = await Promise.all([loadAudio(), findFfmpeg()]);
  const outPath = path.join(os.tmpdir(), `jj_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.mp4`);
  try {
    await new Promise((resolve, reject) => {
      const worker = new Worker(new URL("./worker.js", import.meta.url), {
        workerData: { photos, audio, outPath, ffmpegPath, xmlPath: path.join(DIR, "JJ.xml"), motionPath: path.join(DIR, "motion.json") },
      });
      const timer = setTimeout(() => {
        worker.terminate();
        reject(new Error("Render lewat 30 menit"));
      }, TIMEOUT);
      let finished = false;
      worker.on("message", (msg) => {
        if (msg.progress !== undefined) onProgress?.(msg.progress);
        if (msg.done) finished = true;
      });
      worker.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      worker.on("exit", (code) => {
        clearTimeout(timer);
        if (finished) resolve();
        else reject(new Error(`Render berhenti (kode ${code})`));
      });
    });
    return fs.readFileSync(outPath);
  } finally {
    fs.rmSync(outPath, { force: true });
  }
}

let queue = Promise.resolve();
let waiting = 0;

export const queueLength = () => waiting;

export function renderJJ(photos, onProgress) {
  waiting++;
  const job = queue.then(() => render(photos, onProgress)).finally(() => waiting--);
  queue = job.catch(() => {});
  return job;
}
