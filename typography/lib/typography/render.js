import fs from "fs";
import os from "os";
import path from "path";
import { spawn, spawnSync } from "child_process";
import { Worker, isMainThread, parentPort, workerData } from "worker_threads";
import { fileURLToPath } from "url";
import { createCanvas, GlobalFonts, loadImage } from "@napi-rs/canvas";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const CACHE = path.join(DIR, "cache");

const FONTS = {
  "times new roman.ttf": ["TypoSerif", "https://files.catbox.moe/tr7up9.ttf"],
  "times new roman italic.ttf": ["TypoItalic", "https://files.catbox.moe/erz3yc.ttf"],
  "HeadingNowTrial-16Bold.ttf": ["TypoHeading", "https://cdn.nekohime.site/file/g6kegroe.ttf"],
};

const SCENE = 1080;
const CENTER = SCENE / 2;
const CAMERA = CENTER / Math.tan(Math.PI / 6);
const TEXT_UNIT = 3.09;
const DEPTH_BLUR = 80;
const FLASH_BLUR = 55;
const FLIP_CAMERA = 2200;
const CARD_PX = 900;
const LEAF = new Set(["text", "shape", "embedScene"]);
const REVEAL_MS = {
  10095498: 540, 10095499: 540, 10095501: 540, 10095502: 540, 10095505: 540, 10095545: 540,
  10095512: 2350, 10095528: 1200, 10095530: 1300, 10095542: 640,
};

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
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));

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
    if (p > b.t) continue;
    let q = (p - a.t) / (b.t - a.t || 1);
    if (b.e?.startsWith("cubicBezier")) q = bezier(...b.e.split(" ").slice(1).map(Number), q);
    return a.v.map((v, j) => v + (b.v[j] - v) * q);
  }
  return keys[keys.length - 1].v;
}

const effects = (layer, name) => layer.kids.filter((n) => n.tag === "effect" && n.attrs.id.endsWith(`.${name}`));
const effect = (layer, name) => effects(layer, name)[0];
const propNode = (node, name) => node?.kids.find((n) => n.tag === "property" && n.attrs.name === name);
const prop = (node, name, p, fallback = 0) => value(propNode(node, name), p, [fallback])[0];
const transform = (layer, name, p, fallback) => value(child(child(layer, "transform"), name), p, fallback);
const progress = (layer, t) => {
  const start = Number(layer.attrs.startTime || 0);
  return (t - start) / (Number(layer.attrs.endTime || 0) - start || 1);
};

