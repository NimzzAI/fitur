import fs from "fs";
import os from "os";
import path from "path";
import { spawn, spawnSync } from "child_process";
import { fileURLToPath } from "url";
import { createCanvas, GlobalFonts, Path2D } from "@napi-rs/canvas";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const FONTS = {
  Iv2Name: "https://files.catbox.moe/0u8u6s.TTF",
  Iv2Script: "https://files.catbox.moe/7lfsny.ttf",
  Iv2Label: "https://files.catbox.moe/7lfsny.ttf",
};
const WIDTH = 960;
const HEIGHT = 540;
const FPS = 24;
const SPEED = 0.7;
const K = WIDTH / 1920;
const TEXT_PX = 2.6;
const MAX_NAME_WIDTH = 820;
const LETTER_GAP = 16;
const SUBTITLE_CAP = 0.72;
const SUBTITLE_BODY = 0.46;
const SUBTITLE_MAX_WIDTH = 560;
const BLUR = 22;
const BORDER_COLOR = "#ffffff";
const LAYERS = new Set(["embedScene", "shape", "text"]);

function parseXml(source) {
  const root = { tag: "root", attrs: {}, kids: [], text: "" };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<\/([\w.-]+)\s*>|<([\w.-]+)((?:\s+[\w:.-]+="[^"]*")*)\s*(\/?)>|([^<]+)/g;
  for (const [, close, open, rawAttrs, selfClose, text] of source.matchAll(re)) {
    const top = stack[stack.length - 1];
    if (close) stack.pop();
    else if (open) {
      const attrs = {};
      for (const [, k, v] of rawAttrs.matchAll(/([\w:.-]+)="([^"]*)"/g)) attrs[k] = v.replace(/&amp;/g, "&");
      const node = { tag: open, attrs, kids: [], text: "" };
      top.kids.push(node);
      if (!selfClose) stack.push(node);
    } else if (text && text.trim()) top.text += text;
  }
  return root.kids.find((n) => n.tag === "scene");
}

const child = (node, tag) => node?.kids.find((n) => n.tag === tag);
const nums = (v) => String(v).split(",").map(Number);

function bezier(x1, y1, x2, y2, p) {
  const at = (a, b, s) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 18; i++) {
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

const effect = (layer, name) => layer.kids.find((n) => n.tag === "effect" && n.attrs.id.endsWith(`.${name}`));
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

const transform = (layer, name, p, fallback) => value(child(child(layer, "transform"), name), p, fallback);

function applyTransform(ctx, layer, p) {
  const [x, y] = transform(layer, "location", p, [0, 0]);
  const [px, py] = transform(layer, "pivot", p, [0, 0]);
  const [r] = transform(layer, "rotation", p, [0]);
  const [sx, sy] = transform(layer, "scale", p, [1, 1]);
  const shake = effect(layer, "shake2");
  const swing = effect(layer, "swing2");
  let angle = r;
  let dx = 0;
  let dy = 0;
  const seconds = (p * (Number(layer.attrs.endTime) - Number(layer.attrs.startTime))) / 1000;
  if (swing) {
    const a1 = prop(swing, "a1", p, [0])[0];
    const a2 = prop(swing, "a2", p, [0])[0];
    angle += a1 + ((a2 - a1) * (Math.sin(2 * Math.PI * prop(swing, "freq", p, [1])[0] * seconds) + 1)) / 2;
  }
  if (shake) {
    const mag = prop(shake, "mag", p, [0])[0];
    const wave = 2 * Math.PI * prop(shake, "freq", p, [1])[0] * seconds;
    const direction = (prop(shake, "angle", p, [0])[0] * Math.PI) / 180;
    const along = Math.sin(wave) * mag;
    const side = Math.sin(wave * 2) * mag * prop(shake, "slack", p, [0])[0];
    dx = along * Math.cos(direction) - side * Math.sin(direction);
    dy = along * Math.sin(direction) + side * Math.cos(direction);
  }
  ctx.translate(x + px + dx, y + py + dy);
  ctx.rotate((angle * Math.PI) / 180);
  ctx.scale(sx, sy);
  ctx.translate(-px, -py);
}

const free = [];
const used = [];

function createLayer() {
  const canvas = free.pop() || createCanvas(WIDTH, HEIGHT);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.filter = "none";
  ctx.clearRect(0, 0, WIDTH, HEIGHT);
  used.push(canvas);
  return { canvas, ctx };
}

const releaseLayers = () => free.push(...used.splice(0));

function paintOver(buffer, fill) {
  const { ctx } = buffer;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = "source-in";
  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.restore();
}

function tint(buffer, layer, matrix, row) {
  const gradient = child(layer, "gradient");
  if (layer.attrs.fillType !== "gradient" || !gradient) {
    paintOver(buffer, color(child(layer, "fillColor")?.attrs.value));
    return;
  }
  const { ctx } = buffer;
  ctx.save();
  ctx.setTransform(matrix);
  const fill = ctx.createLinearGradient(row[0], 500, row[1], 680);
  fill.addColorStop(0, color(gradient.attrs.startColor));
  fill.addColorStop(1, color(gradient.attrs.endColor));
  ctx.globalCompositeOperation = "source-in";
  ctx.fillStyle = fill;
  ctx.fillRect(-4000, -4000, 10000, 10000);
  ctx.restore();
}

function drawRays(ctx, buffer, rays) {
  const glow = createLayer();
  glow.ctx.drawImage(buffer.canvas, 0, 0);
  paintOver(glow, color(rays.kids.find((n) => n.attrs.name === "fillColor")?.attrs.value));
  const strength = prop(rays, "strength", 0, [0.25])[0];
  for (let i = 5; i >= 1; i--) {
    const s = 1 + (strength * i) / 4;
    ctx.globalAlpha = 0.5 * (1 - i / 7);
    ctx.drawImage(glow.canvas, (WIDTH - WIDTH * s) / 2, (HEIGHT - HEIGHT * s) / 2, WIDTH * s, HEIGHT * s);
  }
  ctx.globalAlpha = 1;
}

function drawBorder(ctx, buffer, width) {
  const silhouette = createLayer();
  silhouette.ctx.drawImage(buffer.canvas, 0, 0);
  paintOver(silhouette, BORDER_COLOR);
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    ctx.drawImage(silhouette.canvas, Math.cos(a) * width, Math.sin(a) * width);
  }
}

function drawShape(ctx, layer, p) {
  ctx.fillStyle = color(child(layer, "fillColor")?.attrs.value);
  const size = prop(layer, "size", p, null);
  if (size) {
    ctx.fillRect(-size[0], -size[1], size[0] * 2, size[1] * 2);
    return;
  }
  const d = child(layer, "path")?.attrs.d;
  if (d) ctx.fill(new Path2D(d));
}

const family = (layer) => {
  const font = layer.attrs.font || "";
  if (font.includes("ROMANTIC")) return "Iv2Name";
  if (font.includes("Arizonia")) return "Iv2Script";
  return "Iv2Label";
};

function drawText(ctx, layer, env) {
  const text = child(layer, "content")?.text || "";
  const face = family(layer);
  const px = face === "Iv2Script" ? env.subPx : Number(layer.attrs.size) * (face === "Iv2Name" ? env.namePx : TEXT_PX);
  ctx.font = `${px}px ${family(layer)}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = layer.attrs.align === "left" ? "left" : "center";
  const x = layer.attrs.align === "left" ? -Number(layer.attrs.wrapWidth || 512) / 2 : 0;
  const gradient = child(layer, "gradient");
  if (layer.attrs.fillType === "gradient" && gradient) {
    const width = ctx.measureText(text).width;
    const fill = ctx.createLinearGradient(x, -px / 2, x + width, px / 2);
    fill.addColorStop(0, color(gradient.attrs.startColor));
    fill.addColorStop(1, color(gradient.attrs.endColor));
    ctx.fillStyle = fill;
  } else ctx.fillStyle = color(child(layer, "fillColor")?.attrs.value);
  ctx.fillText(text, x, 0);
}

function drawScene(ctx, scene, time, env) {
  const total = Number(scene.attrs.totalTime);
  let t = time;
  if (scene.attrs.retime === "loop") t = ((time % total) + total) % total;
  if (scene.attrs.retime === "freeze") t = Math.min(time, total - 1);
  for (const layer of scene.kids.filter((n) => LAYERS.has(n.tag))) {
    const { on, p, start } = timing(layer, t);
    if (!on) continue;
    const alpha = transform(layer, "opacity", p, [1])[0];
    const blend = layer.attrs.blending;
    if (alpha <= 0 && !blend) continue;
    const group = layer.tag === "embedScene";
    const inner = group ? child(layer, "scene") : null;
    const blur = effect(layer, "gaussianblur");
    const rays = effect(layer, "rays");
    const border = child(layer, "border");
    const tinted = group && (layer.attrs.fillType === "color" || layer.attrs.fillType === "gradient");
    const masked = inner?.kids.some((n) => n.attrs.blending);
    const buffered = group && (blur || rays || border || tinted || masked || blend || alpha < 1);
    const buffer = buffered || blend ? createLayer() : null;
    const target = buffer ? buffer.ctx : ctx;

    target.save();
    target.setTransform(ctx.getTransform());
    if (layer.attrs.parent) target.translate(Number(scene.attrs.width) / 2, Number(scene.attrs.height) / 2);
    applyTransform(target, layer, p);
    if (!buffer) target.globalAlpha *= alpha;
    let matrix = null;
    if (group) {
      target.translate(-Number(inner.attrs.width) / 2, -Number(inner.attrs.height) / 2);
      matrix = target.getTransform();
      drawScene(target, inner, t - start + Number(layer.attrs.inTime || 0), env);
    } else if (layer.tag === "shape") drawShape(target, layer, p);
    else drawText(target, layer, env);
    target.restore();

    if (!buffer) continue;
    if (tinted) tint(buffer, layer, matrix, env.row);
    let source = buffer;
    if (border) {
      source = createLayer();
      const [scale] = transform(layer, "scale", p, [1, 1]);
      drawBorder(source.ctx, buffer, Number(child(border, "size").attrs.value) * scale * K * 0.55);
      source.ctx.drawImage(buffer.canvas, 0, 0);
    }
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (rays) drawRays(ctx, source, rays);
    ctx.globalAlpha = Math.max(0, alpha);
    if (blend === "mask") ctx.globalCompositeOperation = "destination-in";
    if (blur) ctx.filter = `blur(${(prop(blur, "strength", p, [0])[0] * BLUR * K).toFixed(1)}px)`;
    ctx.drawImage(source.canvas, 0, 0);
    ctx.restore();
  }
}

const isName = (node) => node.tag === "text" && (node.attrs.font || "").includes("ROMANTIC");
const location = (layer) => child(child(layer, "transform"), "location");
const keyNodes = (node) => (node.attrs.value !== undefined ? [[node.attrs, "value"]] : node.kids.map((k) => [k.attrs, "v"]));
const finalX = (layer) => transform(layer, "location", 1, [0, 0])[0];
const moveX = (layer, dx, dy = 0) => {
  for (const [attrs, key] of keyNodes(location(layer))) {
    const [x, y, z] = nums(attrs[key]);
    attrs[key] = [x + dx, y + dy, z].join(",");
  }
};

function setTexts(scene, { name, subtitle, role }) {
  const measure = createCanvas(16, 16).getContext("2d");
  measure.textBaseline = "middle";
  measure.textAlign = "center";
  const chars = Array.from(name);
  const result = { namePx: TEXT_PX, subPx: 32 * TEXT_PX, row: [720, 1260] };
  let edges = { left: 0, right: 0, bottom: 620, height: 120 };

  const relative = (layer) => (Number(layer.attrs.size) * transform(layer, "scale", 1, [1, 1])[0]) / 64;
  const metrics = (font, text) => {
    measure.font = font;
    const m = measure.measureText(text);
    return {
      width: m.width / 100,
      left: m.actualBoundingBoxLeft / 100,
      right: m.actualBoundingBoxRight / 100,
      ascent: m.actualBoundingBoxAscent / 100,
      descent: m.actualBoundingBoxDescent / 100,
    };
  };
  const glyph = (layer, char) => {
    const k = relative(layer);
    const m = metrics(`${100 * k}px Iv2Name`, char);
    if (char === " ") return { ...m, left: 0.15 * k, right: 0.15 * k };
    return m;
  };

  const layout = (letters) => {
    const original = letters.map((l) => glyph(l, child(l, "content").text));
    const sum = original.reduce((a, g) => a + g.width, 0);
    const span = finalX(letters.at(-1)) - finalX(letters[0]);
    const unit = sum - original[0].width / 2 - original.at(-1).width / 2;
    let size = Math.max(100, Math.min(260, span / (unit || 1)));
    const origLeft = finalX(letters[0]) - (original[0].width * size) / 2;
    const origRight = finalX(letters.at(-1)) + (original.at(-1).width * size) / 2;
    const center = origLeft + (sum * size) / 2;
    const picked = chars.map((_, i) => (i === 0 ? letters[0] : letters[((i - 1) % (letters.length - 1)) + 1]));
    const glyphs = chars.map((c, i) => glyph(picked[i], c));
    const ink = glyphs.reduce((a, g) => a + g.left + g.right, 0);
    const gaps = LETTER_GAP * (chars.length - 1);
    if (ink * size + gaps > MAX_NAME_WIDTH) size = (MAX_NAME_WIDTH - gaps) / ink;
    const width = ink * size + gaps;
    const lastStart = Number(letters.at(-1).attrs.startTime);
    let cursor = center - width / 2;
    let bottom = 0;
    const made = chars.map((c, i) => {
      const copy = structuredClone(picked[i]);
      const x = cursor + glyphs[i].left * size;
      const y = i ? 560 : 552;
      cursor += (glyphs[i].left + glyphs[i].right) * size + LETTER_GAP;
      if (c !== " ") bottom = Math.max(bottom, y + glyphs[i].descent * size);
      if (chars.length > letters.length) copy.attrs.startTime = String(Math.round((i * lastStart) / (chars.length - 1)));
      child(copy, "content").text = c;
      moveX(copy, x - finalX(picked[i]), y - transform(picked[i], "location", 1, [0, 0])[1]);
      return copy;
    });
    const capital = glyph(letters[0], "N");
    result.namePx = size / 64;
    result.row = [center - width / 2, center + width / 2];
    edges = {
      left: center - width / 2 - origLeft,
      right: center + width / 2 - origRight,
      bottom,
      height: (capital.ascent + capital.descent) * size,
    };
    return made;
  };

  const walk = (node) => {
    const letters = node.kids.filter(isName);
    if (letters.length > 1) {
      const made = layout(letters);
      const at = node.kids.indexOf(letters[0]);
      node.kids = node.kids.filter((n) => !isName(n));
      node.kids.splice(at, 0, ...made.filter((_, i) => chars[i] !== " "));
    }
    node.kids.filter((n) => !isName(n)).forEach(walk);
  };
  walk(scene);

  const cap = metrics("100px Iv2Script", "E");
  const body = metrics("100px Iv2Script", "o");
  const script = metrics("100px Iv2Script", subtitle);
  let subPx = Math.max(
    (edges.height * SUBTITLE_CAP) / (cap.ascent + cap.descent || 1),
    (edges.height * SUBTITLE_BODY) / (body.ascent + body.descent || 1),
  );
  subPx = Math.min(subPx, 240, SUBTITLE_MAX_WIDTH / (script.width || 1));
  result.subPx = subPx;
  const subWidth = script.width * subPx;
  const subX = result.row[1] + 40 - subWidth;
  const subY = edges.bottom + script.ascent * subPx + 38;

  const signature = (node) => {
    const signed = node.kids.some((n) => n.tag === "text" && !isName(n));
    for (const item of node.kids) {
      if (item.tag === "text" && !isName(item)) {
        child(item, "content").text = family(item) === "Iv2Script" ? subtitle : role;
        const wrap = Number(item.attrs.wrapWidth || 512);
        moveX(item, subX + wrap / 2 - finalX(item), subY - transform(item, "location", 1, [0, 0])[1]);
      } else if (item.tag === "shape" && signed) {
        const spot = location(item);
        const [x] = nums(spot.attrs.value);
        moveX(item, x < 1035 ? edges.left - 110 : edges.right + 40);
      }
      signature(item);
    }
  };
  signature(scene);
  return result;
}

async function download(url) {
  const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`Gagal unduh font (${res.status}): ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

let fonts;
function loadFonts() {
  fonts ||= (async () => {
    await Promise.all(
      Object.entries(FONTS).map(async ([alias, url]) => {
        if (!GlobalFonts.register(await download(url), alias)) throw new Error(`Font tidak bisa dibaca: ${url}`);
      }),
    );
  })().catch((err) => {
    fonts = null;
    throw err;
  });
  return fonts;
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

async function render(options) {
  await loadFonts();
  const speed = Math.max(0.4, Math.min(1.5, options.speed || SPEED));
  const scene = parseXml(fs.readFileSync(path.join(DIR, "INTRO.xml"), "utf8"));
  const env = setTexts(scene, options);
  const canvas = createCanvas(WIDTH, HEIGHT);
  const ctx = canvas.getContext("2d");
  const out = path.join(os.tmpdir(), `introvid2_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.mp4`);
  const ffmpeg = spawn(await findFfmpeg(), [
    "-y", "-loglevel", "error",
    "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${WIDTH}x${HEIGHT}`, "-r", String(FPS), "-i", "-",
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
    const frames = Math.floor((Number(scene.attrs.totalTime) / 1000 / speed) * FPS);
    for (let i = 0; i < frames && ffmpeg.exitCode === null; i++) {
      ctx.fillStyle = color(scene.attrs.bgcolor);
      ctx.fillRect(0, 0, WIDTH, HEIGHT);
      ctx.save();
      ctx.scale(K, K);
      drawScene(ctx, scene, ((i * 1000) / FPS) * speed, env);
      ctx.restore();
      const frame = Buffer.from(canvas.data());
      releaseLayers();
      const ok = ffmpeg.stdin.write(frame);
      if (!ok) await Promise.race([new Promise((r) => ffmpeg.stdin.once("drain", r)), done]);
      await new Promise((r) => setImmediate(r));
    }
    ffmpeg.stdin.end();
    await done;
    return fs.readFileSync(out);
  } finally {
    releaseLayers();
    free.length = 0;
    ffmpeg.kill();
    fs.rmSync(out, { force: true });
  }
}

let queue = Promise.resolve();
export function renderIntro2(options) {
  const job = queue.then(() => render(options));
  queue = job.catch(() => {});
  return job;
}
