import fs from "fs";
import os from "os";
import path from "path";
import { spawn, spawnSync } from "child_process";
import { fileURLToPath } from "url";
import { createCanvas, GlobalFonts, Path2D } from "@napi-rs/canvas";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const FONT_FILE = path.join(DIR, "MinecraftTen.ttf");
const FONT_NAME = "Iv3Minecraft";
const FONT_URL = "https://files.catbox.moe/8u85qy.ttf";
const XML_FILE = path.join(DIR, "INTRO.xml");

export const CFG = {
  size: 1080,
  fps: 60,
  bounce: [4.68, 13.35],
  textBounce: [4.46, 12.82],
  glowBlur: 77.55,
  glowPower: 1,
  starBlur: 194.87,
  starSoft: 7,
  shake: null,
  reelDrift: -13.07,
  reelShift: -29.8,
  baseline: 7,
};

const UNIT = 13.71;
const TEXT_SIZE = 64;

const GLYPHS = {
  A: "1111111,1111111,1110111,1110111,1111111,1111111,1110111,1110111,1110111,1110111",
  B: "1111110,1111111,1110111,1110111,1111110,1111110,1110111,1110111,1111111,1111110",
  C: "1111111,1111111,1110000,1110000,1110000,1110000,1110000,1110000,1111111,1111111",
  D: "1111100,1111110,1110111,1110111,1110111,1110111,1110111,1110111,1111110,1111100",
  E: "1111111,1111111,1110000,1110000,1111110,1111110,1110000,1110000,1111111,1111111",
  F: "1111111,1111111,1110000,1110000,1111110,1111110,1110000,1110000,1110000,1110000",
  G: "1111111,1111111,1110000,1110000,1110111,1110111,1110111,1110111,1111111,1111111",
  H: "1110111,1110111,1110111,1110111,1111111,1111111,1110111,1110111,1110111,1110111",
  I: "111,111,111,111,111,111,111,111,111,111",
  J: "0000111,0000111,0000111,0000111,0000111,0000111,1110111,1110111,1111111,1111111",
  K: "1110111,1110111,1110111,1111110,1111100,1111100,1111110,1110111,1110111,1110111",
  L: "1110000,1110000,1110000,1110000,1110000,1110000,1110000,1110000,1111111,1111111",
  M: "111000111,111101111,111111111,111111111,111010111,111000111,111000111,111000111,111000111,111000111",
  N: "111000111,111100111,111100111,111110111,111110111,111011111,111011111,111001111,111001111,111000111",
  O: "1111111,1111111,1110111,1110111,1110111,1110111,1110111,1110111,1111111,1111111",
  P: "1111111,1111111,1110111,1110111,1111111,1111111,1110000,1110000,1110000,1110000",
  Q: "1111111,1111111,1110111,1110111,1110111,1110111,1111111,1111111,0001110,0001111",
  R: "1111111,1111111,1110111,1110111,1111110,1111111,1110111,1110111,1110111,1110111",
  S: "1111111,1111111,1110000,1110000,1111111,1111111,0000111,0000111,1111111,1111111",
  T: "1111111,1111111,0011100,0011100,0011100,0011100,0011100,0011100,0011100,0011100",
  U: "1110111,1110111,1110111,1110111,1110111,1110111,1110111,1110111,1111111,1111111",
  V: "1110111,1110111,1110111,1110111,1110111,1110111,1110111,0111110,0111110,0011100",
  W: "111000111,111000111,111000111,111000111,111000111,111010111,111111111,111111111,111101111,111000111",
  X: "1110111,1110111,1110111,0111110,0011100,0011100,0111110,1110111,1110111,1110111",
  Y: "1110111,1110111,1110111,1110111,1111111,0111110,0011100,0011100,0011100,0011100",
  Z: "1111111,1111111,0000111,0000111,0011111,1111100,1110000,1110000,1111111,1111111",
  0: "1111111,1111111,1110111,1110111,1110111,1110111,1110111,1110111,1111111,1111111",
  1: "11110,11110,01110,01110,01110,01110,01110,01110,11111,11111",
  2: "1111111,1111111,0000111,0000111,1111111,1111111,1110000,1110000,1111111,1111111",
  3: "1111111,1111111,0000111,0000111,0111111,0111111,0000111,0000111,1111111,1111111",
  4: "1110111,1110111,1110111,1110111,1111111,1111111,0000111,0000111,0000111,0000111",
  5: "1111111,1111111,1110000,1110000,1111110,1111111,0000111,0000111,1111111,1111110",
  6: "1111111,1111111,1110000,1110000,1111111,1111111,1110111,1110111,1111111,1111111",
  7: "1111111,1111111,0000111,0000111,0001110,0001110,0011100,0011100,0011100,0011100",
  8: "1111111,1111111,1110111,1110111,0111110,1111111,1110111,1110111,1111111,1111111",
  9: "1111111,1111111,1110111,1110111,1111111,1111111,0000111,0000111,1111111,1111111",
  ".": "000,000,000,000,000,000,000,000,111,111",
  "!": "111,111,111,111,111,111,111,000,111,111",
  "?": "1111111,1111111,0000111,0000111,0011111,0011100,0011100,0000000,0011100,0011100",
  "-": "00000,00000,00000,00000,11111,11111,00000,00000,00000,00000",
  _: "0000000,0000000,0000000,0000000,0000000,0000000,0000000,0000000,1111111,1111111",
  "&": "0111110,1111111,1110111,0111110,0111100,1111111,1110110,1110111,1111111,0111011",
  "+": "00000,00000,00000,00100,11111,11111,00100,00000,00000,00000",
};

