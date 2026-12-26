import fs from "fs";
import { spawn } from "child_process";
import { once } from "events";
import { workerData, parentPort } from "worker_threads";
import sharp from "sharp";

const FPS = 60;
const SWING_GAIN = 3.3;
const SWING_SPAN = 0.945;
const MAX_SAMPLES = 12;
const WAVES = [
  { kx: 0.59371, ky: -1.08166, phase: -2.60775, ax: -9.82437, ay: -5.5214 },
  { kx: -0.7704, ky: -1.01373, phase: -2.67928, ax: 9.13518, ay: -6.98556 },
];
const BAND_FROM = 9732;
const BAND_BASE = 1087;
const BAND_GAIN = 6.5;
const BAND_HALF = 10;

function parseXml(source) {
  const root = { tag: "root", attrs: {}, kids: [] };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<\/([\w.-]+)\s*>|<([\w.-]+)((?:\s+[\w:.-]+="[^"]*")*)\s*(\/?)>|[^<]+/g;
  for (const [, close, open, rawAttrs, selfClose] of source.matchAll(re)) {
    if (close) stack.pop();
    else if (open) {
      const attrs = {};
      for (const [, k, v] of rawAttrs.matchAll(/([\w:.-]+)="([^"]*)"/g)) attrs[k] = v;
      const node = { tag: open, attrs, kids: [] };
      stack.at(-1).kids.push(node);
      if (!selfClose) stack.push(node);
    }
  }
  return root.kids.find((n) => n.tag === "scene");
}

const child = (node, tag) => node?.kids.find((n) => n.tag === tag);
const nums = (v) => String(v).split(",").map(Number);

function bezier(x1, y1, x2, y2, p) {
  const at = (a, b, s) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 22; i++) {
    const mid = (lo + hi) / 2;
    if (at(x1, x2, mid) < p) lo = mid;
    else hi = mid;
  }
  return at(y1, y2, (lo + hi) / 2);
}

function compile(node, fallback) {
  if (!node) return () => fallback;
  if (node.attrs.value !== undefined) {
    const fixed = nums(node.attrs.value);
    return () => fixed;
  }
  const keys = node.kids
    .filter((n) => n.tag === "kf")
    .map((n) => ({ t: Number(n.attrs.t), v: nums(n.attrs.v), e: n.attrs.e?.split(" ") }))
    .sort((a, b) => a.t - b.t);
  if (!keys.length) return () => fallback;
  return (p) => {
    if (p <= keys[0].t) return keys[0].v;
    for (let i = 1; i < keys.length; i++) {
      const a = keys[i - 1];
      const b = keys[i];
      if (p > b.t) continue;
      let q = (p - a.t) / (b.t - a.t || 1);
      if (b.e?.[0] === "cubicBezier") q = bezier(...b.e.slice(1).map(Number), q);
      return a.v.map((v, j) => v + (b.v[j] - v) * q);
    }
    return keys.at(-1).v;
  };
}

function loadLayers(scene) {
  const slots = new Map();
  return scene.kids
    .filter((n) => n.tag === "shape")
    .map((node) => {
      const transform = child(node, "transform");
      const effects = {};
      for (const fx of node.kids.filter((n) => n.tag === "effect")) {
        const name = fx.attrs.id.split(".").pop();
        const props = {};
        for (const item of fx.kids.filter((n) => n.tag === "property")) props[item.attrs.name] = compile(item, [0]);
        (effects[name] ||= []).push(props);
      }
      const media = node.attrs.fillType === "media";
      if (media && !slots.has(node.attrs.fillImage)) slots.set(node.attrs.fillImage, slots.size);
      return {
        start: Number(node.attrs.startTime),
        end: Number(node.attrs.endTime),
        media,
        slot: media ? slots.get(node.attrs.fillImage) : -1,
        color: child(node, "fillColor")?.attrs.value || "#ffffffff",
        location: compile(child(transform, "location"), [0, 0]),
        scale: compile(child(transform, "scale"), [1, 1]),
        opacity: compile(child(transform, "opacity"), [1]),
        effects,
      };
    });
}

