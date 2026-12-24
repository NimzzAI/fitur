import fs from "fs";
import os from "os";
import path from "path";
import { spawn, spawnSync } from "child_process";
import { fileURLToPath } from "url";
import { createCanvas, GlobalFonts, Path2D } from "@napi-rs/canvas";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const FONT_URL = "https://files.catbox.moe/ovu8q9.otf";
const FONT = "IntroVidFont";
const SIZE = 720;
const FPS = 30;
const K = SIZE / 1080;
const TEXT_PX = 2.6;
const MAX_WIDTH = 880;
const BLUR = 22;
const STROKE = 6;
const LAYERS = new Set(["embedScene", "shape", "text", "nullobj"]);

function parseXml(source) {
  const root = { tag: "root", attrs: {}, kids: [], text: "" };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<\/([\w.-]+)\s*>|<([\w.-]+)((?:\s+[\w:.-]+="[^"]*")*)\s*(\/?)>|([^<]+)/g;
  const decode = (v) =>
    v.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  for (const [, close, open, rawAttrs, selfClose, text] of source.matchAll(re)) {
    const top = stack[stack.length - 1];
    if (close) stack.pop();
    else if (open) {
      const attrs = {};
      for (const [, k, v] of rawAttrs.matchAll(/([\w:.-]+)="([^"]*)"/g)) attrs[k] = decode(v);
      const node = { tag: open, attrs, kids: [], text: "" };
      top.kids.push(node);
      if (!selfClose) stack.push(node);
    } else if (text && text.trim()) top.text += decode(text);
  }
  return root.kids.find((n) => n.tag === "scene");
}

const child = (node, tag) => node?.kids.find((n) => n.tag === tag);
const nums = (v) => String(v).split(",").map(Number);

function bezier(x1, y1, x2, y2, p) {
  const at = (a, b, s) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (at(x1, x2, mid) < p) lo = mid;
    else hi = mid;
  }
  return at(y1, y2, (lo + hi) / 2);
}

function ease(spec, p) {
  if (!spec) return p;
  if (spec.startsWith("reverse ")) return 1 - ease(spec.slice(8), 1 - p);
  const [type, ...args] = spec.split(" ");
  if (type === "cubicBezier") return bezier(...args.map(Number), p);
  if (type === "elastic") return p >= 1 ? 1 : 1 - Math.exp(-6 * p) * Math.cos(10 * p);
  return p;
}

function value(node, p, fallback) {
  if (!node) return fallback;
  if (node.attrs.value !== undefined) return nums(node.attrs.value);
  const keys = node.kids
    .filter((n) => n.tag === "kf")
    .map((n) => ({ t: Number(n.attrs.t), v: nums(n.attrs.v), e: n.attrs.e }))
    .sort((a, b) => a.t - b.t);
  if (!keys.length) return fallback;
  if (p <= keys[0].t) return keys[0].v;
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1];
    const b = keys[i];
    if (p <= b.t) {
      const q = ease(b.e, (p - a.t) / (b.t - a.t || 1));
      return a.v.map((v, j) => v + (b.v[j] - v) * q);
    }
  }
  return keys[keys.length - 1].v;
}

const effect = (layer, name) =>
  layer.kids.find((n) => n.tag === "effect" && n.attrs.id.endsWith(`.${name}`));

const prop = (node, name, p, fallback) => {
  const found = node?.kids.find((n) => n.tag === "property" && n.attrs.name === name);
  return found ? value(found, p, fallback) : fallback;
};

const color = (hex = "#ffffffff") => {
  const a = parseInt(hex.slice(1, 3), 16) / 255;
  return `rgba(${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${parseInt(hex.slice(7, 9), 16)},${a})`;
};

const timing = (layer, t) => {
  const start = Number(layer.attrs.startTime || 0);
  const end = Number(layer.attrs.endTime || 0);
  return { on: t >= start && t < end, p: (t - start) / (end - start || 1), start };
};

function applyTransform(ctx, layer, p) {
  const tr = child(layer, "transform");
  const [x, y] = value(child(tr, "location"), p, [0, 0]);
  const [px, py] = value(child(tr, "pivot"), p, [0, 0]);
  const [r] = value(child(tr, "rotation"), p, [0]);
  const [sx, sy] = value(child(tr, "scale"), p, [1, 1]);
  ctx.translate(x + px, y + py);
  ctx.rotate((r * Math.PI) / 180);
  ctx.scale(sx, sy);
  ctx.translate(-px, -py);
}