const SHAKE_STEP = 1000 / 30;
const SHAKE = [
  [9.7,17.1],[9.3,17.2],[8.7,17.5],[8.0,17.8],[7.7,18.0],[8.0,18.2],[9.0,18.5],[9.7,18.8],
  [10.3,18.9],[10.7,19.0],[11.0,19.1],[11.2,19.1],[11.5,19.3],[11.8,20.0],[12.3,20.8],[12.8,21.3],
  [13.4,21.3],[14.0,21.5],[14.8,21.9],[15.5,21.9],[15.9,21.6],[16.4,21.2],[16.4,20.1],[16.0,18.5],
  [15.4,16.7],[14.5,14.8],[13.2,13.0],[11.9,11.0],[10.5,8.7],[9.1,6.6],[7.8,4.7],[6.7,3.6],
  [5.9,3.0],[5.3,2.7],[5.1,2.6],[5.2,3.0],[5.6,3.8],[6.3,4.7],[7.2,5.8],[8.2,7.2],
  [9.2,8.9],[10.1,10.5],[11.0,12.0],[11.6,13.3],[12.1,14.3],[12.2,15.3],[12.1,16.1],[11.6,16.6],
  [10.9,16.9],[10.0,17.1],[9.1,17.3],[8.0,17.3],[7.0,17.0],[6.1,16.7],[5.3,16.6],[4.7,16.3],
  [4.3,15.7],[3.8,15.3],[3.6,14.8],[3.4,14.2],[3.1,13.4],[2.7,11.9],[2.3,10.4],[1.8,9.3],
  [1.0,7.1],[-0.1,3.8],[-1.3,0.6],[-2.7,-2.4],[-4.1,-5.4],[-5.6,-8.2],[-7.2,-10.6],[-8.6,-12.4],
  [-9.9,-14.1],[-10.8,-15.3],[-11.4,-16.0],[-11.8,-16.0],[-11.8,-15.5],[-11.5,-14.6],[-10.9,-13.0],[-10.1,-11.3],
  [-9.0,-9.9],[-7.8,-8.2],[-6.5,-6.5],[-5.2,-4.8],[-4.0,-3.4],[-3.0,-2.5],[-2.3,-1.8],[-1.8,-1.3],
  [-1.5,-1.1],[-1.4,-1.3],[-1.5,-1.6],[-1.6,-1.8],[-1.8,-2.0],[-1.9,-2.2],[-2.0,-2.2],[-2.0,-2.2],
  [-2.1,-2.0],[-2.1,-1.9],[-2.0,-1.6],[-2.0,-1.2],[-1.9,-0.7],[-1.7,-0.2],[-1.5,0.1],[-1.3,0.4],
  [-1.0,0.6],[-0.8,0.5],[-0.6,0.5],[-0.5,0.4],[-0.5,-0.1],[-0.6,-0.7],[-0.9,-1.3],[-1.4,-1.7],
  [-2.0,-2.3],[-2.9,-2.9],[-3.8,-3.4],[-4.9,-4.0],[-6.1,-4.5],[-7.3,-4.7],[-8.5,-4.8],[-9.6,-4.7],
  [-10.5,-4.5],[-11.2,-4.2],[-11.7,-3.6],[-11.8,-2.8],[-11.5,-1.8],[-10.9,-0.8],[-9.9,0.7],[-8.6,2.2],
  [-7.0,3.7],[-5.2,5.4],[-3.4,7.1],[-1.6,8.9],[0.2,10.6],[1.7,12.1],[3.2,13.3],[4.3,14.3],
  [5.3,15.0],[5.9,15.4],[6.4,15.8],[6.6,16.0],[6.6,15.6],[6.6,15.0],[6.4,14.0],[6.3,13.2],
  [6.1,12.3],[5.8,11.1],[5.3,9.5],[4.5,7.8],[3.4,5.8],[1.9,3.5],[0.3,0.9],[-1.6,-1.7],
  [-3.6,-4.1],[-5.6,-6.5],[-7.5,-8.5],[-9.2,-10.0],[-10.7,-11.0],[-11.8,-11.6],[-12.5,-11.6],[-12.8,-11.5],
  [-12.6,-11.2],[-12.0,-9.8],[-11.0,-7.4],[-9.6,-4.2],[-7.9,-0.7],[-6.0,2.1],[-4.0,2.6],[-1.8,0.6],
  [0.3,-1.9],[2.2,-2.1],[3.8,1.8],[5.2,7.5],[6.2,10.8],[6.6,11.4],[6.6,11.4],[6.6,11.4],
];

