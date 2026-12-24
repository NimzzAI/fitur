import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { createCanvas, loadImage, GlobalFonts } from "@napi-rs/canvas";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ASSETS = {
  font: "https://files.catbox.moe/8u85qy.ttf",
  background: "https://cdn.nekohime.site/file/ymc1l33r.png",
  decoration: "https://cdn.nekohime.site/file/2jtq4v4m.jpg",
  overlay: "https://cdn.nekohime.site/file/16e6r48g.png",
  overlayMain: "https://cdn.nekohime.site/file/xf0eq2g2.jpg",
};
const FONT = "PpGfxFont";
const SIZE = 1080;
const TEXT_PX = 2.6;
const OUTLINE_COLOR = "#ffffff";
const OUTLINE_WIDTH = 14;
const ROW_WIDTH = 800;
const ROW_CENTER = 735;
const LETTER_GAP = 10;
const CHAR_MAX_WIDTH = 640;
const CHAR_MAX_HEIGHT = 600;
const TEXT_OVERLAP = 30;
const LAYERS = new Set(["embedScene", "shape", "text"]);
const COLORS = {
  merah: "#e11d2e", red: "#e11d2e", maroon: "#8b0f24",
  biru: "#1e7bff", blue: "#1e7bff", navy: "#1b2f8a",
  hijau: "#22c522", green: "#22c522", lime: "#84e81a",
  kuning: "#f5c518", yellow: "#f5c518", emas: "#d4a017", gold: "#d4a017",
  ungu: "#8b3cf0", purple: "#8b3cf0",
  pink: "#ff4fa3", merahmuda: "#ff4fa3",
  orange: "#ff7a14", oranye: "#ff7a14", jingga: "#ff7a14",
  cyan: "#12d6e8", toska: "#14c8a8", tosca: "#14c8a8",
  coklat: "#8a5a32", brown: "#8a5a32",
  putih: "#f2f2f2", white: "#f2f2f2",
  abu: "#8c8c8c", gray: "#8c8c8c",
  hitam: "#262626", black: "#262626",
};

export const colorNames = () => Object.keys(COLORS);

