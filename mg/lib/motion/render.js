import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { spawn, spawnSync } from "child_process";
import { Worker, isMainThread, parentPort, workerData } from "worker_threads";
import { createCanvas, loadImage, GlobalFonts, ImageData } from "@napi-rs/canvas";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const CACHE = path.join(DIR, "cache");
const W = 1440;
const H = 1080;
const FPS = 60;
const SIZE = W * H * 4;

const FONTS = {
  "Gotham-Bold.ttf": ["MgGotham", "https://cdn.nekohime.site/file/r6okln25.ttf"],
  "Helvetica.ttf": ["MgHelvetica", "https://cdn.nekohime.site/file/vray6g8n.ttf"],
  "NexaBold.ttf": ["MgNexaBold", "https://cdn.nekohime.site/file/7lkr52cs.ttf"],
};

const TEXT = {
  creator: "NimzzAI",
  sub: "drunk n nasty",
  corner: ["you know i", "get nasty"],
  paragraph: (name) =>
    `Motion Graphic By ${name}, bringing creativity into every frame, exploring motion and visual expression, creating something unique through design and imagination, every movement has meaning, every detail has a purpose, this is where creativity comes to life.`,
};

const PHOTO1_X = [690,505,382,311,249,197,160,128,99,79,58,39,24,11,-4,-15,-24,-33,-41,-48,-54,-60,-65,-70,-75,-79,-83,-86,-90,-93,-95,-98,-101,-103,-105,-107,-109,-111,-112,-114,-116,-117,-119,-120,-121,-123,-124,-125,-126,-127,-128,-129,-131,-132,-133];
const PHOTO3_Y = [-900,-758,-674,-606,-563,-524,-488,-464,-432,-411,-393,-377,-363,-350,-339,-328,-319,-310,-302,-295,-288,-282,-276,-270,-265,-260,-256,-251,-247,-243,-240,-236,-233,-230,-227,-224,-222,-219,-217,-214,-212,-210,-208,-206,-204,-202,-201,-199,-197,-196,-194,-193,-191,-190,-188,-187,-186,-184,-183,-182,-181,-179,-178,-177,-176,-175,-174,-172,-171,-170,-169,-168,-167,-166,-165,-164,-163,-162,-161,-160,-159,-158,-157];
const PHOTO2_W = [855,560,493,453,425,405,388,376,364,353,346,340,332,328,321,317,313,312,308,306,304,300,297,298,296,293,292,292,289,289,288,288,285,285,285,285,284,284,284,284,284,281,281,281,281,281,281,281,281,281,281,281,281,281,281,281,281,282,282,282,281,280,280,280];
const BARS = { 113: [719, 721], 114: [718, 722], 115: [717, 725], 116: [715, 727], 117: [712, 729], 118: [709, 731], 119: [705, 735], 120: [701, 739], 121: [696, 745], 122: [689, 751], 123: [681, 759], 124: [672, 768], 125: [659, 781], 126: [643, 797], 127: [621, 819] };
const SMEAR = { 940: 40, 941: 265, 942: 492, 943: 610 };
const SLOT_SIZE = [[266, 262], [1576, 1182], [856, 856], [1486, 1486], [502, 278]];

const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const between = (f, a, b) => f >= a && f <= b;

function loadCube() {
  const file = path.join(DIR, "grade.cube");
  if (!fs.existsSync(file)) return null;
  let n = 0;
  const data = [];
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("LUT_3D_SIZE")) n = Number(line.split(/\s+/)[1]);
    else if (/^\s*[\d.-]/.test(line)) data.push(...line.trim().split(/\s+/).map(Number));
  }
  return { n, data: Float32Array.from(data) };
}