const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const lerp = (a, b, q) => a + (b - a) * q;
const span = (p, a, b) => clamp((p - a) / (b - a));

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

const elastic = (p, [decay, omega]) =>
  p <= 0 ? 0 : p >= 1 ? 1 : 1 - Math.exp(-decay * p) * Math.cos(omega * p) + p * Math.exp(-decay) * Math.cos(omega);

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
const nums = (value) => String(value).split(",").map(Number);
const color = (value) => `#${value.slice(3)}`;
const effect = (node, id) => node.kids.find((n) => n.tag === "effect" && n.attrs.id.endsWith(`.${id}`));
const property = (node, name) => node?.kids.find((n) => n.tag === "property" && n.attrs.name === name)?.attrs.value;
const times = (node) => ({ start: Number(node.attrs.startTime), end: Number(node.attrs.endTime) });

function track(node, fallback) {
  if (!node) return () => fallback;
  if (node.attrs.value !== undefined) {
    const fixed = nums(node.attrs.value);
    return () => fixed;
  }
  const keys = node.kids
    .filter((n) => n.tag === "kf")
    .map((n) => ({ t: Number(n.attrs.t), v: nums(n.attrs.v), ease: (n.attrs.e || "").split(" ") }))
    .sort((a, b) => a.t - b.t);
  return (p, bounce) => {
    if (p <= keys[0].t) return keys[0].v;
    const next = keys.findIndex((k) => k.t >= p);
    if (next < 0) return keys[keys.length - 1].v;
    const a = keys[next - 1];
    const b = keys[next];
    let q = span(p, a.t, b.t);
    if (b.ease[0] === "cubicBezier") q = bezier(...b.ease.slice(1).map(Number), q);
    else if (b.ease[0] === "elastic") q = elastic(q, bounce);
    else if (b.ease[0] === "reverse") q = 1 - elastic(1 - q, bounce);
    return a.v.map((v, i) => lerp(v, b.v[i], q));
  };
}