export function resolveColor(input) {
  const value = String(input || "").trim().toLowerCase().replace(/\s+/g, "");
  if (!value) return null;
  if (COLORS[value]) return COLORS[value];
  const short = value.match(/^#?([0-9a-f])([0-9a-f])([0-9a-f])$/);
  if (short) return `#${short.slice(1).map((c) => c + c).join("")}`;
  const long = value.match(/^#?([0-9a-f]{6})$/);
  if (long) return `#${long[1]}`;
  return undefined;
}

function toHsl(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, Math.min(1, s), l];
}

function toRgb(h, s, l) {
  const a = s * Math.min(l, 1 - l);
  const f = (n) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

function createRecolor(target) {
  if (!target) return null;
  const [th, ts, tl] = toHsl(...[1, 3, 5].map((i) => parseInt(target.slice(i, i + 2), 16)));
  const light = Math.max(0.14, Math.min(0.85, tl));
  const ref = 0.45;
  const sat = ts < 0.08 ? 0 : Math.min(1, ts / 0.7);
  return (r, g, b) => {
    const [h, s, l] = toHsl(r, g, b);
    const nl = l < ref ? (l * light) / ref : light + ((l - ref) * (1 - light)) / (1 - ref);
    return toRgb((th + (h - 125) * 0.3 + 360) % 360, s * sat, nl);
  };
}

const isGreen = (r, g, b) => {
  const [h, s] = toHsl(r, g, b);
  return s > 0.12 && h > 60 && h < 200;
};

function recolorCanvas(canvas, recolor) {
  if (!recolor) return canvas;
  const ctx = canvas.getContext("2d");
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const px = data.data;
  const cache = new Map();
  for (let i = 0; i < px.length; i += 4) {
    if (!px[i + 3]) continue;
    const key = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2];
    let out = cache.get(key);
    if (!out) {
      out = isGreen(px[i], px[i + 1], px[i + 2]) ? recolor(px[i], px[i + 1], px[i + 2]) : [px[i], px[i + 1], px[i + 2]];
      cache.set(key, out);
    }
    px[i] = out[0];
    px[i + 1] = out[1];
    px[i + 2] = out[2];
  }
  ctx.putImageData(data, 0, 0);
  return canvas;
}

function parseXml(source) {
  const root = { tag: "root", attrs: {}, kids: [], text: "" };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<\/([\w.-]+)\s*>|<([\w.-]+)((?:\s+[\w:.-]+="[^"]*")*)\s*(\/?)>|([^<]+)/g;
  for (const [, close, open, rawAttrs, selfClose, text] of source.matchAll(re)) {
    const top = stack[stack.length - 1];
    if (close) stack.pop();
    else if (open) {
      const attrs = {};
      for (const [, k, v] of rawAttrs.matchAll(/([\w:.-]+)="([^"]*)"/g)) attrs[k] = v;
      const node = { tag: open, attrs, kids: [], text: "" };
      top.kids.push(node);
      if (!selfClose) stack.push(node);
    } else if (text && text.trim()) top.text += text;
  }
  return root.kids.find((n) => n.tag === "scene");
}

const child = (node, tag) => node?.kids.find((n) => n.tag === tag);
const nums = (node, fallback) => (node?.attrs.value !== undefined ? node.attrs.value.split(",").map(Number) : fallback);
const effect = (layer, name) => layer.kids.find((n) => n.tag === "effect" && n.attrs.id.endsWith(`.${name}`));
const prop = (node, name) => node?.kids.find((n) => n.tag === "property" && n.attrs.name === name);
const transform = (layer, name, fallback) => nums(child(child(layer, "transform"), name), fallback);

function color(hex = "#ffffffff", recolor) {
  let rgb = [3, 5, 7].map((i) => parseInt(hex.slice(i, i + 2), 16));
  if (recolor && isGreen(...rgb)) rgb = recolor(...rgb);
  return `rgba(${rgb.join(",")},${parseInt(hex.slice(1, 3), 16) / 255})`;
}

function applyTransform(ctx, layer) {
  const [x, y] = transform(layer, "location", [0, 0]);
  const [px, py] = transform(layer, "pivot", [0, 0]);
  const [r] = transform(layer, "rotation", [0]);
  const [sx, sy] = transform(layer, "scale", [1, 1]);
  ctx.translate(x + px, y + py);
  ctx.rotate((r * Math.PI) / 180);
  ctx.scale(sx, sy);
  ctx.translate(-px, -py);
}

const blank = (w = SIZE, h = SIZE) => createCanvas(w, h);

function paint(ctx, layer, box, recolor) {
  const gradient = child(layer, "gradient");
  if (!gradient) return color(child(layer, "fillColor")?.attrs.value, recolor);
  const [x1, y1] = gradient.attrs.start.split(",").map(Number);
  const [x2, y2] = gradient.attrs.end.split(",").map(Number);
  const [x, y, w, h] = box;
  const fill = ctx.createLinearGradient(x + x1 * w, y + y1 * h, x + x2 * w, y + y2 * h);
  fill.addColorStop(0, color(gradient.attrs.startColor, recolor));
  fill.addColorStop(1, color(gradient.attrs.endColor, recolor));
  return fill;
}

function drawCover(ctx, image, x, y, w, h) {
  const scale = Math.max(w / image.width, h / image.height);
  const sw = w / scale;
  const sh = h / scale;
  ctx.drawImage(image, (image.width - sw) / 2, (image.height - sh) / 2, sw, sh, x, y, w, h);
}

function outline(source, width, fill) {
  const silhouette = blank();
  const s = silhouette.getContext("2d");
  s.drawImage(source, 0, 0);
  s.globalCompositeOperation = "source-in";
  s.fillStyle = fill;
  s.fillRect(0, 0, SIZE, SIZE);
  const out = blank();
  const o = out.getContext("2d");
  for (let i = 0; i < 32; i++) {
    const a = (i / 32) * Math.PI * 2;
    o.drawImage(silhouette, Math.cos(a) * width, Math.sin(a) * width);
  }
  o.drawImage(source, 0, 0);
  return out;
}

function applyEffects(canvas, layer, env) {
  const ctx = canvas.getContext("2d");
  const satvib = effect(layer, "satvib");
  if (satvib) {
    const saturation = Math.max(-0.36, Number(prop(satvib, "saturation")?.attrs.value || 0));
    const vib = Number(prop(satvib, "vib")?.attrs.value || 1);
    const data = ctx.getImageData(0, 0, SIZE, SIZE);
    const px = data.data;
    for (let i = 0; i < px.length; i += 4) {
      if (!px[i + 3]) continue;
      const [h, s, l] = toHsl(px[i], px[i + 1], px[i + 2]);
      const boosted = s + (vib - 1) * s * (1 - s);
      const [r, g, b] = toRgb(h, Math.max(0, Math.min(1, boosted * (1 + saturation))), l);
      px[i] = r;
      px[i + 1] = g;
      px[i + 2] = b;
    }
    ctx.putImageData(data, 0, 0);
  }
  const overlay = effect(layer, "gradientoverlay2");
  if (overlay) {
    const fill = ctx.createLinearGradient(0, 0, 0, SIZE);
    fill.addColorStop(0, color(prop(overlay, "color1").attrs.value, env.recolor));
    fill.addColorStop(1, color(prop(overlay, "color2").attrs.value, env.recolor));
    ctx.save();
    ctx.globalCompositeOperation = "source-atop";
    ctx.globalAlpha = Number(prop(overlay, "alpha")?.attrs.value || 1);
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, SIZE, SIZE);
    ctx.restore();
  }
  if (effect(layer, "rgbsep")) {
    const strength = Number(prop(effect(layer, "rgbsep"), "strength")?.attrs.value || 0);
    const shift = Math.round(strength * 60) * 4;
    const data = ctx.getImageData(0, 0, SIZE, SIZE);
    const px = data.data;
    const copy = Uint8ClampedArray.from(px);
    for (let i = 0; i < px.length; i += 4) {
      px[i] = copy[i + shift + 3] ? copy[i + shift] : px[i];
      px[i + 2] = copy[i - shift + 3] ? copy[i - shift + 2] : px[i + 2];
    }
    ctx.putImageData(data, 0, 0);
  }
}

function drawText(ctx, layer, env) {
  const value = child(layer, "content")?.text || "";
  ctx.font = `${Number(layer.attrs.size) * TEXT_PX}px ${FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const width = ctx.measureText(value).width;
  const height = Number(layer.attrs.size) * TEXT_PX * 0.75;
  ctx.fillStyle = paint(ctx, layer, [-width / 2, -height / 2, width, height], env.textRecolor);
  ctx.fillText(value, 0, 0);
}

function drawShape(ctx, layer, env) {
  const size = nums(prop(layer, "size"), null);
  if (!size) return;
  const [w, h] = size.map((v) => v * 2);
  ctx.fillStyle = paint(ctx, layer, [-w / 2, -h / 2, w, h], env.recolor);
  ctx.fillRect(-w / 2, -h / 2, w, h);
}

function drawScene(ctx, scene, env) {
  const layers = scene.kids.filter((n) => LAYERS.has(n.tag));
  const byId = new Map(layers.map((n) => [n.attrs.id, n]));
  for (const layer of layers) {
    const group = layer.tag === "embedScene";
    const alpha = transform(layer, "opacity", [1])[0];
    const border = child(layer, "border");
    const mask = layer.attrs.blending === "mask";
    const buffered = group || mask;
    const buffer = buffered ? blank() : null;
    const target = buffer ? buffer.getContext("2d") : ctx;

    target.save();
    target.setTransform(ctx.getTransform());
    const parent = byId.get(layer.attrs.parent);
    if (parent) applyTransform(target, parent);
    applyTransform(target, layer);
    if (!buffer) target.globalAlpha *= alpha;
    if (group) {
      const inner = child(layer, "scene");
      target.translate(-Number(inner.attrs.width) / 2, -Number(inner.attrs.height) / 2);
      drawScene(target, inner, env);
    } else if (layer.tag === "shape") drawShape(target, layer, env);
    else drawText(target, layer, env);
    target.restore();

    if (!buffer) continue;
    applyEffects(buffer, layer, { recolor: env.textRecolor });
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = alpha;
    if (mask) ctx.globalCompositeOperation = "destination-in";
    ctx.drawImage(border ? outline(buffer, OUTLINE_WIDTH, OUTLINE_COLOR) : buffer, 0, 0);
    ctx.restore();
  }
}

function letterWidth(measure, slot, char) {
  const front = child(slot, "scene").kids.filter((n) => n.tag === "text").at(-1);
  const px = Number(front.attrs.size) * TEXT_PX;
  const scale = transform(front, "scale", [1, 1])[0] * transform(slot, "scale", [1, 1])[0];
  const angle = Math.abs((transform(slot, "rotation", [0])[0] * Math.PI) / 180);
  measure.font = `${px}px ${FONT}`;
  return (measure.measureText(char).width * Math.cos(angle) + px * 0.35 * Math.sin(angle)) * scale;
}

function setText(scene, word) {
  const chars = Array.from(word);
  const measure = blank(16, 16).getContext("2d");
  const walk = (node) => {
    const slots = node.kids.filter((n) => n.tag === "embedScene" && child(n, "property")?.attrs.name === "A");
    if (slots.length) {
      const picked = chars.map((_, i) => slots[i % slots.length]);
      const widths = chars.map((c, i) => letterWidth(measure, picked[i], c));
      const total = widths.reduce((a, b) => a + b, 0) + LETTER_GAP * (chars.length - 1);
      const fit = Math.min(1, ROW_WIDTH / total);
      let cursor = ROW_CENTER - (total * fit) / 2;
      const made = chars.map((c, i) => {
        const copy = structuredClone(picked[i]);
        const location = child(child(copy, "transform"), "location");
        const [, y, z] = nums(location);
        const x = cursor + (widths[i] * fit) / 2;
        cursor += (widths[i] + LETTER_GAP) * fit;
        location.attrs.value = [x, y, z].join(",");
        const scale = child(child(copy, "transform"), "scale");
        scale.attrs.value = nums(scale, [1, 1]).map((v) => v * fit).join(",");
        for (const text of child(copy, "scene").kids.filter((n) => n.tag === "text")) {
          child(text, "content").text = c;
        }
        return copy;
      });
      const at = node.kids.indexOf(slots[0]);
      node.kids = node.kids.filter((n) => !slots.includes(n));
      node.kids.splice(at, 0, ...made.filter((_, i) => chars[i] !== " "));
      return;
    }
    node.kids.forEach(walk);
  };
  walk(scene);
}

async function download(url) {
  const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`Gagal unduh aset (${res.status}): ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

let assets;
function loadAssets() {
  assets ||= (async () => {
    const { font, ...images } = ASSETS;
    if (!GlobalFonts.register(await download(font), FONT)) throw new Error("Font tidak bisa dibaca");
    const entries = await Promise.all(
      Object.entries(images).map(async ([key, url]) => [key, await loadImage(await download(url))]),
    );
    return Object.fromEntries(entries);
  })().catch((err) => {
    assets = null;
    throw err;
  });
  return assets;
}

function hasAlpha(data) {
  let clear = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 200) clear++;
  return clear / (data.length / 4) > 0.03;
}

function pixels(image) {
  const canvas = blank();
  const ctx = canvas.getContext("2d");
  drawCover(ctx, image, 0, 0, SIZE, SIZE);
  return { canvas, ctx, data: ctx.getImageData(0, 0, SIZE, SIZE) };
}

function whiteRatio(image) {
  const px = pixels(image).data.data;
  let count = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] > 200 && px[i] > 215 && px[i + 1] > 215 && px[i + 2] > 215) count++;
  }
  return count / (px.length / 4);
}