function grade(px, lut) {
  const { n, data } = lut;
  const gain = [1, 0.985, 0.982];
  const s = (n - 1) / 255;
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i] * s;
    const g = px[i + 1] * s;
    const b = px[i + 2] * s;
    const r0 = Math.min(r | 0, n - 2);
    const g0 = Math.min(g | 0, n - 2);
    const b0 = Math.min(b | 0, n - 2);
    const fr = r - r0;
    const fg = g - g0;
    const fb = b - b0;
    const base = (b0 * n * n + g0 * n + r0) * 3;
    for (let c = 0; c < 3; c++) {
      const at = (o) => data[base + o * 3 + c];
      const x00 = at(0) + (at(1) - at(0)) * fr;
      const x10 = at(n) + (at(n + 1) - at(n)) * fr;
      const x01 = at(n * n) + (at(n * n + 1) - at(n * n)) * fr;
      const x11 = at(n * n + n) + (at(n * n + n + 1) - at(n * n + n)) * fr;
      const y0 = x00 + (x10 - x00) * fg;
      const y1 = x01 + (x11 - x01) * fg;
      px[i + c] = (y0 + (y1 - y0) * fb) * 255 * gain[c] + 0.5;
    }
  }
}

async function preparePhoto(buffer, [w, h], lut) {
  const image = await loadImage(buffer);
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  const scale = Math.max(w / image.width, h / image.height);
  const sw = w / scale;
  const sh = h / scale;
  ctx.drawImage(image, (image.width - sw) / 2, (image.height - sh) / 2, sw, sh, 0, 0, w, h);
  if (lut) {
    const img = ctx.getImageData(0, 0, w, h);
    grade(img.data, lut);
    ctx.putImageData(img, 0, 0);
  }
  return canvas;
}

function place(ctx, photo, x, y, w, h, gain) {
  ctx.drawImage(photo, x, y, w, h);
  if (!gain) return;
  ctx.globalAlpha = Math.abs(gain) / 255;
  ctx.fillStyle = gain > 0 ? "#ffffff" : "#000000";
  ctx.fillRect(x, y, w, h);
  ctx.globalAlpha = 1;
}

function label(ctx, text, x, y, px, max, family = "MgNexaBold") {
  ctx.font = `${px}px ${family}`;
  const width = ctx.measureText(text).width;
  if (width > max) ctx.font = `${(px * max) / width}px ${family}`;
  ctx.textAlign = "center";
  ctx.fillStyle = "#fbfbfb";
  ctx.fillText(text, x, y);
  ctx.textAlign = "left";
}

function spaced(ctx, text, x, y, spacing) {
  for (const ch of text) {
    ctx.fillText(ch, x, y);
    x += ctx.measureText(ch).width + spacing;
  }
}

function bezier(x1, y1, x2, y2, p) {
  const at = (a, b, s) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (at(x1, x2, mid) < p) lo = mid;
    else hi = mid;
  }
  return at(y1, y2, (lo + hi) / 2);
}

function paragraph(ctx, frame, name) {
  const t = (frame * 1000) / FPS;
  const p = clamp((t - 2133) / 2099);
  const left = 171.76 + (281.26 - 171.76) * bezier(0, 1, 0.58, 1, p) - 180.5;
  ctx.font = "15.6px MgHelvetica";
  ctx.fillStyle = "rgba(255,255,255,0.75)";
  const lines = [""];
  for (const word of TEXT.paragraph(name).split(" ")) {
    const last = lines[lines.length - 1];
    const next = last ? `${last} ${word}` : word;
    if (last && ctx.measureText(next).width > 361) lines.push(word);
    else lines[lines.length - 1] = next;
  }
  lines.forEach((line, i) => ctx.fillText(line, left, 179.4 + (i - (lines.length - 1) / 2) * 12.84));
}

function fillColumns(buf, x0, x1, y0, y1) {
  for (let y = y0; y < y1; y++) buf.copy(buf, (y * W + x0) * 4, ((y0 - 3) * W + x0) * 4, ((y0 - 3) * W + x1) * 4);
}

function fillRows(buf, x0, x1, y0, y1) {
  for (let y = y0; y < y1; y++) {
    const src = (y * W + x1 + 4) * 4;
    buf.fill(buf.subarray(src, src + 4), (y * W + x0) * 4, (y * W + x1) * 4);
  }
}

const yellow = (r, g, b) => clamp((Math.min(r, g) - b - 60) / 60);
const purple = (r, g, b) => clamp((b - g - 60) / 50) * clamp((225 - r) / 30);

