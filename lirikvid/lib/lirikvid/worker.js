import fs from "fs";
import { spawn } from "child_process";
import { once } from "events";
import { parentPort, workerData } from "worker_threads";
import { createCanvas, loadImage, GlobalFonts } from "@napi-rs/canvas";

const { ffmpegPath, audioPath, bgPath, outPath, width: W, height: H, fps: FPS, maxrate, title, artist, lyrics, fontPath, cjkPath } = workerData;

const S = H / 720;
const BW = Math.ceil((W * 1.1) / 2) * 2;
const BH = Math.ceil((H * 1.1) / 2) * 2;
const RATE = 22050;
const BANDS = 48;
const REST = 1.06;
const FONT = '"LirikVid", "LirikVidCjk", "Noto Sans CJK JP", "Noto Sans CJK SC", "Noto Sans JP", "DejaVu Sans", sans-serif';

if (fontPath && fs.existsSync(fontPath)) GlobalFonts.registerFromPath(fontPath, "LirikVid");
if (cjkPath && fs.existsSync(cjkPath)) GlobalFonts.registerFromPath(cjkPath, "LirikVidCjk");

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));

function percentile(values, q) {
  const sorted = Float32Array.from(values).sort();
  return sorted[Math.floor(clamp(q) * (sorted.length - 1))] || 0;
}