function splitLayers(images) {
  const slots = ["overlay", "decoration", "overlayMain"];
  const scores = slots.map((key) => whiteRatio(images[key]));
  const best = scores.indexOf(Math.max(...scores));
  const decoration = scores[best] > 0.02 ? slots[best] : "decoration";
  const [overlay, overlayMain] = ["overlay", "decoration", "overlayMain"].filter((key) => key !== decoration);
  return {
    background: images.background,
    decoration: images[decoration],
    overlay: images[overlay],
    overlayMain: images[overlayMain],
  };
}

function tintDecoration(image, fill) {
  const { canvas, ctx, data } = pixels(image);
  const px = data.data;
  if (!hasAlpha(px)) {
    const corners = [0, (SIZE - 1) * 4, (SIZE - 1) * SIZE * 4, (SIZE * SIZE - 1) * 4];
    const bright = corners.reduce((sum, i) => sum + (px[i] + px[i + 1] + px[i + 2]) / 3, 0) / 4 > 128;
    for (let i = 0; i < px.length; i += 4) {
      const lum = (px[i] + px[i + 1] + px[i + 2]) / 3;
      px[i + 3] = bright ? 255 - lum : lum;
    }
    ctx.putImageData(data, 0, 0);
  }
  ctx.globalCompositeOperation = "source-in";
  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, SIZE, SIZE);
  return canvas;
}

