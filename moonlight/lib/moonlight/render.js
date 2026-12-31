import fs from "fs";
import path from "path";
import { spawnSync } from "child_process";
import { Worker } from "worker_threads";
import { fileURLToPath } from "url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const TMP = path.join(process.cwd(), "tmp");
const AUDIO_FILE = path.join(DIR, "audio.m4a");
const AUDIO_URL = "https://cdn.nekohime.site/file/ibi3fphz.mp4";
const STALL = 5 * 60 * 1000;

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

const hasAudio = (ffmpeg, file) => /Stream #.*Audio:/.test(String(spawnSync(ffmpeg, ["-hide_banner", "-i", file]).stderr));

async function ensureAudio(ffmpeg) {
  if (fs.existsSync(AUDIO_FILE) && hasAudio(ffmpeg, AUDIO_FILE)) return AUDIO_FILE;
  let data;
  try {
    const res = await fetch(AUDIO_URL, { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(90000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = Buffer.from(await res.arrayBuffer());
  } catch (err) {
    throw new Error(`Audio gagal diunduh (${err?.message || err}). Taruh manual di lib/moonlight/audio.m4a`);
  }
  const partial = `${AUDIO_FILE}.part`;
  fs.writeFileSync(partial, data);
  if (!hasAudio(ffmpeg, partial)) {
    fs.rmSync(partial, { force: true });
    throw new Error("Link audio tidak berisi suara. Taruh manual di lib/moonlight/audio.m4a");
  }
  fs.renameSync(partial, AUDIO_FILE);
  return AUDIO_FILE;
}

function runWorker(data, onProgress) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./worker.js", import.meta.url), { workerData: data });
    let result = null;
    let timer;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        worker.terminate();
        reject(new Error("Render macet lebih dari 5 menit"));
      }, STALL);
    };
    arm();
    worker.on("message", (msg) => {
      arm();
      if (msg.done) result = msg;
      else if (msg.progress !== undefined) onProgress?.(msg.progress);
    });
    worker.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    worker.on("exit", (code) => {
      clearTimeout(timer);
      if (result) resolve(result);
      else reject(new Error(`Render berhenti (kode ${code})`));
    });
  });
}

async function render({ photos, wm = "NimzzAI", size = 1080, silent = false }, onProgress) {
  const ffmpegPath = await findFfmpeg();
  const audioPath = silent ? null : await ensureAudio(ffmpegPath);
  fs.mkdirSync(TMP, { recursive: true });
  const dir = fs.mkdtempSync(path.join(TMP, "moonlight-"));
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
  try {
    const photoPaths = photos.map((data, i) => {
      const file = path.join(dir, `photo${i + 1}`);
      fs.writeFileSync(file, data);
      return file;
    });
    const outPath = path.join(dir, "moonlight.mp4");
    const result = await runWorker(
      { ffmpegPath, audioPath, photoPaths, outPath, wm, size },
      onProgress,
    );
    return { path: outPath, duration: result.duration, size: fs.statSync(outPath).size, cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

let queue = Promise.resolve();
let waiting = 0;

export const queueLength = () => waiting;

export function renderMoonlight(job, onProgress) {
  waiting++;
  const task = queue.then(() => render(job, onProgress)).finally(() => waiting--);
  queue = task.catch(() => {});
  return task;
}