const opacityOf = (layer, p) => value(child(child(layer, "transform"), "opacity"), p, [1])[0];

function createPool() {
  const free = [];
  return {
    get() {
      const canvas = free.pop() || createCanvas(SIZE, SIZE);
      const ctx = canvas.getContext("2d");
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
      ctx.filter = "none";
      ctx.clearRect(0, 0, SIZE, SIZE);
      return { canvas, ctx };
    },
    put(item) {
      free.push(item.canvas);
    },
  };
}

function points(d) {
  const values = (d.match(/-?\d+(\.\d+)?/g) || []).map(Number);
  const list = [];
  for (let i = 0; i + 1 < values.length; i += 2) list.push([values[i], values[i + 1]]);
  return list;
}

function strokeTrim(ctx, d, from, to) {
  const list = points(d);
  const lengths = list.slice(1).map(([x, y], i) => Math.hypot(x - list[i][0], y - list[i][1]));
  const total = lengths.reduce((a, b) => a + b, 0);
  const start = Math.min(from, to) * total;
  const end = Math.max(from, to) * total;
  let done = 0;
  ctx.beginPath();
  lengths.forEach((length, i) => {
    const a = Math.max(start, done);
    const b = Math.min(end, done + length);
    if (b > a) {
      const at = (distance) => list[i].map((v, j) => v + ((list[i + 1][j] - v) * (distance - done)) / length);
      ctx.moveTo(...at(a));
      ctx.lineTo(...at(b));
    }
    done += length;
  });
  ctx.stroke();
}

function drawShape(ctx, layer, p) {
  const stroke = child(layer, "path-stroke");
  const hollow = layer.attrs.fillType === "none";
  ctx.fillStyle = color(child(layer, "fillColor")?.attrs.value);
  ctx.strokeStyle = color(child(stroke, "color")?.attrs.value);
  ctx.lineWidth = STROKE;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const size = prop(layer, "size", p, null);
  if (!size) {
    const d = child(layer, "path")?.attrs.d;
    if (d && !hollow) return ctx.fill(new Path2D(d));
    const progress = effect(layer, "drawing.progress");
    if (d) strokeTrim(ctx, d, prop(progress, "start", p, [0])[0] / 100, prop(progress, "end", p, [100])[0] / 100);
    return;
  }
  const [w, h] = size.map((v) => v * 2);
  if (layer.attrs.s === ".circle") {
    ctx.beginPath();
    ctx.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2);
    if (hollow) ctx.stroke();
    else ctx.fill();
    return;
  }
  const wave = effect(layer, "wavewarp2");
  if (!wave) {
    ctx.fillRect(-w / 2, -h / 2, w, h);
    return;
  }
  const phase = prop(wave, "phase", p, [0])[0];
  const amp = prop(wave, "m1", p, [10])[0];
  const cycles = prop(wave, "m2", p, [1])[0];
  ctx.beginPath();
  ctx.moveTo(-w / 2, -h / 2);
  for (let i = 0; i <= 48; i++) {
    const y = -h / 2 + (h * i) / 48;
    ctx.lineTo(w / 2 + Math.sin((i / 48) * Math.PI * 2 * cycles * 2 + phase * 2) * amp, y);
  }
  ctx.lineTo(-w / 2, h / 2);
  ctx.closePath();
  ctx.fill();
}