export async function isCutout(buffer) {
  const image = await loadImage(buffer);
  const canvas = blank(image.width, image.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0);
  return hasAlpha(ctx.getImageData(0, 0, image.width, image.height).data);
}

function trim(image) {
  const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
  const w = Math.round(image.width * scale);
  const h = Math.round(image.height * scale);
  const canvas = blank(w, h);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  let [left, top, right, bottom] = [w, h, -1, -1];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (px[(y * w + x) * 4 + 3] > 24) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
  }
  if (right < 0) throw new Error("Karakternya tidak terdeteksi di foto.");
  const out = blank(right - left + 1, bottom - top + 1);
  out.getContext("2d").drawImage(canvas, left, top, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

function bounds(canvas) {
  const px = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
  let [left, top, right, bottom, sum, count] = [canvas.width, canvas.height, -1, -1, 0, 0];
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      if (px[(y * canvas.width + x) * 4 + 3] <= 40) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
      sum += x;
      count++;
    }
  }
  if (!count) return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, weight: 0 };
  return { left, top, right, bottom, width: right - left + 1, height: bottom - top + 1, weight: sum / count };
}

function drawLayout(ctx, character, textLayer, size) {
  const cut = trim(character);
  const ratio = Math.max(50, Math.min(130, size || 100)) / 100;
  const scale = Math.min(CHAR_MAX_WIDTH / cut.width, CHAR_MAX_HEIGHT / cut.height) * ratio;
  const w = cut.width * scale;
  const h = cut.height * scale;
  const text = bounds(textLayer);
  const top = Math.max(30, (SIZE - (h + text.height - TEXT_OVERLAP)) / 2);
  const wanted = SIZE / 2 - bounds(cut).weight * scale;
  const x = Math.max(Math.min(20, SIZE - w - 20), Math.min(wanted, Math.max(20, SIZE - w - 20)));
  const canvas = blank();
  canvas.getContext("2d").drawImage(cut, x, top, w, h);
  ctx.drawImage(outline(canvas, OUTLINE_WIDTH, OUTLINE_COLOR), 0, 0);
  const dx = SIZE / 2 - (text.left + text.right) / 2;
  const dy = Math.min(top + h - TEXT_OVERLAP, SIZE - text.height - 20) - text.top;
  ctx.drawImage(textLayer, dx, dy);
}