function makeFFT(n) {
  const cos = new Float32Array(n / 2);
  const sin = new Float32Array(n / 2);
  const rev = new Uint32Array(n);
  const bits = Math.log2(n);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((-2 * Math.PI * i) / n);
    sin[i] = Math.sin((-2 * Math.PI * i) / n);
  }
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  const hann = new Float32Array(n);
  for (let i = 0; i < n; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  const mag = new Float32Array(n / 2);
  return (samples, start) => {
    for (let i = 0; i < n; i++) {
      const p = start + i;
      const v = p >= 0 && p < samples.length ? samples[p] / 32768 : 0;
      re[rev[i]] = v * hann[i];
      im[rev[i]] = 0;
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0; j < half; j++) {
          const a = i + j;
          const b = a + half;
          const k = j * step;
          const tr = re[b] * cos[k] - im[b] * sin[k];
          const ti = re[b] * sin[k] + im[b] * cos[k];
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
    for (let i = 0; i < n / 2; i++) mag[i] = Math.hypot(re[i], im[i]);
    return mag;
  };
}

async function decodeAudio() {
  const child = spawn(ffmpegPath, ["-loglevel", "error", "-i", audioPath, "-vn", "-map", "0:a:0", "-ac", "1", "-ar", String(RATE), "-f", "s16le", "pipe:1"]);
  const chunks = [];
  let err = "";
  child.stdout.on("data", (d) => chunks.push(d));
  child.stderr.on("data", (d) => (err += d));
  const [code] = await once(child, "close");
  const raw = Buffer.concat(chunks);
  if (code !== 0 || raw.length < RATE) throw new Error(`Audio tidak bisa dibaca. ${err.trim().slice(-300)}`);
  const samples = new Int16Array(raw.length >> 1);
  for (let i = 0; i < samples.length; i++) samples[i] = raw.readInt16LE(i * 2);
  return samples;
}

function analyzeSpectrum(samples, frames) {
  const N = 2048;
  const fft = makeFFT(N);
  const edges = [];
  for (let b = 0; b <= BANDS; b++) edges.push((40 * Math.pow(9000 / 40, b / BANDS) * N) / RATE);
  const data = new Float32Array(frames * BANDS);
  for (let f = 0; f < frames; f++) {
    const mag = fft(samples, Math.round((f / FPS) * RATE) - N / 2);
    for (let b = 0; b < BANDS; b++) {
      const lo = Math.floor(edges[b]);
      const hi = Math.max(lo + 1, Math.ceil(edges[b + 1]));
      let peak = 0;
      for (let k = lo; k < hi && k < N / 2; k++) peak = Math.max(peak, mag[k]);
      data[f * BANDS + b] = 20 * Math.log10(peak + 1e-6);
    }
  }
  const refs = [];
  const column = new Float32Array(frames);
  for (let b = 0; b < BANDS; b++) {
    for (let f = 0; f < frames; f++) column[f] = data[f * BANDS + b];
    refs.push(percentile(column, 0.97));
  }
  const top = Math.max(...refs);
  const prev = new Float32Array(BANDS);
  for (let f = 0; f < frames; f++) {
    for (let b = 0; b < BANDS; b++) {
      const ref = Math.max(refs[b], top - 30);
      const v = Math.pow(clamp((data[f * BANDS + b] - (ref - 26)) / 26), 1.7);
      prev[b] += (v - prev[b]) * (v > prev[b] ? 0.65 : 0.24);
      data[f * BANDS + b] = prev[b];
    }
  }
  return data;
}

function analyzeRhythm(samples) {
  const N = 1024;
  const HOP = 512;
  const step = HOP / RATE;
  const fft = makeFFT(N);
  const count = Math.ceil(samples.length / HOP);
  const flux = new Float32Array(count);
  const rms = new Float32Array(count);
  const last = new Float32Array(N / 2);
  for (let h = 0; h < count; h++) {
    const mag = fft(samples, h * HOP - N / 2);
    let low = 0;
    let all = 0;
    for (let k = 1; k < N / 2; k++) {
      const v = Math.log1p(mag[k]);
      const d = Math.max(0, v - last[k]);
      if (k <= 8) low += d;
      all += d;
      last[k] = v;
    }
    flux[h] = low / 8 + (all / (N / 2)) * 2.5;
    let sum = 0;
    let n = 0;
    for (let i = h * HOP; i < Math.min(samples.length, h * HOP + HOP); i++, n++) sum += (samples[i] / 32768) ** 2;
    rms[h] = Math.sqrt(sum / (n || 1));
  }
  const ceiling = percentile(flux, 0.98) || 1;
  const beats = [];
  for (let h = 3; h < count - 3; h++) {
    let peak = true;
    for (let j = -3; j <= 3; j++) if (flux[h + j] > flux[h]) peak = false;
    if (!peak) continue;
    let mean = 0;
    let n = 0;
    for (let j = Math.max(0, h - 22); j < Math.min(count, h + 22); j++, n++) mean += flux[j];
    mean /= n;
    const strength = clamp((flux[h] - mean * 1.25) / (ceiling * 0.75));
    if (strength < 0.14) continue;
    const t = h * step;
    const prev = beats[beats.length - 1];
    if (prev && t - prev.t < 0.24) {
      if (strength > prev.strength) beats[beats.length - 1] = { t, strength };
      continue;
    }
    beats.push({ t, strength });
  }
  const span = Math.round(1 / step);
  const acc = new Float64Array(count + 1);
  for (let h = 0; h < count; h++) acc[h + 1] = acc[h] + rms[h];
  const mean = (a, b) => {
    const x = Math.max(0, a);
    const y = Math.min(count, b);
    return y > x ? (acc[y] - acc[x]) / (y - x) : 0;
  };
  const smooth = new Float32Array(count);
  for (let h = 0; h < count; h++) smooth[h] = mean(h - span, h + span);
  const lo = percentile(smooth, 0.08);
  const hi = percentile(smooth, 0.92);
  const range = Math.max(hi - lo, 0.02);
  const level = Float32Array.from(smooth, (v) => clamp((v - lo) / range));
  const jumps = [];
  const window = Math.round(2.5 / step);
  for (let h = window; h < count - window; h += 4) {
    const before = clamp((mean(h - window, h) - lo) / range);
    const after = clamp((mean(h, h + window) - lo) / range);
    if (after - before > 0.22 && after > 0.6) jumps.push({ t: h * step, delta: after - before });
  }
  const drops = [];
  for (const jump of jumps.sort((a, b) => b.delta - a.delta)) {
    if (drops.some((d) => Math.abs(d - jump.t) < 12)) continue;
    const near = beats.filter((b) => Math.abs(b.t - jump.t) < 0.6).sort((a, b) => b.strength - a.strength)[0];
    drops.push(near ? near.t : jump.t);
  }
  return { beats, drops: drops.sort((a, b) => a - b), level: (t) => level[clamp(Math.round(t / step), 0, count - 1)] };
}

function coverDraw(ctx, image, w, h) {
  const scale = Math.max(w / image.width, h / image.height);
  ctx.drawImage(image, (w - image.width * scale) / 2, (h - image.height * scale) / 2, image.width * scale, image.height * scale);
}

async function imageBackground() {
  const image = await loadImage(fs.readFileSync(bgPath));
  const canvas = createCanvas(BW, BH);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  if (image.width / image.height >= 1.3) {
    coverDraw(ctx, image, BW, BH);
  } else {
    const small = createCanvas(48, 27);
    coverDraw(small.getContext("2d"), image, 48, 27);
    const mid = createCanvas(192, 108);
    const m = mid.getContext("2d");
    m.filter = "blur(4px)";
    m.drawImage(small, 0, 0, 192, 108);
    ctx.drawImage(mid, 0, 0, BW, BH);
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.fillRect(0, 0, BW, BH);
    const scale = Math.min(BW / image.width, BH / image.height) * 0.9;
    ctx.drawImage(image, (BW - image.width * scale) / 2, (BH - image.height * scale) * 0.4, image.width * scale, image.height * scale);
  }
  return canvas;
}

function smoothNoise(seed) {
  const random = mulberry(seed);
  const table = Float32Array.from({ length: 512 }, () => random() * 2 - 1);
  return (x) => {
    const i = Math.floor(x);
    const f = x - i;
    const ease = f * f * (3 - 2 * f);
    return table[i & 511] + (table[(i + 1) & 511] - table[i & 511]) * ease;
  };
}

function shakeDrive(spectrum, frames, rhythm) {
  const drive = new Float32Array(frames);
  let value = 0;
  let beat = 0;
  for (let i = 0; i < frames; i++) {
    const t = i / FPS;
    let bass = 0;
    for (let b = 0; b < 10; b++) bass += spectrum[i * BANDS + b];
    bass /= 10;
    while (beat < rhythm.beats.length && rhythm.beats[beat].t <= t) beat++;
    const hit = rhythm.beats[beat - 1];
    const kick = hit ? hit.strength * Math.exp(-(t - hit.t) / 0.22) : 0;
    const level = rhythm.level(t);
    let raw = (bass * 0.75 + kick * 0.55) * (0.34 + 0.66 * level * level);
    for (const drop of rhythm.drops) if (t >= drop && t - drop < 1) raw = Math.max(raw, Math.exp(-(t - drop) / 0.35));
    value += (raw - value) * (raw > value ? 0.55 : 0.14);
    drive[i] = clamp((value - 0.06) / 0.7);
  }
  return drive;
}

function fringe(ctx, shift) {
  const image = ctx.getImageData(0, 0, W, H);
  const px = image.data;
  const source = Uint8ClampedArray.from(px);
  const row = W * 4;
  const step = shift * 4;
  for (let y = 0; y < H; y++) {
    const start = y * row;
    for (let x = start; x < start + row - step; x += 4) px[x] = source[x + step];
    for (let x = start + step + 2; x < start + row; x += 4) px[x] = source[x - step];
  }
  ctx.putImageData(image, 0, 0);
}

function accentHue(source) {
  const small = createCanvas(64, 36);
  const ctx = small.getContext("2d");
  ctx.drawImage(source, 0, 0, 64, 36);
  const px = ctx.getImageData(0, 0, 64, 36).data;
  const bins = new Float32Array(36);
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i] / 255;
    const g = px[i + 1] / 255;
    const b = px[i + 2] / 255;
    const max = Math.max(r, g, b);
    const d = max - Math.min(r, g, b);
    if (max < 0.2 || d / (max || 1) < 0.25) continue;
    let hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    hue = (hue * 60 + 360) % 360;
    bins[Math.floor(hue / 10) % 36] += (d / max) * max;
  }
  let best = -1;
  let score = 20;
  for (let i = 0; i < 36; i++) {
    const v = bins[(i + 35) % 36] + bins[i] * 2 + bins[(i + 1) % 36];
    if (v > score) {
      score = v;
      best = i;
    }
  }
  return best < 0 ? 215 : best * 10 + 5;
}