function drawText(ctx, layer, env) {
  ctx.font = `${env.textPx}px ${FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = color(child(layer, "fillColor")?.attrs.value);
  ctx.fillText(child(layer, "content")?.text || "", 0, 0);
}

function drawScene(ctx, scene, time, env) {
  const total = Number(scene.attrs.totalTime);
  const t = scene.attrs.retime === "freeze" ? Math.min(time, total - 1) : time;
  const layers = scene.kids.filter((n) => LAYERS.has(n.tag));
  const byId = new Map(layers.map((n) => [n.attrs.id, n]));
  for (const layer of layers) {
    if (layer.tag === "nullobj") continue;
    const { on, p, start } = timing(layer, t);
    if (!on) continue;
    const alpha = opacityOf(layer, p);
    if (alpha <= 0) continue;
    const blur = effect(layer, "gaussianblur");
    const blend = layer.attrs.blending;
    const group = layer.tag === "embedScene";
    const inner = group ? child(layer, "scene") : null;
    const hasCut = inner?.kids.some((n) => n.attrs.blending);
    const buffered = blur || blend || hasCut || (group && alpha < 1);
    const buffer = buffered ? env.pool.get() : null;
    const target = buffer ? buffer.ctx : ctx;

    target.save();
    target.setTransform(ctx.getTransform());
    const parent = byId.get(layer.attrs.parent);
    if (parent) applyTransform(target, parent, timing(parent, t).p);
    applyTransform(target, layer, p);
    if (!buffer) target.globalAlpha *= alpha;
    if (group) {
      target.translate(-Number(inner.attrs.width) / 2, -Number(inner.attrs.height) / 2);
      drawScene(target, inner, t - start + Number(layer.attrs.inTime || 0), env);
    } else if (layer.tag === "shape") drawShape(target, layer, p);
    else drawText(target, layer, env);
    target.restore();

    if (!buffer) continue;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = alpha;
    if (blend === "mask") ctx.globalCompositeOperation = "destination-in";
    if (blend === "exclude") ctx.globalCompositeOperation = "destination-out";
    if (blur) ctx.filter = `blur(${(prop(blur, "strength", p, [0])[0] * BLUR * K).toFixed(1)}px)`;
    ctx.drawImage(buffer.canvas, 0, 0);
    ctx.restore();
    env.pool.put(buffer);
  }
}

function applyCamera(ctx, camera, seconds) {
  if (!camera) return;
  const swing = effect(camera, "swing2");
  const shake = effect(camera, "shake2");
  ctx.translate(540, 540);
  if (swing) {
    const a1 = prop(swing, "a1", 0, [0])[0];
    const a2 = prop(swing, "a2", 0, [0])[0];
    const wave = (Math.sin(2 * Math.PI * prop(swing, "freq", 0, [1])[0] * seconds) + 1) / 2;
    ctx.rotate(((a1 + (a2 - a1) * wave) * Math.PI) / 180);
  }
  if (shake) {
    const mag = prop(shake, "mag", 0, [0])[0];
    const w = 2 * Math.PI * prop(shake, "freq", 0, [1])[0] * seconds;
    const angle = (prop(shake, "angle", 0, [0])[0] * Math.PI) / 180;
    const slack = prop(shake, "slack", 0, [0])[0];
    const along = Math.sin(w) * mag;
    const side = Math.sin(w * 2) * mag * slack;
    ctx.translate(along * Math.cos(angle) - side * Math.sin(angle), along * Math.sin(angle) + side * Math.cos(angle));
  }
  ctx.translate(-540, -540);
}

const location = (layer) => child(child(layer, "transform"), "location");

const hasText = (layer) =>
  layer.tag === "embedScene" && child(layer, "scene").kids.some((n) => n.tag === "text");

const shiftX = (node, move) => {
  const targets = node.attrs.value !== undefined ? [[node, "value"]] : node.kids.map((k) => [k.attrs, "v"]);
  for (const [target, key] of targets) {
    const holder = target.attrs || target;
    const [x, y, z] = nums(holder[key]);
    holder[key] = [move(x), y, z].join(",");
  }
};

function setName(scene, name) {
  const measure = createCanvas(16, 16).getContext("2d");
  const chars = Array.from(name);
  let textPx = 0;

  const build = (node, head) => {
    const followers = node.kids.filter((n) => hasText(n) && n.attrs.parent === head.attrs.id);
    const templates = [head, ...followers];
    const text = child(child(head, "scene"), "text");
    textPx = Number(text.attrs.size) * TEXT_PX;
    measure.font = `${textPx}px ${FONT}`;
    let widths = chars.map((c) => measure.measureText(c).width);
    let total = widths.reduce((a, b) => a + b, 0);
    if (total > MAX_WIDTH) {
      const ratio = MAX_WIDTH / total;
      textPx *= ratio;
      widths = widths.map((w) => w * ratio);
      total = MAX_WIDTH;
    }
    const middle = nums(location(followers[followers.length - 1]).attrs.value)[0] / 2;
    const lastStart = Number(followers[followers.length - 1].attrs.startTime);
    let cursor = middle - total / 2;
    const centers = widths.map((w) => {
      cursor += w;
      return cursor - w / 2;
    });
    const made = chars.map((c, i) => {
      const template = i === 0 ? head : templates[((i - 1) % followers.length) + 1];
      const copy = structuredClone(template);
      if (i && chars.length > templates.length) {
        copy.attrs.startTime = String(Math.round((i * lastStart) / (chars.length - 1)));
      }
      shiftX(location(copy), (x) => (i ? centers[i] - centers[0] : x + centers[0]));
      const inner = child(copy, "scene");
      const letter = child(inner, "text");
      child(letter, "content").text = c;
      const fit = Math.max(1, widths[i] / 105);
      for (const shape of inner.kids.filter((n) => n.attrs.parent === letter.attrs.id)) {
        const size = shape.kids.find((n) => n.tag === "property" && n.attrs.name === "size");
        const [w, h] = nums(size.attrs.value);
        size.attrs.value = [w * fit, h].join(",");
        shiftX(location(shape), (x) => x * fit);
      }
      return copy;
    });
    const at = node.kids.indexOf(head);
    node.kids = node.kids.filter((n) => !templates.includes(n));
    node.kids.splice(at, 0, ...made.filter((_, i) => chars[i] !== " "));
  };

  const walk = (node) => {
    const head = node.kids.find((n) => hasText(n) && !n.attrs.parent);
    if (head) build(node, head);
    else node.kids.forEach(walk);
  };
  walk(scene);
  return textPx;
}

async function download(url) {
  const res = await fetch(url, {
    headers: { "user-agent": "Mozilla/5.0" },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`Gagal unduh aset (${res.status}): ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

let assets;
function loadAssets() {
  assets ||= (async () => {
    const font = await download(FONT_URL);
    if (!GlobalFonts.register(font, FONT)) throw new Error("Font tidak bisa dibaca");
    return true;
  })().catch((err) => {
    assets = null;
    throw err;
  });
  return assets;
}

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

function renderFrame(ctx, scene, ms, env) {
  const layer = env.pool.get();
  layer.ctx.scale(K, K);
  applyCamera(layer.ctx, child(scene, "camera"), ms / 1000);
  drawScene(layer.ctx, scene, ms, env);
  ctx.fillStyle = color(scene.attrs.bgcolor);
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.drawImage(layer.canvas, 0, 0);
  env.pool.put(layer);
}

async function render(name) {
  await loadAssets();
  const scene = parseXml(fs.readFileSync(path.join(DIR, "INTRO.xml"), "utf8"));
  const env = { pool: createPool(), textPx: setName(scene, name) };
  const canvas = createCanvas(SIZE, SIZE);
  const ctx = canvas.getContext("2d");
  const out = path.join(os.tmpdir(), `introvid_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.mp4`);
  const ffmpeg = spawn(await findFfmpeg(), [
    "-y", "-loglevel", "error",
    "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${SIZE}x${SIZE}`, "-r", String(FPS), "-i", "-",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
    out,
  ]);
  let stderr = "";
  ffmpeg.stderr.on("data", (d) => (stderr += d));
  ffmpeg.stdin.on("error", () => {});
  const done = new Promise((resolve, reject) => {
    ffmpeg.on("error", reject);
    ffmpeg.on("close", (code) => (code === 0 ? resolve() : reject(new Error(stderr.trim() || `ffmpeg keluar ${code}`))));
  });
  done.catch(() => {});
  try {
    const frames = Math.floor((Number(scene.attrs.totalTime) / 1000) * FPS);
    for (let i = 0; i < frames && ffmpeg.exitCode === null; i++) {
      renderFrame(ctx, scene, (i * 1000) / FPS, env);
      const ok = ffmpeg.stdin.write(Buffer.from(canvas.data()));
      if (!ok) await Promise.race([new Promise((r) => ffmpeg.stdin.once("drain", r)), done]);
      await new Promise((r) => setImmediate(r));
    }
    ffmpeg.stdin.end();
    await done;
    return fs.readFileSync(out);
  } finally {
    ffmpeg.kill();
    fs.rmSync(out, { force: true });
  }
}

let queue = Promise.resolve();
export function renderIntro(name) {
  const job = queue.then(() => render(name));
  queue = job.catch(() => {});
  return job;
}