function color(hex = "#ffffffff") {
  const [a, r, g, b] = [1, 3, 5, 7].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgba(${r},${g},${b},${a / 255})`;
}

function worldOf(layer, t, byId) {
  const p = progress(layer, t);
  const [x, y, z = 0] = transform(layer, "location", p, [0, 0, 0]);
  const [rot] = transform(layer, "rotation", p, [0]);
  const [sx, sy] = transform(layer, "scale", p, [1, 1]);
  const parent = byId.get(layer.attrs.parent);
  if (!parent) return { x, y, z, rot, sx, sy };
  const up = worldOf(parent, t, byId);
  const a = (up.rot * Math.PI) / 180;
  const lx = x * up.sx;
  const ly = y * up.sy;
  return {
    x: up.x + lx * Math.cos(a) - ly * Math.sin(a),
    y: up.y + lx * Math.sin(a) + ly * Math.cos(a),
    z: up.z + z,
    rot: up.rot + rot,
    sx: up.sx * sx,
    sy: up.sy * sy,
  };
}

const sprites = new Map();
let spritePixels = 0;

function drawGlyph(ctx, c, x, y, family, px, unit) {
  const screen = px * unit;
  if (screen > 1100 || !c.trim()) return void ctx.fillText(c, x, y);
  const size = Math.ceil(2 ** (Math.ceil(Math.log2(Math.max(screen, 16)) * 3) / 3));
  const font = `${size}px ${family}`;
  const key = `${font}|${ctx.fillStyle}|${c}`;
  let sprite = sprites.get(key);
  if (!sprite) {
    const probe = createCanvas(1, 1).getContext("2d");
    probe.font = font;
    const pad = Math.ceil(size * 0.35);
    const canvas = createCanvas(Math.ceil(probe.measureText(c).width) + pad * 2, Math.ceil(size * 1.9));
    const g = canvas.getContext("2d");
    g.font = font;
    g.fillStyle = ctx.fillStyle;
    g.fillText(c, pad, Math.round(size * 1.35));
    sprite = { canvas, pad, base: Math.round(size * 1.35) };
    if (spritePixels > 3e7) {
      sprites.clear();
      spritePixels = 0;
    }
    sprites.set(key, sprite);
    spritePixels += canvas.width * canvas.height;
  }
  const r = px / size;
  ctx.drawImage(sprite.canvas, x - sprite.pad * r, y - sprite.base * r, sprite.canvas.width * r, sprite.canvas.height * r);
}

function drawText(ctx, layer, p, unit) {
  const content = child(layer, "content")?.text || "";
  const px = Number(layer.attrs.size) * TEXT_UNIT;
  const font = FONTS[decodeURIComponent((layer.attrs.font || "").split("name=")[1] || "")]?.[0] || "TypoSerif";
  const spacing = effect(layer, "textspacing");
  const tracking = prop(spacing, "letterspacing", p) * px;
  ctx.font = `${px}px ${font}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = color(child(layer, "fillColor")?.attrs.value);

  const metrics = ctx.measureText("Hg");
  const heading = font === "TypoHeading";
  const ascent = metrics.fontBoundingBoxAscent;
  const descent = metrics.fontBoundingBoxDescent;
  const baseline = heading ? px * 0.41 : (ascent - descent) / 2;
  const advance = (heading ? px * 1.29 : ascent + descent) * prop(spacing, "linespacing", p, 1);
  const lines = content.split("\n").map((l) => Array.from(l.trimEnd()));
  const total = lines.reduce((n, l) => n + l.length, 0);

  const reveal = effect(layer, "texttransform");
  const overlap = 5;
  const elapsed = p * (Number(layer.attrs.endTime) - Number(layer.attrs.startTime));
  const edge = reveal ? clamp(elapsed / (REVEAL_MS[layer.attrs.id] || 700)) * (total + overlap) : Infinity;
  const shift = reveal ? value(propNode(reveal, "offset"), p, [0, 0])[1] : 0;

  const shadow = child(layer, "shadow");
  if (shadow) {
    const size = Number(child(shadow, "size")?.attrs.value || 0);
    ctx.shadowColor = "rgba(0,0,0,0.9)";
    ctx.shadowBlur = size * Math.min(unit, 4) * 0.3;
    ctx.shadowOffsetX = size * Math.min(unit, 7) * 0.12;
    ctx.shadowOffsetY = size * Math.min(unit, 7) * 0.12;
  }

  const alpha = ctx.globalAlpha;
  let index = 0;
  lines.forEach((chars, row) => {
    const widths = chars.map((c) => ctx.measureText(c).width);
    const width = widths.reduce((a, w) => a + w + tracking, -tracking);
    let x = -width / 2;
    const y = baseline + (row - (lines.length - 1) / 2) * advance;
    chars.forEach((c, i) => {
      const shown = clamp((edge - index++) / overlap);
      if (shown > 0) {
        ctx.globalAlpha = alpha * shown * shown * (3 - 2 * shown);
        drawGlyph(ctx, c, x, y + shift * TEXT_UNIT * 0.32 * (1 - shown) ** 3, font, px, unit);
      }
      x += widths[i] + tracking;
    });
  });
}