const { photos, audio, outPath, ffmpegPath, xmlPath, motionPath } = workerData;
const scene = parseXml(fs.readFileSync(xmlPath, "utf8"));
const W = Number(scene.attrs.width);
const H = Number(scene.attrs.height);
const TOTAL = Number(scene.attrs.totalTime);
const layers = loadLayers(scene);
const motion = fs.existsSync(motionPath) ? JSON.parse(fs.readFileSync(motionPath, "utf8")) : {};
const jitter = motion.jitter || {};
const shakes = motion.shake || {};

function matrixAt(layer, t) {
  const p = (t - layer.start) / (layer.end - layer.start);
  const seconds = (t - layer.start) / 1000;
  let [x, y] = layer.location(p);
  let [sx, sy] = layer.scale(p);
  let angle = 0;
  const swing = layer.effects.swing2?.[0];
  if (swing) {
    const duration = (layer.end - layer.start) / 1000;
    const amplitude = SWING_GAIN * duration * ((swing.a2(0)[0] - swing.a1(0)[0]) / 10);
    angle = (amplitude * Math.sin((Math.PI * seconds) / (SWING_SPAN * duration)) * Math.PI) / 180;
  }
  const shake = layer.effects.oscillate3?.[0];
  if (shake) {
    const direction = (shake.angle(p)[0] * Math.PI) / 180;
    const s = Math.sin(2 * Math.PI * (shake.freq(p)[0] * seconds + shake.phase(p)[0])) * shake.mag(p)[0];
    x += Math.cos(direction) * s;
    y += Math.sin(direction) * s;
  }
  if (layer.effects.randomdisplace) {
    const exact = (t * FPS) / 1000;
    const i = Math.floor(exact);
    const a = jitter[i] || jitter[i + 1];
    const b = jitter[i + 1] || a;
    if (a) {
      const q = exact - i;
      x += a[0] + (b[0] - a[0]) * q;
      y += a[1] + (b[1] - a[1]) * q;
      sx *= a[2] + (b[2] - a[2]) * q;
      sy *= a[2] + (b[2] - a[2]) * q;
    }
  }
  if (layer.effects.randomdisplace || layer.effects.swing2) {
    const exact = (t * FPS) / 1000;
    const i = Math.floor(exact + 1e-6);
    const first = shakes[i];
    if (first) {
      const next = ((i + 1) * 1000) / FPS < layer.end ? shakes[i + 1] || first : first;
      const q = Math.max(0, exact - i);
      const [px, py, zoom, degrees] = first.map((v, j) => v + (next[j] - v) * q);
      x = W / 2 + px;
      y = H / 2 + py;
      sx = Math.sign(sx) * zoom;
      sy = Math.sign(sy) * zoom;
      angle = (degrees * Math.PI) / 180;
    }
  }
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const a = cos / sx;
  const b = sin / sx;
  const c = -sin / sy;
  const d = cos / sy;
  return [a, b, W / 2 - a * x - b * y, c, d, H / 2 - c * x - d * y];
}

function movement(m1, m2) {
  let most = 0;
  for (const [x, y] of [[0, 0], [W, 0], [0, H], [W, H]]) {
    const du = m1[0] * x + m1[1] * y + m1[2] - (m2[0] * x + m2[1] * y + m2[2]);
    const dv = m1[3] * x + m1[4] * y + m1[5] - (m2[3] * x + m2[4] * y + m2[5]);
    most = Math.max(most, Math.hypot(du, dv));
  }
  return most;
}

const sum = new Float32Array(W * H * 3);