function transformOf(node) {
  const t = child(node, "transform");
  return {
    location: track(child(t, "location"), [0, 0]),
    pivot: track(child(t, "pivot"), [0, 0]),
    scale: track(child(t, "scale"), [1, 1]),
    rotation: track(child(t, "rotation"), [0]),
    opacity: track(child(t, "opacity"), [1]),
  };
}

function wipeOf(node) {
  const fx = effect(node, "wipe2");
  return fx ? [Number(property(fx, "start")), Number(property(fx, "end"))] : null;
}

function readShape(node) {
  const d = child(node, "path")?.attrs.d;
  const blur = effect(node, "gaussianblur");
  const size = property(node, "size");
  return {
    ...times(node),
    ...transformOf(node),
    d,
    reach: d ? Math.max(...d.match(/-?\d+(\.\d+)?/g).map((v) => Math.abs(Number(v)))) : 0,
    blur: blur ? Number(property(blur, "strength")) : 0,
    size: size ? nums(size) : null,
    fill: color(child(node, "fillColor")?.attrs.value || "#ffffffff"),
    wipe: wipeOf(node),
  };
}

function readWords(node) {
  const scene = child(node, "scene");
  const texts = scene.kids.filter((n) => n.tag === "text");
  const reel = texts.find((n) => effect(n, "repeat.line"));
  const landing = texts.find((n) => n !== reel);
  const repeat = effect(reel, "repeat.line");
  const mask = readShape(scene.kids.find((n) => n.attrs.blending === "mask"));
  return {
    wipe: wipeOf(node),
    total: Number(scene.attrs.totalTime),
    width: Number(scene.attrs.width),
    height: Number(scene.attrs.height),
    mask,
    reel: { ...times(reel), ...transformOf(reel), size: Number(reel.attrs.size) },
    copies: Number(property(repeat, "count")),
    spread: nums(property(repeat, "position"))[1],
    landing: { ...times(landing), ...transformOf(landing), size: Number(landing.attrs.size) },
  };
}

function readLetter(node) {
  const scene = child(node, "scene");
  const swap = effect(node, "replacecolor");
  const from = swap && color(property(swap, "oldcolor"));
  const to = swap && color(property(swap, "newcolor"));
  return {
    ...times(node),
    ...transformOf(node),
    total: Number(scene.attrs.totalTime),
    width: Number(scene.attrs.width),
    height: Number(scene.attrs.height),
    layers: scene.kids.map((n) => {
      if (n.tag !== "shape") return { words: readWords(n) };
      const shape = readShape(n);
      return { shape: { ...shape, fill: shape.fill === from ? to : shape.fill } };
    }),
  };
}

function readGroup(node) {
  const scene = child(node, "scene");
  return {
    ...times(node),
    ...transformOf(node),
    width: Number(scene.attrs.width),
    height: Number(scene.attrs.height),
    shapes: scene.kids.filter((n) => n.tag === "shape").map(readShape),
  };
}