async function makeCards(photo, paper) {
  const image = await loadImage(photo);
  const side = Math.min(image.width, image.height);
  const build = (ratio, mirrored) => {
    const canvas = createCanvas(CARD_PX, CARD_PX);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(paper, 0, 0, CARD_PX, CARD_PX);
    const inner = CARD_PX * ratio;
    const pad = (CARD_PX - inner) / 2;
    ctx.save();
    if (mirrored) {
      ctx.translate(CARD_PX, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, pad, pad, inner, inner);
    ctx.restore();
    ctx.globalCompositeOperation = "darken";
    ctx.drawImage(paper, 0, 0, CARD_PX, CARD_PX);
    return { canvas, data: ctx.getImageData(0, 0, CARD_PX, CARD_PX).data };
  };
  const cache = new Map();
  return (ratio, mirrored) => {
    const key = `${ratio.toFixed(4)}${mirrored}`;
    if (!cache.has(key)) cache.set(key, build(ratio, mirrored));
    return cache.get(key);
  };
}

function sample(tex, x, y, out, hasAlpha) {
  const u = (x + 0.5) * CARD_PX - 0.5;
  const v = (y + 0.5) * CARD_PX - 0.5;
  const cover = clamp(u + 1) * clamp(CARD_PX - u) * clamp(v + 1) * clamp(CARD_PX - v);
  if (cover <= 0) return false;
  const cu = clamp(u, 0, CARD_PX - 1.001);
  const cv = clamp(v, 0, CARD_PX - 1.001);
  const x0 = cu | 0;
  const y0 = cv | 0;
  const fx = cu - x0;
  const fy = cv - y0;
  const i = (y0 * CARD_PX + x0) * 4;
  const j = i + CARD_PX * 4;
  if (hasAlpha) {
    const w00 = (1 - fx) * (1 - fy) * tex[i + 3];
    const w10 = fx * (1 - fy) * tex[i + 7];
    const w01 = (1 - fx) * fy * tex[j + 3];
    const w11 = fx * fy * tex[j + 7];
    const a = w00 + w10 + w01 + w11;
    if (a < 1) return false;
    for (let c = 0; c < 3; c++) out[c] = (tex[i + c] * w00 + tex[i + 4 + c] * w10 + tex[j + c] * w01 + tex[j + 4 + c] * w11) / a;
    out[3] = (cover * a) / 255;
    return true;
  }
  for (let c = 0; c < 3; c++) {
    const top = tex[i + c] + (tex[i + 4 + c] - tex[i + c]) * fx;
    const bottom = tex[j + c] + (tex[j + 4 + c] - tex[j + c]) * fx;
    out[c] = top + (bottom - top) * fy;
  }
  out[3] = cover;
  return true;
}

const pts = (s) => s.split(" ").map((v) => v.split(",").map(Number));
const CURL = {
  br: [
    pts("733,88 728,160 716,225 695,280 662,333 620,385 540,478 480,552 430,615 400,665 370,708 320,727 200,733 68,733"),
    pts("731,80 728,175 722,285 708,345 680,398 640,440 580,515 530,578 480,645 455,685 428,710 385,722 220,731 68,733"),
  ],
  tl: [
    pts("68,733 70,660 78,590 95,525 125,462 165,408 215,360 280,298 340,238 395,182 440,138 505,95 600,76 733,88"),
    pts("68,733 68,600 72,480 82,405 108,342 140,300 170,265 205,228 245,182 290,138 345,105 425,80 560,72 731,80"),
  ],
  grayOut: [pts("150,420 215,350 280,285 340,225 402,170"), pts("162,270 180,245 200,220 225,192 256,165")],
  grayIn: [pts("385,212 372,262 362,310 357,353 300,357 240,368 200,385"), pts("246,190 237,204 227,214 216,222 204,232 192,240 180,250")],
  flapTop: [pts("358,440 420,428 495,412 560,394 610,370 650,342 672,318"), pts("443,508 500,493 555,476 595,458 625,442 655,424 678,400")],
  flapSide: [pts("385,720 385,692 402,652 403,600 394,540 380,490 358,440"), pts("455,720 455,688 466,650 466,610 462,570 455,540 443,508")],
  flapLength: [175, 120],
};
const MEASURED = [0.078, 0.891];

const lerp = (a, b, w) => a + (b - a) * w;
const blend = ([a, b], w) => a.map(([x, y], i) => [lerp(b[i][0], x, w), lerp(b[i][1], y, w)]);
const toCard = ([x, y]) => [(x - 200 / 3) * 1.35, (y - 200 / 3) * 1.35];

function spline(ctx, points) {
  for (let i = 0; i < points.length - 1; i++) {
    const [p0, p1, p2, p3] = [points[i - 1] || points[i], points[i], points[i + 1], points[i + 2] || points[i + 1]];
    ctx.bezierCurveTo(
      p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6,
      p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6,
      p2[0], p2[1],
    );
  }
}

function curlWeight(node, p) {
  const [a, b] = MEASURED.map((m) => prop(node, "progress", m));
  return a === b ? 1 : clamp((prop(node, "progress", p) - b) / (a - b), -0.1, 1.1);
}

function curledCard(env, base, nodes, p) {
  const [w1, w2] = [curlWeight(nodes[0], p), curlWeight(nodes[1] || nodes[0], p)];
  const br = blend(CURL.br, w1).map(toCard);
  const tl = blend(CURL.tl, w2).map(toCard);
  const { canvas, ctx } = env.curl;
  ctx.clearRect(0, 0, CARD_PX, CARD_PX);
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(...br[0]);
  spline(ctx, br);
  spline(ctx, tl);
  ctx.closePath();
  ctx.clip();
  ctx.drawImage(base, 0, 0);

  const out = blend(CURL.grayOut, w2).map(toCard);
  const inner = blend(CURL.grayIn, w2).map(toCard);
  ctx.beginPath();
  ctx.moveTo(...out[0]);
  spline(ctx, out);
  ctx.lineTo(...inner[0]);
  spline(ctx, inner.slice(0, 4));
  spline(ctx, inner.slice(3));
  ctx.closePath();
  ctx.fillStyle = "#919191";
  ctx.fill();

  const top = blend(CURL.flapTop, w1).map(toCard);
  const side = blend(CURL.flapSide, w1).map(toCard);
  ctx.beginPath();
  ctx.moveTo(...top[0]);
  spline(ctx, top);
  ctx.lineTo(CARD_PX + 40, top[top.length - 1][1]);
  ctx.lineTo(CARD_PX + 40, CARD_PX + 40);
  ctx.lineTo(...side[0]);
  spline(ctx, side);
  ctx.closePath();
  const [nx, ny] = top[0];
  const length = lerp(CURL.flapLength[1], CURL.flapLength[0], w1) * 1.35;
  const shade = ctx.createLinearGradient(nx, ny, nx + 0.79 * length, ny + 0.61 * length);
  shade.addColorStop(0, "rgba(205,205,205,0.85)");
  shade.addColorStop(0.22, "rgba(255,255,255,0.96)");
  shade.addColorStop(0.45, "rgba(135,135,135,0.72)");
  shade.addColorStop(0.75, "rgba(92,92,92,0.63)");
  shade.addColorStop(1, "rgba(135,135,135,0.8)");
  ctx.save();
  ctx.clip();
  const [ax, ay] = top[top.length - 1];
  const [bx, by] = side[1];
  const len = Math.hypot(bx - ax, by - ay);
  const mx = (by - ay) / len;
  const my = -(bx - ax) / len;
  const dot = ax * mx + ay * my;
  ctx.fillStyle = "#9a9a9a";
  ctx.fillRect(0, 0, CARD_PX, CARD_PX);
  ctx.transform(1 - 2 * mx * mx, -2 * mx * my, -2 * mx * my, 1 - 2 * my * my, 2 * dot * mx, 2 * dot * my);
  ctx.drawImage(base, 0, 0);
  ctx.restore();
  ctx.fillStyle = shade;
  ctx.fill();
  ctx.restore();
  return ctx.getImageData(0, 0, CARD_PX, CARD_PX).data;
}

function solve(rows) {
  const n = rows.length;
  for (let c = 0; c < n; c++) {
    let best = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(rows[r][c]) > Math.abs(rows[best][c])) best = r;
    [rows[c], rows[best]] = [rows[best], rows[c]];
    if (Math.abs(rows[c][c]) < 1e-9) return null;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = rows[r][c] / rows[c][c];
      for (let k = c; k <= n; k++) rows[r][k] -= f * rows[c][k];
    }
  }
  return rows.map((row, i) => row[n] / row[i]);
}