function sample(image, matrix) {
  const [a, b, tx, c, d, ty] = matrix;
  const periodX = W * 2;
  const periodY = H * 2;
  const stride = W * 3;
  for (let y = 0; y < H; y++) {
    let u = b * y + tx + a * 0.5 - 0.5;
    let v = d * y + ty + c * 0.5 - 0.5;
    for (let x = 0; x < W; x++, u += a, v += c) {
      const i = y * W + x;
      let su = u;
      let sv = v;
      su %= periodX;
      if (su < 0) su += periodX;
      if (su > W - 1) su = su > W ? periodX - 1 - su : W - 1;
      if (su < 0) su = 0;
      sv %= periodY;
      if (sv < 0) sv += periodY;
      if (sv > H - 1) sv = sv > H ? periodY - 1 - sv : H - 1;
      if (sv < 0) sv = 0;
      const x0 = su | 0;
      const y0 = sv | 0;
      const fx = su - x0;
      const fy = sv - y0;
      const p = y0 * stride + x0 * 3;
      const right = x0 < W - 1 ? 3 : 0;
      const down = y0 < H - 1 ? stride : 0;
      const o = i * 3;
      for (let k = 0; k < 3; k++) {
        const top = image[p + k] + (image[p + right + k] - image[p + k]) * fx;
        const low = image[p + down + k] + (image[p + down + right + k] - image[p + down + k]) * fx;
        sum[o + k] += top + (low - top) * fy;
      }
    }
  }
}

function drawMedia(frame, layer, image, t, alpha) {
  const p = (t - layer.start) / (layer.end - layer.start);
  let samples = 1;
  const shutter = 1000 / FPS;
  const from = Math.max(layer.start, t - shutter / 2);
  const to = Math.min(layer.end - 0.01, t + shutter / 2);
  if (layer.effects.motionblur4) {
    samples = Math.max(1, Math.min(MAX_SAMPLES, Math.ceil(movement(matrixAt(layer, from), matrixAt(layer, to)) / 3)));
  }
  sum.fill(0);
  for (let s = 0; s < samples; s++) {
    const at = samples === 1 ? t : from + ((to - from) * s) / (samples - 1);
    sample(image, matrixAt(layer, at));
  }
  const saturation = layer.effects.satvib?.[0]?.saturation(p)[0] ?? 0;
  const k = alpha / samples;
  const keep = 1 - alpha;
  for (let o = 0; o < sum.length; o += 3) {
    let r = sum[o];
    let g = sum[o + 1];
    let b = sum[o + 2];
    if (saturation) {
      const gray = r * 0.299 + g * 0.587 + b * 0.114;
      r = gray + (r - gray) * (1 + saturation);
      g = gray + (g - gray) * (1 + saturation);
      b = gray + (b - gray) * (1 + saturation);
    }
    frame[o] = frame[o] * keep + r * k;
    frame[o + 1] = frame[o + 1] * keep + g * k;
    frame[o + 2] = frame[o + 2] * keep + b * k;
  }
}

function drawColor(frame, layer, alpha) {
  const rgb = [3, 5, 7].map((i) => parseInt(layer.color.slice(i, i + 2), 16));
  for (let o = 0; o < frame.length; o += 3) {
    for (let k = 0; k < 3; k++) frame[o + k] = frame[o + k] * (1 - alpha) + rgb[k] * alpha;
  }
}

const source = Buffer.alloc(W * H * 3);