function keyOver(out, src, [x0, y0, x1, y1], alphaOf) {
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * W + x) * 4;
      const a = alphaOf(src[i], src[i + 1], src[i + 2]);
      if (a <= 0) continue;
      for (let c = 0; c < 3; c++) out[i + c] += (src[i + c] - out[i + c]) * a;
    }
  }
}

function keyStar(out, src, [x0, y0, x1, y1], color, edgeX) {
  const w = x1 - x0;
  const h = y1 - y0;
  const near = new Uint8Array(w * h);
  const seen = new Uint8Array(w * h);
  const stack = [];
  const dist = (x, y) => {
    const i = ((y + y0) * W + x + x0) * 4;
    return Math.hypot(src[i] - color[0], src[i + 1] - color[1], src[i + 2] - color[2]);
  };
  const found = [[], [], []];
  for (let y = y0; y < y1; y += 3) {
    for (let x = x0; x < x1; x += 3) {
      const i = (y * W + x) * 4;
      if (Math.hypot(src[i] - color[0], src[i + 1] - color[1], src[i + 2] - color[2]) >= 34) continue;
      for (let c = 0; c < 3; c++) found[c].push(src[i + c]);
    }
  }
  if (!found[0].length) return;
  color = found.map((list) => list.sort((a, b) => a - b)[list.length >> 1]);
  const push = (x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h || seen[y * w + x] || dist(x, y) >= 30) return;
    seen[y * w + x] = 1;
    stack.push(y * w + x);
  };
  for (let y = 0; y < h; y++) {
    for (const step of [2, 12, 28]) push(Math.abs(edgeX - step) - x0, y);
  }
  while (stack.length) {
    const at = stack.pop();
    const x = at % w;
    const y = (at / w) | 0;
    push(x - 1, y);
    push(x + 1, y);
    push(x, y - 1);
    push(x, y + 1);
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!seen[y * w + x]) continue;
      for (let dy = -24; dy <= 24; dy += 3) {
        for (let dx = -24; dx <= 24; dx += 3) {
          if (y + dy >= 0 && y + dy < h && x + dx >= 0 && x + dx < w) near[(y + dy) * w + x + dx] = 1;
        }
      }
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const at = y * w + x;
      const i = ((y + y0) * W + x + x0) * 4;
      let a = 0;
      if (seen[at]) a = 1;
      else if (seen[at - 1] || seen[at + 1] || seen[at - w] || seen[at + w]) a = clamp((70 - dist(x, y)) / 40);
      if (a < 1 && Math.max(src[i], src[i + 1], src[i + 2]) < 70) {
        const around = near[at] || near[at - 1] || near[at - 2] || near[at - w] || near[at - 2 * w];
        if (around) a = 1;
      }
      if (a <= 0) continue;
      for (let c = 0; c < 3; c++) out[i + c] += (src[i + c] - out[i + c]) * a;
    }
  }
}

function smear(frame, offset) {
  const out = Buffer.alloc(SIZE, 255);
  const radius = 120;
  for (let y = 0; y < H; y++) {
    const from = y * W * 4;
    const to = ((y + offset) % H) * W * 4;
    for (let c = 0; c < 3; c++) {
      const at = (x) => frame[from + clamp(x, 0, W - 1) * 4 + c];
      let sum = 0;
      for (let x = -radius; x <= radius; x++) sum += at(x);
      for (let x = 0; x < W; x++) {
        out[to + x * 4 + c] = sum / (radius * 2 + 1);
        sum += at(x + radius + 1) - at(x - radius);
      }
    }
  }
  return out;
}