function homography(from, to) {
  const rows = [];
  from.forEach(([x, y], i) => {
    const [u, v] = to[i];
    rows.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    rows.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  });
  return solve(rows);
}

function rotate3d([x, y, z], axisDeg, angleDeg) {
  const axis = (axisDeg * Math.PI) / 180;
  const ux = Math.sin(axis);
  const uy = Math.cos(axis);
  const a = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const dot = (ux * x + uy * y) * (1 - cos);
  return [x * cos + uy * z * sin + ux * dot, y * cos - ux * z * sin + uy * dot, z * cos + (ux * y - uy * x) * sin];
}

function cardOf(group, t, p) {
  const inner = child(group, "scene");
  const local = t - Number(group.attrs.startTime);
  const shapes = inner.kids.filter((n) => n.tag === "shape" && local >= Number(n.attrs.startTime) && local < Number(n.attrs.endTime));
  const isPhoto = (n) => n.attrs.fillImage?.startsWith("content:");
  const paper = shapes.find((n) => !isPhoto(n));
  const photo = shapes.find(isPhoto);
  if (!paper || !photo) return null;
  const scaleOf = (n) => transform(n, "scale", 0, [1, 1])[0];
  const half = Number(propNode(paper, "size").attrs.value.split(",")[0]) * scaleOf(paper);
  return { half, ratio: Math.abs(scaleOf(photo) / scaleOf(paper)), mirrored: scaleOf(photo) < 0 };
}