function warpFrame(frame, layer, t) {
  const p = (t - layer.start) / (layer.end - layer.start);
  const waves = layer.effects.wavewarp2.map((fx, i) => ({
    ...WAVES[i],
    amount: fx.m2(p)[0],
    shift: WAVES[i].phase - 2 * Math.PI * fx.phase(p)[0],
  }));
  const strength = waves[0].amount;
  if (strength < 0.01) return;
  const order = waves.slice().reverse();
  const band = t >= BAND_FROM ? BAND_BASE + BAND_GAIN * strength : null;
  frame.copy(source);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let px = x + 0.5;
      let py = y + 0.5;
      for (const wave of order) {
        const s = Math.sin((wave.kx * (px - W / 2) + wave.ky * (py - H / 2)) / (H / 2) + wave.shift) * wave.amount;
        px += wave.ax * s;
        py += wave.ay * s;
      }
      const u = px - 0.5;
      const v = py - 0.5;
      const x0 = Math.max(0, Math.min(W - 2, u | 0));
      const y0 = Math.max(0, Math.min(H - 2, v | 0));
      const fx = Math.max(0, Math.min(1, u - x0));
      const fy = Math.max(0, Math.min(1, v - y0));
      const i = (y0 * W + x0) * 3;
      const d = i + W * 3;
      const o = (y * W + x) * 3;
      const shade = band !== null && px > W ? Math.max(0, Math.min(1, Math.abs(px - band) - BAND_HALF + 0.5)) : 1;
      for (let k = 0; k < 3; k++) {
        const top = source[i + k] + (source[i + 3 + k] - source[i + k]) * fx;
        const low = source[d + k] + (source[d + 3 + k] - source[d + k]) * fx;
        frame[o + k] = (top + (low - top) * fy) * shade;
      }
    }
  }
}

function renderFrame(frame, images, t) {
  frame.fill(0);
  const active = layers
    .filter((l) => t >= l.start && t < l.end)
    .map((l) => ({ layer: l, alpha: Math.max(0, Math.min(1, l.opacity((t - l.start) / (l.end - l.start))[0])) }));
  let base = 0;
  active.forEach((item, i) => {
    if (item.layer.media && item.alpha >= 0.999) base = i;
  });
  for (const { layer, alpha } of active.slice(base)) {
    if (alpha <= 0.002) continue;
    else if (layer.effects.lift) warpFrame(frame, layer, t);
    else if (layer.media) drawMedia(frame, layer, images[layer.slot], t, alpha);
    else drawColor(frame, layer, alpha);
  }
}

async function main() {
  const images = await Promise.all(
    photos.map((photo) =>
      sharp(Buffer.from(photo))
        .rotate()
        .flatten({ background: "#000000" })
        .resize(W, H, { fit: "cover" })
        .toColourspace("srgb")
        .raw()
        .toBuffer(),
    ),
  );
  const seconds = (TOTAL / 1000).toFixed(3);
  const ffmpeg = spawn(ffmpegPath, [
    "-y", "-loglevel", "error",
    "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${W}x${H}`, "-r", String(FPS), "-i", "pipe:0",
    "-ss", String(audio.offset), "-i", audio.path,
    "-map", "0:v", "-map", "1:a",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-maxrate", "14M", "-bufsize", "28M", "-pix_fmt", "yuv420p",
    "-af", `volume=${audio.volume},alimiter=limit=0.95,apad`, "-c:a", "aac", "-b:a", "192k",
    "-t", seconds, "-movflags", "+faststart",
    outPath,
  ]);
  let stderr = "";
  ffmpeg.stderr.on("data", (d) => (stderr += d));
  ffmpeg.stdin.on("error", () => {});
  const closed = once(ffmpeg, "close");
  const frames = Math.floor((TOTAL / 1000) * FPS);
  const frame = Buffer.alloc(W * H * 3);
  for (let i = 0; i < frames && ffmpeg.exitCode === null; i++) {
    renderFrame(frame, images, (i * 1000) / FPS);
    if (!ffmpeg.stdin.write(Buffer.from(frame))) await Promise.race([once(ffmpeg.stdin, "drain"), closed]);
    if (i % 96 === 0) parentPort.postMessage({ progress: i / frames });
  }
  ffmpeg.stdin.end();
  const [code] = await closed;
  if (code !== 0) throw new Error(stderr.trim() || `ffmpeg keluar ${code}`);
}

await main();
parentPort.postMessage({ done: true });