export async function createRenderer({ photos, creator, character }) {
  await loadFonts();
  const lut = loadCube();
  const art = await Promise.all(photos.map((b, i) => preparePhoto(b, SLOT_SIZE[i], lut)));
  const gainFile = path.join(DIR, "flicker.json");
  const gains = fs.existsSync(gainFile) ? JSON.parse(fs.readFileSync(gainFile, "utf8")) : [];
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  const custom = creator !== TEXT.creator;
  let last = null;

  const load = (buf) => ctx.putImageData(new ImageData(new Uint8ClampedArray(buf.buffer, buf.byteOffset, SIZE), W, H), 0, 0);
  const grab = () => Buffer.from(canvas.data());

  function compose(f, tpl) {
    const gain = gains[f] || 0;

    if (f < 73) {
      const [r, g, b] = tpl.subarray((5 * W + 1434) * 4);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(0, 0, W, H);
      place(ctx, art[0], 587, 409, 266, 262, gain);
      return grab();
    }

    if (f < 128) {
      const shade = clamp(250 + gain, 0, 255);
      ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
      ctx.fillRect(0, 0, W, H);
      place(ctx, art[0], 587, 409, 266, 262, gain);
      place(ctx, art[1], PHOTO1_X[f - 73], -82, 1576, 1182, gain);
      label(ctx, character, 392.5, 225.6, 54, 460);
      label(ctx, creator, 307, 840, 48, 420);
      label(ctx, TEXT.sub, 312, 878, 48, 420);
      if (BARS[f]) {
        ctx.fillStyle = "#9b42e7";
        ctx.fillRect(BARS[f][0], 0, BARS[f][1] - BARS[f][0], H);
      }
      return grab();
    }

    const para = custom && between(f, 133, 253);
    const tag = custom && between(f, 340, 503);
    const two = between(f, 252, 315);
    const three = between(f, 561, 643);
    const four = between(f, 840, 939);
    if (!(para || tag || two || three || four)) return tpl;

    const base = para || tag ? Buffer.from(tpl) : tpl;
    if (para) fillColumns(base, 80, 480, 128, 228);
    if (tag) fillRows(base, 36, 200, 40, 82);
    load(base);
    if (para) paragraph(ctx, f, creator);
    if (tag) label(ctx, creator, 112.5, 68.5, 23.7, 150);

    if (two) {
      const s = PHOTO2_W[f - 252];
      place(ctx, art[2], 720 - s / 2 - 1, 540 - s / 2 - 1, s + 2, s + 2, gain);
    }

    if (three) {
      place(ctx, art[3], -11, PHOTO3_Y[f - 561], 1486, 1486, gain);
      const t = (f * 1000) / FPS;
      const x = 368.67 - 145.5 * bezier(0, 0, 0, 1, clamp((t - 9333) / 1399 / 0.607577));
      ctx.fillStyle = "#fbfbfb";
      ctx.fillRect(x - 85.5, 682.5, 171, 19);
      ctx.font = "40px MgGotham";
      TEXT.corner.forEach((line, i) => spaced(ctx, line, 1013, 985 + i * 26, -2.6));
    }

    if (four) place(ctx, art[4], 469, 405, 502, 278, gain);

    const out = grab();
    if (two) {
      const s = PHOTO2_W[f - 252];
      const box = [720 - s / 2, 540 - s / 2, 720 + s / 2, 540 + s / 2].map(Math.round);
      if (f <= 253) {
        keyOver(out, base, [200, 500, 480, 600], (r, g, b) => Math.max(yellow(r, g, b), purple(r, g, b)));
      }
      if (f >= 314) keyOver(out, base, box, purple);
    }
    if (three) {
      const lift = gain;
      keyStar(out, base, [860, 0, W, 520], [157 + lift, 66 + lift, 231 + lift], W - 1);
      keyStar(out, base, [0, 180, 460, H], [238 + lift, 187 + lift, 110 + lift], 0);
      keyOver(out, base, [40, 600, 240, 686], (r, g, b) => yellow(r, g, b) * clamp((g - 200) / 15));
      if (f >= 642) keyOver(out, base, [550, 450, 870, 620], purple);
    }
    if (four && f <= 858) {
      keyOver(out, base, [469, 405, 971, 683], (r, g, b) => Math.max(yellow(r, g, b), purple(r, g, b)));
    }
    return out;
  }

  return {
    frame(f, tpl) {
      if (SMEAR[f] && last) return smear(last, SMEAR[f]);
      const out = compose(f, tpl);
      if (f === 939) last = Buffer.from(out);
      return out;
    },
  };
}