let sceneCache = null;
function loadScene() {
  if (sceneCache) return sceneCache;
  const root = parseXml(fs.readFileSync(XML_FILE, "utf8"));
  const data = { width: Number(root.attrs.width), height: Number(root.attrs.height), total: Number(root.attrs.totalTime), layers: [], slots: [], swing: null, shake: 1 };
  for (const node of root.kids) {
    if (node.tag === "camera") {
      const swing = effect(node, "swing2");
      const shake = effect(node, "shake2");
      data.swing = swing && Object.fromEntries(["freq", "a1", "a2", "phase"].map((k) => [k, Number(property(swing, k))]));
      data.shake = shake ? Number(property(shake, "mag")) / 24 : 0;
    }
    if (node.tag !== "embedScene") continue;
    const items = child(node, "scene").kids;
    if (items.every((n) => n.tag === "shape")) data.layers.push({ type: "stars", group: readGroup(node) });
    else {
      const blur = effect(node, "gaussianblur");
      data.layers.push({ type: "letters", blur: blur ? Number(property(blur, "strength")) : 0 });
      data.slots = items.filter((n) => n.tag === "embedScene").map(readLetter);
    }
  }
  sceneCache = data;
  return data;
}

function sprite({ d, reach }, scale, sigma) {
  const small = sigma > 30 ? 0.125 : sigma > 6 ? 0.25 : 1;
  const pad = sigma * 3 + 4;
  const w = Math.ceil((reach * scale + pad) * 2 * small);
  const h = w;
  const flat = createCanvas(w, h);
  const shape = flat.getContext("2d");
  shape.translate(w / 2, h / 2);
  shape.scale(scale * small, scale * small);
  shape.fillStyle = "#ffffff";
  shape.fill(new Path2D(d));
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext("2d");
  if (sigma > 0) ctx.filter = `blur(${(sigma * small).toFixed(2)}px)`;
  ctx.drawImage(flat, 0, 0);
  return { canvas, w: w / small, h: h / small };
}

const stamp = (ctx, s) => ctx.drawImage(s.canvas, -s.w / 2, -s.h / 2, s.w, s.h);

function createStars(cfg, out) {
  const cache = new Map();
  return (shape, scale) => {
    const key = `${scale.toFixed(4)}:${shape.blur}:${shape.d}`;
    if (!cache.has(key)) {
      const sigma = shape.blur ? cfg.starBlur * shape.blur * scale : Math.min(cfg.starSoft, 22 * scale);
      cache.set(key, sprite(shape, scale * out, sigma * out));
    }
    return cache.get(key);
  };
}

function drawStars(ctx, group, t, stars, out) {
  const local = t - group.start;
  if (local < 0 || t >= group.end) return;
  const p = local / (group.end - group.start);
  const [x, y] = group.location(p);
  const [px, py] = group.pivot(p);
  const [size] = group.scale(p);
  ctx.save();
  ctx.translate(x + px, y + py);
  ctx.rotate((group.rotation(p)[0] * Math.PI) / 180);
  for (const shape of group.shapes) {
    const q = local / (shape.end - shape.start);
    const [sx, sy] = shape.location(q);
    const [alpha] = shape.opacity(q);
    if (alpha <= 0) continue;
    const art = stars(shape, size * shape.scale(q)[0]);
    ctx.save();
    ctx.translate(size * (sx - group.width / 2 - px), size * (sy - group.height / 2 - py));
    ctx.rotate((shape.rotation(q)[0] * Math.PI) / 180);
    ctx.scale(1 / out, 1 / out);
    ctx.globalAlpha = alpha;
    stamp(ctx, art);
    ctx.restore();
  }
  ctx.restore();
}

let fontState = null;
function fitFont() {
  const ctx = createCanvas(8, 8).getContext("2d");
  ctx.font = `100px ${FONT_NAME}`;
  const m = ctx.measureText("E");
  const cap = (m.actualBoundingBoxAscent + m.actualBoundingBoxDescent) / 100;
  if (!(cap > 0)) throw new Error("Font tidak bisa dibaca");
  fontState = { size: (UNIT * 10) / cap };
}