function drawCard(env, group, t, p, world, f) {
  const card = cardOf(group, t, p);
  if (!card) return;
  const alpha = transform(group, "opacity", p, [1])[0];
  if (alpha <= 0) return;
  const { ctx, k, layer } = env;
  const flips = effects(group, "flip3").map((n) => [prop(n, "axis", p), prop(n, "angle", p)]);
  const turn = (world.rot * Math.PI) / 180;
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([cx, cy]) => {
    let point = [cx * card.half, cy * card.half, 0];
    for (const [axis, angle] of flips) point = rotate3d(point, axis, angle);
    const depth = FLIP_CAMERA / (FLIP_CAMERA + point[2]);
    const x = point[0] * depth * world.sx;
    const y = point[1] * depth * world.sy;
    const wx = world.x + x * Math.cos(turn) - y * Math.sin(turn);
    const wy = world.y + x * Math.sin(turn) + y * Math.cos(turn);
    return [(CENTER + (wx - CENTER) * f) * k, (CENTER + (wy - CENTER) * f) * k];
  });
  const h = homography(corners, [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]);
  if (!h) return;

  const width = ctx.canvas.width;
  const height = ctx.canvas.height;
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  const x0 = clamp(Math.floor(Math.min(...xs)) - 1, 0, width);
  const y0 = clamp(Math.floor(Math.min(...ys)) - 1, 0, height);
  const w = clamp(Math.ceil(Math.max(...xs)) + 1, 0, width) - x0;
  const hh = clamp(Math.ceil(Math.max(...ys)) + 1, 0, height) - y0;
  if (w <= 0 || hh <= 0) return;

  const base = env.cards(card.ratio, card.mirrored);
  const curls = effects(group, "pagecurl");
  const curled = curls.length > 0;
  const tex = curled ? curledCard(env, base.canvas, curls, p) : base.data;

  const image = layer.ctx.createImageData(w, hh);
  const out = [0, 0, 0, 0];
  for (let j = 0; j < hh; j++) {
    const py = y0 + j + 0.5;
    for (let i = 0; i < w; i++) {
      const px = x0 + i + 0.5;
      const d = h[6] * px + h[7] * py + 1;
      if (!sample(tex, (h[0] * px + h[1] * py + h[2]) / d, (h[3] * px + h[4] * py + h[5]) / d, out, curled)) continue;
      const o = (j * w + i) * 4;
      image.data[o] = out[0];
      image.data[o + 1] = out[1];
      image.data[o + 2] = out[2];
      image.data[o + 3] = out[3] * 255;
    }
  }
  layer.canvas.width = w;
  layer.canvas.height = hh;
  layer.ctx.putImageData(image, 0, 0);

  const shadow = child(group, "shadow");
  const get = (tag, fallback) => String(child(shadow, tag)?.attrs.value ?? fallback);
  const offset = shadow ? nums(get("offset", "0,0")) : [6, 10];
  const reach = f * k * 1.05;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = alpha;
  if (curled) {
    ctx.shadowColor = `rgba(0,0,0,${0.46 * alpha})`;
    ctx.shadowBlur = 42 * f * k;
    ctx.shadowOffsetX = 15 * f * k;
    ctx.shadowOffsetY = 15 * f * k;
  } else if (shadow) {
    ctx.shadowColor = `rgba(0,0,0,${Number(get("opacity", 0.32))})`;
    ctx.shadowBlur = Number(get("size", 10)) * reach * 0.75;
    ctx.shadowOffsetX = offset[0] * reach * 0.65;
    ctx.shadowOffsetY = offset[1] * reach * 0.65;
  }
  ctx.drawImage(layer.canvas, x0, y0);
  ctx.restore();
}