let fontsReady = null;
function loadFonts() {
  fontsReady ||= (async () => {
    fs.mkdirSync(CACHE, { recursive: true });
    for (const [file, [family, url]] of Object.entries(FONTS)) {
      const target = path.join(CACHE, file);
      if (!fs.existsSync(target)) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Gagal unduh font ${file} (HTTP ${res.status})`);
        fs.writeFileSync(target, Buffer.from(await res.arrayBuffer()));
      }
      if (!GlobalFonts.registerFromPath(target, family)) {
        fs.unlinkSync(target);
        throw new Error(`Font ${file} rusak, coba lagi`);
      }
    }
  })().catch((err) => {
    fontsReady = null;
    throw err;
  });
  return fontsReady;
}

async function findFfmpeg() {
  if (spawnSync("ffmpeg", ["-version"]).status === 0) return "ffmpeg";
  const bundled = await import("ffmpeg-static").then((m) => m.default).catch(() => null);
  if (bundled) return bundled;
  throw new Error("ffmpeg belum terpasang");
}

function watch(proc, name) {
  let log = "";
  proc.stderr.on("data", (d) => (log = (log + d).slice(-2000)));
  const done = new Promise((resolve, reject) => {
    proc.on("error", reject);
    proc.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${name} gagal: ${log.trim()}`))));
  });
  done.catch(() => {});
  return done;
}

async function render(input) {
  const ffmpeg = await findFfmpeg();
  const renderer = await createRenderer(input);
  const out = path.join(os.tmpdir(), `motion-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.mp4`);
  const dec = spawn(ffmpeg, [
    "-loglevel", "error", "-i", path.join(DIR, "template.mp4"),
    "-vf", "scale=in_color_matrix=bt709:in_range=tv,format=rgba",
    "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1",
  ]);
  const enc = spawn(ffmpeg, [
    "-y", "-loglevel", "error",
    "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${W}x${H}`, "-r", String(FPS), "-i", "pipe:0",
    "-i", path.join(DIR, "audio.m4a"),
    "-map", "0:v", "-map", "1:a",
    "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
    "-c:v", "libx264", "-preset", "medium", "-crf", "17", "-profile:v", "high", "-level", "4.2",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
    "-c:a", "copy", "-movflags", "+faststart", out,
  ]);
  const decoded = watch(dec, "ffmpeg decode");
  const encoded = watch(enc, "ffmpeg encode");
  enc.stdin.on("error", () => {});
  try {
    let tpl = Buffer.alloc(SIZE);
    let filled = 0;
    let f = 0;
    for await (const chunk of dec.stdout) {
      let offset = 0;
      while (offset < chunk.length) {
        const copied = chunk.copy(tpl, filled, offset);
        filled += copied;
        offset += copied;
        if (filled < SIZE) continue;
        if (!enc.stdin.write(renderer.frame(f++, tpl))) {
          await Promise.race([new Promise((ok) => enc.stdin.once("drain", ok)), encoded]);
        }
        tpl = Buffer.alloc(SIZE);
        filled = 0;
      }
    }
    await decoded;
    enc.stdin.end();
    await encoded;
    return fs.readFileSync(out);
  } finally {
    if (dec.exitCode === null) dec.kill("SIGKILL");
    if (enc.exitCode === null) enc.kill("SIGKILL");
    fs.rmSync(out, { force: true });
  }
}

function inWorker(input) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { motion: true, input } });
    worker.once("message", ({ video, error }) => (error ? reject(new Error(error)) : resolve(Buffer.from(video))));
    worker.once("error", reject);
    worker.once("exit", (code) => reject(new Error(`Render berhenti (kode ${code})`)));
  });
}

if (!isMainThread && workerData?.motion) {
  const { photos, ...rest } = workerData.input;
  render({ ...rest, photos: photos.map((b) => Buffer.from(b)) })
    .then((video) => parentPort.postMessage({ video }))
    .catch((err) => parentPort.postMessage({ error: err?.message || String(err) }));
}

let queue = Promise.resolve();
let pending = 0;
export const queueLength = () => pending;
export function renderMotion(input) {
  pending++;
  const job = queue.then(() => inWorker(input)).finally(() => pending--);
  queue = job.catch(() => {});
  return job;
}