function buildShade() {
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  const top = ctx.createLinearGradient(0, 0, 0, H * 0.17);
  top.addColorStop(0, "rgba(6,4,24,0.62)");
  top.addColorStop(0.5, "rgba(6,4,24,0.36)");
  top.addColorStop(1, "rgba(6,4,24,0)");
  ctx.fillStyle = top;
  ctx.fillRect(0, 0, W, H * 0.17);
  const bottom = ctx.createLinearGradient(0, H * 0.62, 0, H);
  bottom.addColorStop(0, "rgba(6,4,24,0)");
  bottom.addColorStop(1, "rgba(6,4,24,0.45)");
  ctx.fillStyle = bottom;
  ctx.fillRect(0, H * 0.62, W, H * 0.38);
  const edge = ctx.createRadialGradient(W / 2, H / 2, H * 0.45, W / 2, H / 2, W * 0.64);
  edge.addColorStop(0, "rgba(0,0,0,0)");
  edge.addColorStop(1, "rgba(0,0,0,0.38)");
  ctx.fillStyle = edge;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "rgba(255,255,255,0.32)";
  ctx.fillRect(0, Math.round(H * 0.092), W, Math.max(1, Math.round(1.5 * S)));
  return canvas;
}

function mulberry(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function squeezed(ctx, text, x, y, px, maxWidth, squeeze = 0.84, stroke = false) {
  ctx.font = `${px}px ${FONT}`;
  const width = ctx.measureText(text).width || 1;
  const k = Math.min(squeeze, maxWidth / width);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(k, 1);
  if (stroke) ctx.strokeText(text, 0, 0);
  ctx.fillText(text, 0, 0);
  ctx.restore();
}

function wrapLine(ctx, text, px, maxWidth) {
  ctx.font = `${px}px ${FONT}`;
  if (ctx.measureText(text).width * 0.84 <= maxWidth * 1.2) return [text];
  const words = text.includes(" ") ? text.split(/\s+/) : Array.from(text);
  const joiner = text.includes(" ") ? " " : "";
  let best = [text];
  let score = Infinity;
  for (let i = 1; i < words.length; i++) {
    const pair = [words.slice(0, i).join(joiner), words.slice(i).join(joiner)];
    const widest = Math.max(...pair.map((p) => ctx.measureText(p).width));
    if (widest < score) {
      score = widest;
      best = pair;
    }
  }
  return best;
}

const stamp = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

const BASE = [
  [0, 0.969],
  [0.33, 0.912],
  [0.6, 0.884],
  [1, 0.874],
];

function baseline(p) {
  for (let i = 1; i < BASE.length; i++) {
    if (p <= BASE[i][0]) {
      const [a, ya] = BASE[i - 1];
      const [b, yb] = BASE[i];
      return (ya + ((yb - ya) * (p - a)) / (b - a)) * H;
    }
  }
  return BASE[BASE.length - 1][1] * H;
}

async function main() {
  const samples = await decodeAudio();
  const duration = samples.length / RATE;
  const frames = Math.ceil(duration * FPS);
  parentPort.postMessage({ progress: 0 });
  const spectrum = analyzeSpectrum(samples, frames);
  parentPort.postMessage({ progress: 0 });
  const rhythm = analyzeRhythm(samples);
  const base = await imageBackground();
  const hue = accentHue(base);
  const drive = shakeDrive(spectrum, frames, rhythm);
  const noise = [smoothNoise(11), smoothNoise(29), smoothNoise(47), smoothNoise(83)];
  const accent = (a) => `hsla(${hue}, 95%, 64%, ${a})`;

  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  const shade = buildShade();
  const column = Math.max(6, Math.round(10 * S));
  const half = Math.ceil(W / 2 / column);
  const block = Math.max(3, Math.round(6 * S));
  const panel = ctx.createLinearGradient(0, H * 0.82, 0, H);
  panel.addColorStop(0, `hsla(${hue}, 62%, 24%, 0.93)`);
  panel.addColorStop(1, `hsla(${hue}, 58%, 10%, 0.97)`);

  const label = createCanvas(W, H);
  const l = label.getContext("2d");
  l.textAlign = "center";
  l.textBaseline = "alphabetic";
  l.fillStyle = "rgba(235,238,255,0.86)";
  if (artist) squeezed(l, artist.toUpperCase(), W / 2, H * 0.924, Math.round(27 * S), W * 0.42);
  l.fillStyle = "#ffffff";
  l.strokeStyle = "#ffffff";
  l.lineWidth = 0.8 * S;
  squeezed(l, title.toUpperCase(), W / 2, artist ? H * 0.975 : H * 0.956, Math.round(36 * S), W * 0.5, 0.86, true);

  const encoder = spawn(ffmpegPath, [
    "-y", "-loglevel", "error",
    "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${W}x${H}`, "-r", String(FPS), "-i", "pipe:0",
    "-i", audioPath,
    "-map", "0:v:0", "-map", "1:a:0",
    "-c:v", "libx264", "-preset", "veryfast", "-tune", "animation", "-crf", "23", "-maxrate", `${maxrate}k`, "-bufsize", `${maxrate * 2}k`, "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2",
    "-t", duration.toFixed(3), "-movflags", "+faststart",
    outPath,
  ]);
  let stderr = "";
  encoder.stderr.on("data", (d) => (stderr += d));
  encoder.stdin.on("error", () => {});
  const closed = once(encoder, "close");

  const lines = lyrics || [];
  const wrapped = new Map();
  let beatIndex = 0;
  let lyricIndex = -1;
  const bandsHalf = new Float32Array(half);

  for (let i = 0; i < frames && encoder.exitCode === null; i++) {
    const t = i / FPS;
    while (beatIndex < rhythm.beats.length && rhythm.beats[beatIndex].t <= t) beatIndex++;
    const level = rhythm.level(t);
    const hit = rhythm.beats[beatIndex - 1];
    const punch = hit ? hit.strength * Math.exp(-(t - hit.t) / 0.16) * (0.35 + 0.65 * level) : 0;
    const force = drive[i];

    const zoom = REST - 0.016 * force;
    const sw = BW / zoom;
    const sh = BH / zoom;
    const moveX = force * 12.5 * S * (noise[0](t * 3.2) + 0.45 * noise[1](t * 8));
    const moveY = force * 10 * S * (noise[2](t * 3.2) + 0.45 * noise[3](t * 8));
    ctx.globalAlpha = 1;
    ctx.drawImage(
      base,
      clamp((BW - sw) / 2 - moveX / zoom, 0, BW - sw),
      clamp((BH - sh) / 2 - moveY / zoom, 0, BH - sh),
      sw, sh, 0, 0, W, H,
    );
    const shift = Math.round(clamp((force - 0.3) / 0.6) * 3.5 * S);
    if (shift >= 1) fringe(ctx, shift);
    ctx.drawImage(shade, 0, 0);

    const offset = i * BANDS;
    for (let c = 0; c < half; c++) {
      const p = clamp((c * column + column / 2) / (W / 2));
      const f = p >= 0.27 ? (p - 0.27) / 0.73 : ((0.27 - p) / 0.27) * 0.42;
      const pos = clamp(f) * (BANDS - 1);
      const lo = Math.floor(pos);
      const hi = Math.min(BANDS - 1, lo + 1);
      const value = spectrum[offset + lo] * (1 - (pos - lo)) + spectrum[offset + hi] * (pos - lo);
      const taper = p < 0.27 ? 0.35 + (p / 0.27) * 0.65 : 1 - (p - 0.27) * 0.62;
      const height = value * taper * H * 0.125 * (0.72 + 0.28 * level + 0.3 * punch);
      bandsHalf[c] = Math.round((baseline(p) - height) / block) * block;
    }
    const tops = [];
    for (let c = 0; c < half; c++) tops.push([c * column, Math.min(W / 2, (c + 1) * column), bandsHalf[c]]);
    for (let c = half - 1; c >= 0; c--) tops.push([W - Math.min(W / 2, (c + 1) * column), W - c * column, bandsHalf[c]]);
    ctx.beginPath();
    ctx.moveTo(tops[0][0], tops[0][2]);
    for (const [x0, x1, y] of tops) {
      ctx.lineTo(x0, y);
      ctx.lineTo(x1, y);
    }
    ctx.lineJoin = "miter";
    ctx.strokeStyle = accent(0.22 + 0.2 * punch);
    ctx.lineWidth = (11 + 8 * punch) * S;
    ctx.stroke();
    ctx.strokeStyle = accent(0.98);
    ctx.lineWidth = 5 * S;
    ctx.stroke();
    ctx.lineTo(W, H);
    ctx.lineTo(0, H);
    ctx.closePath();
    ctx.fillStyle = panel;
    ctx.fill();

    ctx.drawImage(label, 0, 0);
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "rgba(225,230,255,0.72)";
    ctx.font = `${Math.round(19 * S)}px ${FONT}`;
    ctx.fillText(stamp(t), W * 0.2, H * 0.966);
    ctx.fillText(stamp(duration), W * 0.8, H * 0.966);
    ctx.fillStyle = "rgba(255,255,255,0.14)";
    ctx.fillRect(0, H - 4 * S, W, 4 * S);
    ctx.fillStyle = accent(1);
    ctx.fillRect(0, H - 4 * S, W * clamp(t / duration), 4 * S);

    while (lyricIndex + 1 < lines.length && lines[lyricIndex + 1].t <= t) lyricIndex++;
    if (lines.length) {
      const line = lines[lyricIndex];
      const following = lines.slice(lyricIndex + 1).find((x) => x.text);
      if (line?.text) {
        const age = t - line.t;
        const until = (lines[lyricIndex + 1]?.t ?? Math.min(duration, line.t + 8)) - t;
        const alpha = clamp(Math.min(age / 0.18, until / 0.14));
        const ease = 1 - Math.pow(1 - clamp(age / 0.25), 3);
        if (!wrapped.has(lyricIndex)) wrapped.set(lyricIndex, wrapLine(ctx, line.text, Math.round(40 * S), W * 0.9));
        const parts = wrapped.get(lyricIndex);
        const size = Math.round((parts.length > 1 ? 30 : 42) * S * (1 + 0.05 * punch));
        parts.forEach((part, n) => {
          const y = (parts.length > 1 ? H * 0.043 + n * H * 0.042 : H * 0.062) + (1 - ease) * 12 * S;
          const tear = age < 0.18 ? (1 - age / 0.18) * 11 * S : 0;
          if (tear > 0.5) {
            ctx.globalCompositeOperation = "lighter";
            ctx.globalAlpha = alpha * 0.6;
            ctx.fillStyle = "#00e5ff";
            squeezed(ctx, part, W / 2 - tear, y, size, W * 0.92);
            ctx.fillStyle = "#ff2e88";
            squeezed(ctx, part, W / 2 + tear, y, size, W * 0.92);
            ctx.globalCompositeOperation = "source-over";
          }
          ctx.globalAlpha = alpha * 0.55;
          ctx.fillStyle = "#08061c";
          squeezed(ctx, part, W / 2 + 2 * S, y + 2 * S, size, W * 0.92);
          ctx.globalAlpha = alpha;
          ctx.fillStyle = "#ffffff";
          squeezed(ctx, part, W / 2, y, size, W * 0.92);
        });
      }
      if (following) {
        ctx.globalAlpha = 0.7;
        ctx.fillStyle = "#08061c";
        squeezed(ctx, following.text, W / 2 + 1.5 * S, H * 0.132 + 1.5 * S, Math.round(24 * S), W * 0.8);
        ctx.globalAlpha = 0.72;
        ctx.fillStyle = "#e8ecff";
        squeezed(ctx, following.text, W / 2, H * 0.132, Math.round(24 * S), W * 0.8);
      }
      ctx.globalAlpha = 1;
    }

    const fade = Math.max(1 - t / 0.9, 1 - (duration - t) / 1.6);
    if (fade > 0) {
      ctx.fillStyle = `rgba(0,0,0,${clamp(fade).toFixed(3)})`;
      ctx.fillRect(0, 0, W, H);
    }

    const out = Buffer.from(canvas.data());
    if (!encoder.stdin.write(out)) await Promise.race([once(encoder.stdin, "drain"), closed]);
    if (i % 30 === 0) parentPort.postMessage({ progress: i / frames });
  }
  encoder.stdin.end();
  const [code] = await closed;
  if (code !== 0) throw new Error(stderr.trim().slice(-600) || `ffmpeg keluar ${code}`);
  parentPort.postMessage({ done: true, duration, beats: rhythm.beats.length, drops: rhythm.drops.length });
}

await main();