function snapshot(env, filter) {
  const { ctx, back } = env;
  back.ctx.filter = "none";
  back.ctx.drawImage(ctx.canvas, 0, 0);
  const { width, height } = ctx.canvas;
  const edge = 40;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.filter = filter;
  ctx.drawImage(back.canvas, -edge, -edge, width + edge * 2, height + edge * 2, -edge, -edge, width + edge * 2, height + edge * 2);
  ctx.restore();
}

function adjust(env, layer, p) {
  const { ctx, k } = env;
  const glow = effect(layer, "softglow");
  const blur = prop(effect(layer, "gaussianblur"), "strength", p);
  const sigma = blur * (glow ? FLASH_BLUR : DEPTH_BLUR) * k;
  if (sigma > 0.4) snapshot(env, `blur(${sigma.toFixed(2)}px)`);
  if (!glow) return;
  const amount = clamp(prop(glow, "brightness", p) / 2);
  if (amount <= 0.01) return;
  const { back } = env;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  for (let pass = 0; pass < 2; pass++) {
    back.ctx.filter = "none";
    back.ctx.globalCompositeOperation = "copy";
    back.ctx.drawImage(ctx.canvas, 0, 0);
    back.ctx.globalCompositeOperation = "source-over";
    ctx.globalCompositeOperation = "screen";
    ctx.globalAlpha = Math.min(1, amount ** 0.6 * 1.2);
    ctx.drawImage(back.canvas, 0, 0);
  }
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = Math.min(1, amount * 0.2 + amount ** 3 * 0.75);
  ctx.fillStyle = "#fffcfd";
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.restore();
}

function drawFrame(env, scene, t) {
  const { ctx, k, byId } = env;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.fillStyle = color(scene.attrs.bgcolor);
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);

  const items = scene.kids
    .filter((n) => LEAF.has(n.tag) && t >= Number(n.attrs.startTime) && t < Number(n.attrs.endTime))
    .map((layer, order) => ({ layer, order, world: worldOf(layer, t, byId) }))
    .sort((a, b) => b.world.z - a.world.z || a.order - b.order);

  for (const { layer, world } of items) {
    const distance = CAMERA + world.z;
    if (distance < 1) continue;
    const f = CAMERA / distance;
    const p = progress(layer, t);
    if (layer.tag === "embedScene") drawCard(env, layer, t, p, world, f);
    else if (layer.tag === "shape") adjust(env, layer, p);
    else {
      const alpha = transform(layer, "opacity", p, [1])[0];
      if (alpha <= 0) continue;
      ctx.save();
      ctx.scale(k, k);
      ctx.translate(CENTER + (world.x - CENTER) * f, CENTER + (world.y - CENTER) * f);
      ctx.rotate((world.rot * Math.PI) / 180);
      ctx.scale(world.sx * f, world.sy * f);
      ctx.globalAlpha = alpha;
      drawText(ctx, layer, p, world.sx * f * k);
      ctx.restore();
    }
  }
}