export async function renderGfx({ text, character, color: main, textColor, size }) {
  const images = splitLayers(await loadAssets());
  const scene = parseXml(fs.readFileSync(path.join(DIR, "PP_GFX.xml"), "utf8"));
  setText(scene, text);
  const env = { recolor: createRecolor(main), textRecolor: createRecolor(textColor || main) };
  const person = await loadImage(character);
  const canvas = blank();
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = color(scene.attrs.bgcolor);
  ctx.fillRect(0, 0, SIZE, SIZE);

  const layers = scene.kids.filter((n) => LAYERS.has(n.tag));
  const isText = (layer) => /TEXT|TEKS|TIDAK UNTUK/.test(layer.attrs.label || "");
  const textLayer = blank();
  for (const layer of layers.filter(isText)) drawScene(textLayer.getContext("2d"), { kids: [layer] }, env);

  for (const layer of layers) {
    if (isText(layer)) continue;
    const label = (layer.attrs.label || "").trim();
    const alpha = transform(layer, "opacity", [1])[0];
    let source = null;
    let blend = "source-over";

    if (label === "! Background" && layer.tag === "embedScene") {
      source = blank();
      drawCover(source.getContext("2d"), images.background, 0, 0, SIZE, SIZE);
      recolorCanvas(source, env.recolor);
      applyEffects(source, layer, env);
    } else if (label === "! Dekorasi") {
      source = tintDecoration(images.decoration, color(child(layer, "fillColor").attrs.value, env.recolor));
    } else if (label === "! Overlay") {
      source = blank();
      drawCover(source.getContext("2d"), images.overlay, 0, 0, SIZE, SIZE);
      recolorCanvas(source, env.recolor);
      blend = "lighter";
    } else if (label === "! Overlay ( Wajib )") {
      source = blank();
      drawCover(source.getContext("2d"), images.overlayMain, 0, 0, SIZE, SIZE);
      recolorCanvas(source, env.recolor);
      blend = "lighter";
    } else if (label === "? Character") {
      drawLayout(ctx, person, textLayer, size);
      continue;
    } else if (label === "? Pop up") {
      continue;
    }

    if (source) {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.globalCompositeOperation = blend;
      ctx.drawImage(source, 0, 0);
      ctx.restore();
    } else {
      drawScene(ctx, { kids: [layer] }, env);
    }
  }
  return canvas.encode("png");
}