export async function loadFont() {
  if (fontState) return true;
  try {
    let source = fs.existsSync(FONT_FILE) ? fs.readFileSync(FONT_FILE) : null;
    if (!source) {
      const res = await fetch(FONT_URL, { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      source = Buffer.from(await res.arrayBuffer());
    }
    if (!GlobalFonts.register(source, FONT_NAME)) throw new Error("Font tidak bisa dibaca");
    fitFont();
    return true;
  } catch (err) {
    console.warn("[INTROVID3] font gagal dimuat, pakai huruf bawaan:", err?.message || err);
    return false;
  }
}

function glyphPath(ch) {
  const rows = (GLYPHS[ch] || GLYPHS["?"]).split(",");
  const cols = rows[0].length;
  const unit = Math.min(UNIT, (UNIT * 7.6) / cols);
  const shape = new Path2D();
  rows.forEach((row, y) => {
    for (const run of row.matchAll(/1+/g)) {
      shape.rect((run.index - cols / 2) * unit, (y - 5) * UNIT, run[0].length * unit, UNIT + 0.6);
    }
  });
  return shape;
}

function glyphPainter(char) {
  const upper = char.toUpperCase();
  const font = fontState;
  if (!font) {
    const shape = glyphPath(upper);
    return (ctx, y) => {
      ctx.translate(0, y);
      ctx.fill(shape);
      ctx.translate(0, -y);
    };
  }
  return (ctx, y) => {
    ctx.font = `${font.size}px ${FONT_NAME}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    const m = ctx.measureText(upper);
    const middle = (m.actualBoundingBoxDescent - m.actualBoundingBoxAscent) / 2;
    ctx.fillText(upper, 0, y - middle, 108);
  };
}

const TILE_W = 150;
const TILE_H = 380;

function createTile(out) {
  const canvas = createCanvas(Math.ceil(TILE_W * out), Math.ceil(TILE_H * out));
  return { canvas, ctx: canvas.getContext("2d") };
}

function begin(tile, out) {
  const { canvas, ctx } = tile;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(out, 0, 0, out, (TILE_W / 2) * out, (TILE_H / 2) * out);
  return ctx;
}

function wipe(ctx, [from, to], height) {
  const fill = ctx.createLinearGradient(0, -height / 2, 0, height / 2);
  fill.addColorStop(0, "rgba(0,0,0,0)");
  fill.addColorStop(from, "#000");
  fill.addColorStop(to, "#000");
  fill.addColorStop(1, "rgba(0,0,0,0)");
  ctx.globalCompositeOperation = "destination-in";
  ctx.fillStyle = fill;
  ctx.fillRect(-TILE_W / 2, -TILE_H / 2, TILE_W, TILE_H);
  ctx.globalCompositeOperation = "source-over";
}

const paste = (ctx, tile) => ctx.drawImage(tile.canvas, -TILE_W / 2, -TILE_H / 2, TILE_W, TILE_H);

function paintGlyph(ctx, letter, y, size) {
  ctx.save();
  ctx.translate(0, y);
  ctx.scale(size / TEXT_SIZE, size / TEXT_SIZE);
  letter.paint(ctx, 0);
  ctx.restore();
}

function drawWords(env, ctx, letter, words, time) {
  const { out, text, cfg } = env;
  const { reel, landing, mask } = words;
  const [halfW, halfH] = mask.size;
  const [mx, my] = mask.location(0);
  const zero = words.height / 2 + cfg.baseline;
  const reach = halfH + UNIT * 5;
  const paper = begin(text, out);
  paper.save();
  paper.beginPath();
  paper.rect(mx - words.width / 2 - halfW, my - words.height / 2 - halfH, halfW * 2, halfH * 2);
  paper.clip();
  paper.fillStyle = "#ffffff";

  if (time >= reel.start && time < reel.end) {
    const p = (time - reel.start) / (reel.end - reel.start);
    const y = reel.location(p)[1] - zero + cfg.reelShift + cfg.reelDrift * p;
    const gap = words.spread / (words.copies - 1);
    paper.globalAlpha = reel.opacity(p)[0];
    for (let k = 0; k < words.copies; k++) {
      const at = y + k * gap;
      if (Math.abs(at) < reach) paintGlyph(paper, letter, at, reel.size);
    }
    paper.globalAlpha = 1;
  }
  if (time >= landing.start && time < landing.end) {
    const p = (time - landing.start) / (landing.end - landing.start);
    const y = landing.location(p, cfg.textBounce)[1] - zero;
    if (Math.abs(y) < reach) paintGlyph(paper, letter, y, landing.size);
  }

  paper.restore();
  if (words.wipe) wipe(paper, words.wipe, halfH * 2);
  paste(ctx, text);
}

function drawLetter(env, letter, local) {
  const { out, tile, flash } = env;
  const { slot } = letter;
  const inner = Math.min(local, slot.total - 2);
  const ctx = begin(tile, out);

  for (const { shape, words } of slot.layers) {
    if (words) {
      drawWords(env, ctx, letter, words, Math.min(inner, words.total - 1));
      continue;
    }
    if (inner < shape.start || inner >= shape.end) continue;
    const p = (inner - shape.start) / (shape.end - shape.start);
    const [x, y] = shape.location(p);
    const [halfW, halfH] = shape.size;
    const [alpha] = shape.opacity(p);
    const target = shape.wipe ? begin(flash, out) : ctx;
    target.fillStyle = shape.fill;
    target.fillRect(x - slot.width / 2 - halfW, y - slot.height / 2 - halfH, halfW * 2, halfH * 2);
    if (shape.wipe) {
      wipe(target, shape.wipe, halfH * 2);
      ctx.globalAlpha = alpha;
      paste(ctx, flash);
      ctx.globalAlpha = 1;
    }
  }
}

function placeLetter(env, target, letter, t) {
  const { slot, fit } = letter;
  const local = t - letter.start;
  const life = slot.end - slot.start;
  if (local < 0 || local >= life) return;
  const p = local / life;
  const [alpha] = slot.opacity(p);
  if (alpha <= 0) return;

  const y = slot.location(p, env.cfg.bounce)[1] - slot.location(0.5)[1];
  const [scale] = slot.scale(p);
  const [px, py] = slot.pivot(p);

  drawLetter(env, letter, local);
  target.save();
  target.translate(letter.x + px * fit, letter.y + py * fit + y);
  target.scale(fit * scale, fit * scale);
  target.globalAlpha = alpha;
  target.translate(-px, -py);
  paste(target, env.tile);
  target.restore();
}

function layout(data, name) {
  const chars = Array.from(name);
  const n = chars.length;
  const { slots } = data;
  const count = slots.length;
  const home = slots.map((slot) => slot.location(0.5));
  const [firstX, firstY] = home[0];
  const [lastX, lastY] = home[count - 1];
  const pitch = (lastX - firstX) / (count - 1);
  const slope = (lastY - firstY) / (lastX - firstX);
  const fit = Math.min(1, count / n);
  const middle = n > count ? data.width / 2 : (firstX + lastX) / 2;
  const lead = slots[count - 1].start;
  const letters = [];
  let lastStart = 0;
  chars.forEach((char, i) => {
    const index = n <= count ? i : Math.round((i * (count - 1)) / (n - 1));
    const slot = slots[index];
    const start = n <= count ? slot.start : Math.round((i * lead) / (n - 1));
    lastStart = start;
    if (char === " ") return;
    const x = n === count ? home[i][0] : middle + (i - (n - 1) / 2) * pitch * fit;
    const y = n === count ? home[i][1] : firstY + (x - firstX) * slope;
    letters.push({ x, y, fit, start, slot, paint: glyphPainter(char) });
  });
  const life = slots[count - 1].end - lead;
  const tail = data.total - lead - life;
  const starsEnd = Math.max(0, ...data.layers.filter((l) => l.type === "stars").map((l) => l.group.end));
  const duration = Math.max(lastStart + life + tail, starsEnd + tail);
  return { letters, duration };
}

export function camera(data, cfg, t) {
  const { swing, shake } = data;
  const turn = swing ? swing.a1 + ((swing.a2 - swing.a1) * (Math.sin(Math.PI * swing.freq * (t / 1000) + swing.phase) + 1)) / 2 : 0;
  const angle = (-turn * Math.PI) / 180;
  const table = cfg.shake || SHAKE;
  const at = clamp(t / SHAKE_STEP, 0, table.length - 1);
  const i = Math.floor(at);
  const q = at - i;
  const [x0, y0] = table[i];
  const [x1, y1] = table[Math.min(i + 1, table.length - 1)];
  return { angle, x: lerp(x0, x1, q) * shake, y: lerp(y0, y1, q) * shake };
}

export function createRenderer(name, options = {}) {
  const cfg = { ...CFG, ...options };
  const data = loadScene();
  const out = cfg.size / data.width;
  const canvas = createCanvas(cfg.size, cfg.size);
  const ctx = canvas.getContext("2d");
  const row = createCanvas(cfg.size, cfg.size);
  const rowCtx = row.getContext("2d");
  const quarter = createCanvas(Math.ceil(cfg.size / 4), Math.ceil(cfg.size / 4));
  const quarterCtx = quarter.getContext("2d");
  const stars = createStars(cfg, out);
  const env = { out, cfg, tile: createTile(out), flash: createTile(out), text: createTile(out) };
  const { letters, duration } = layout(data, name);

  const place = (target, cam) => {
    target.setTransform(out, 0, 0, out, 0, 0);
    target.translate(data.width / 2 + cam.x, data.height / 2 + cam.y);
    target.rotate(cam.angle);
    target.translate(-data.width / 2, -data.height / 2);
  };

  const frame = (t) => {
    const cam = camera(data, cfg, t);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, cfg.size, cfg.size);

    rowCtx.setTransform(1, 0, 0, 1, 0, 0);
    rowCtx.clearRect(0, 0, cfg.size, cfg.size);
    place(rowCtx, cam);
    for (const letter of letters) placeLetter(env, rowCtx, letter, t);

    for (const layer of data.layers) {
      if (layer.type === "stars") {
        place(ctx, cam);
        drawStars(ctx, layer.group, t, stars, out);
        continue;
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (!layer.blur) {
        ctx.drawImage(row, 0, 0);
        continue;
      }
      quarterCtx.clearRect(0, 0, quarter.width, quarter.height);
      quarterCtx.filter = `blur(${((cfg.glowBlur * layer.blur * out) / 4).toFixed(2)}px)`;
      quarterCtx.drawImage(row, 0, 0, cfg.size / 4, cfg.size / 4);
      quarterCtx.filter = "none";
      ctx.globalAlpha = cfg.glowPower;
      ctx.drawImage(quarter, 0, 0, cfg.size, cfg.size);
      ctx.globalAlpha = 1;
    }
    return canvas;
  };

  return { frame, duration, size: cfg.size, fps: cfg.fps };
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

async function render(name, options) {
  await loadFont();
  const { frame, duration, size, fps } = createRenderer(name, options);
  const out = path.join(os.tmpdir(), `introvid3_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.mp4`);
  const ffmpeg = spawn(await findFfmpeg(), [
    "-y", "-loglevel", "error",
    "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${size}x${size}`, "-r", String(fps), "-i", "-",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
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
    const frames = Math.floor((duration / 1000) * fps);
    for (let i = 0; i < frames && ffmpeg.exitCode === null; i++) {
      const pixels = Buffer.from(frame((i * 1000) / fps).data());
      if (!ffmpeg.stdin.write(pixels)) await Promise.race([new Promise((r) => ffmpeg.stdin.once("drain", r)), done]);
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
export function renderIntro3(name, options) {
  const job = queue.then(() => render(name, options));
  queue = job.catch(() => {});
  return job;
}