async function cached(name, url) {
  const file = path.join(CACHE, name);
  if (fs.existsSync(file)) return file;
  const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`Gagal unduh aset (${res.status}): ${url}`);
  fs.mkdirSync(CACHE, { recursive: true });
  fs.writeFileSync(`${file}.part`, Buffer.from(await res.arrayBuffer()));
  fs.renameSync(`${file}.part`, file);
  return file;
}

let fonts;
function loadFonts() {
  fonts ||= (async () => {
    for (const [name, [alias, url]] of Object.entries(FONTS)) {
      const file = await cached(name, url);
      if (!GlobalFonts.registerFromPath(file, alias)) {
        fs.rmSync(file, { force: true });
        throw new Error(`Font tidak bisa dibaca: ${name}`);
      }
    }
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

export async function createRenderer(photo, size) {
  await loadFonts();
  const scene = parseXml(fs.readFileSync(path.join(DIR, "TYPO.xml"), "utf8"));
  const canvas = createCanvas(size, size);
  const spare = (w, h) => {
    const c = createCanvas(w, h);
    return { canvas: c, ctx: c.getContext("2d") };
  };
  const env = {
    ctx: canvas.getContext("2d"),
    k: size / SCENE,
    byId: new Map(scene.kids.filter((n) => n.attrs.id).map((n) => [n.attrs.id, n])),
    cards: await makeCards(photo, await loadImage(path.join(DIR, "paper.jpg"))),
    layer: spare(1, 1),
    curl: spare(CARD_PX, CARD_PX),
    back: spare(size, size),
  };
  return {
    scene,
    canvas,
    duration: Number(scene.attrs.totalTime) / 1000,
    draw: (ms) => drawFrame(env, scene, ms),
  };
}

async function render(photo, { size = 1080, fps = 60 } = {}) {
  const { canvas, duration, draw } = await createRenderer(photo, size);
  const audio = path.join(DIR, "audio.m4a");
  const out = path.join(os.tmpdir(), `typography_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.mp4`);
  const ffmpeg = spawn(await findFfmpeg(), [
    "-y", "-loglevel", "error",
    "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${size}x${size}`, "-r", String(fps), "-i", "-",
    "-i", audio,
    "-map", "0:v:0", "-map", "1:a:0",
    "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
    "-c:v", "libx264", "-preset", "slow", "-crf", "17", "-profile:v", "high", "-level", "4.2",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
    "-c:a", "copy", "-t", String(duration), "-movflags", "+faststart",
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
    const frames = Math.round(duration * fps);
    for (let i = 0; i < frames && ffmpeg.exitCode === null; i++) {
      draw((i * 1000) / fps);
      if (!ffmpeg.stdin.write(Buffer.from(canvas.data()))) {
        await Promise.race([new Promise((r) => ffmpeg.stdin.once("drain", r)), done]);
      }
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

function renderInWorker(photo, options) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { typography: true, photo, options } });
    worker.once("message", ({ video, error }) => (error ? reject(new Error(error)) : resolve(Buffer.from(video))));
    worker.once("error", reject);
    worker.once("exit", (code) => reject(new Error(`Render berhenti (kode ${code})`)));
  });
}

if (!isMainThread && workerData?.typography) {
  render(Buffer.from(workerData.photo), workerData.options)
    .then((video) => parentPort.postMessage({ video }))
    .catch((err) => parentPort.postMessage({ error: err?.message || String(err) }));
}

let queue = Promise.resolve();
let pending = 0;
export const queueLength = () => pending;
export function renderTypography(photo, options) {
  pending++;
  const job = queue.then(() => renderInWorker(photo, options)).finally(() => pending--);
  queue = job.catch(() => {});
  return job;
}