import fs from "fs";
import { spawn } from "child_process";
import { isMainThread, parentPort, workerData } from "worker_threads";
import { createCanvas, loadImage, GlobalFonts } from "@napi-rs/canvas";
import FONTS from "./fonts.js";
import D from "./data.js";

const BASE = 720;
const FPS = 30;
const FRAMES = 1829;
const STARTS = [0, 418, 843, 1261];
const WHITE = "#ffffff";
const INK = "#111111";

const THEMES = [
  { accent: "#fd0000", dark: "#121212", night: "#111111", kiss: [253, 0, 0], shade: [253, 0, 0], hold: 203, out: 215 },
  { accent: "#b800ff", dark: "#121016", night: "#110630", kiss: [184, 0, 255], shade: [116, 0, 238], hold: 206, out: 215 },
  { accent: "#ff9800", dark: "#141110", night: "#220e06", kiss: [255, 144, 0], shade: [255, 40, 0], hold: 211, out: 215 },
  { accent: "#fd0000", dark: "#0c0c0c", night: "#000000", kiss: [253, 0, 0], shade: [253, 0, 0], hold: 203, out: 215 },
];

for (const [name, data] of Object.entries(FONTS)) GlobalFonts.register(Buffer.from(data, "base64"), `ml-${name}`);
const HEROS = '"ml-heros"';
const ANTON = '"ml-anton"';
const BLACK = '"ml-black"';

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const hash = (n) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

function table(points, f) {
  if (f <= points[0][0]) return points[0].slice(1);
  for (let i = 1; i < points.length; i++) {
    if (f <= points[i][0]) {
      const a = points[i - 1];
      const b = points[i];
      const t = (f - a[0]) / (b[0] - a[0]);
      return a.slice(1).map((v, j) => v + (b[j + 1] - v) * t);
    }
  }
  return points[points.length - 1].slice(1);
}

function rect(ctx, x0, y0, x1, y1, color) {
  ctx.fillStyle = color;
  ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
}

function polys(ctx, list, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const p of list) {
    ctx.moveTo(p[0], p[1]);
    for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
    ctx.closePath();
  }
  ctx.fill("evenodd");
}

function fit(ctx, text, box, family, color, { skew = 0, reveal = null, maxWidth = false, right = false } = {}) {
  const [x0, y0, x1, y1] = box;
  ctx.save();
  ctx.font = `100px ${family}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.letterSpacing = family === HEROS ? "-3.5px" : "0px";
  const m = ctx.measureText(text);
  const w = m.actualBoundingBoxLeft + m.actualBoundingBoxRight || 1;
  const h = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent || 1;
  const sy = (y1 - y0) / h;
  let sx = (x1 - x0 - skew * (y1 - y0)) / w;
  let left = x0;
  if (maxWidth) {
    sx = Math.min(sy, (x1 - x0 - skew * (y1 - y0)) / w);
    if (right) left = x1 - w * sx - skew * (y1 - y0);
  }
  const desc = m.actualBoundingBoxDescent;
  ctx.translate(left + skew * desc * sy + m.actualBoundingBoxLeft * sx, y1 - desc * sy);
  ctx.transform(1, 0, -skew, 1, 0, 0);
  ctx.scale(sx, sy);
  ctx.fillStyle = color;
  if (!reveal) ctx.fillText(text, 0, 0);
  else {
    const { f, start, step = 1.6, fade = 5, spread = 26, reverse = false } = reveal;
    const chars = Array.from(text);
    const settle = clamp((f - start) / 12);
    const gap = spread * (1 - settle) ** 2;
    const alpha = ctx.globalAlpha;
    chars.forEach((ch, i) => {
      const order = reverse ? chars.length - 1 - i : i;
      const a = clamp((f - start - order * step) / fade);
      if (a <= 0) return;
      ctx.globalAlpha = alpha * a;
      ctx.fillText(ch, ctx.measureText(chars.slice(0, i).join("")).width + (i - (chars.length - 1) / 2) * gap, 0);
    });
  }
  ctx.restore();
}

function microText(ctx, x, y, w, rows, pitch, color, seed) {
  ctx.fillStyle = color;
  for (let r = 0; r < rows; r++) {
    let cx = x;
    const end = x + w * (0.65 + 0.35 * hash(seed + r));
    let k = 0;
    while (cx < end) {
      const len = 1.5 + hash(seed + r * 31 + k++) * 6;
      ctx.fillRect(cx, y + r * pitch, Math.min(len, end - cx), pitch * 0.45);
      cx += len + 1;
    }
  }
}

function rays(ctx, cx, cy, radius, count, color, width, phase) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  for (let i = 0; i < count; i++) {
    const a = phase + (i * Math.PI * 2) / count;
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius);
  }
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(cx, cy, width * 2.5, 0, Math.PI * 2);
  ctx.fill();
}

function star(ctx, cx, cy, outer, inner, count, phase) {
  ctx.beginPath();
  for (let i = 0; i < count * 2; i++) {
    const r = i % 2 ? inner : outer;
    const a = phase + (i * Math.PI) / count;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
  }
  ctx.closePath();
}

function cover(ctx, image, x, y, w, h) {
  const s = Math.max(w / image.width, h / image.height);
  const sw = w / s;
  const sh = h / s;
  ctx.drawImage(image, (image.width - sw) / 2, (image.height - sh) / 2, sw, sh, x, y, w, h);
}

function lyrics(ctx, f, T) {
  const show = (word, box, color, start, extra = {}) => fit(ctx, word, box, HEROS, color, { reveal: { f, start, ...extra } });
  show("I", [306, -215, 309.8, -199], INK, 18, { fade: 7 });
  show("just", [311.5, -208, 346, -189], INK, 23);
  show("wanna", [317.5, -191.5, 469, -161.5], INK, 30, { step: 2 });
  if (f >= 36) rect(ctx, 377.5, -154, 404.5, -146.8, INK);
  show("get", [413, -166, 496, -117], INK, 40, { step: 2 });
  if (f >= 46) {
    ctx.globalAlpha = 0.75;
    rays(ctx, 479.5, -80.8, 35, 18, T.accent, 0.65, 0.09);
    ctx.globalAlpha = 1;
  }
  show("high", [201, -134.5, 442.5, -16], INK, 57, { step: 2, reverse: true });
  rect(ctx, 200, -22.8, 362, 21, T.accent);
  show("with", [429, -42.5, 507.5, -11], T.accent, 69, { reverse: true });
  show("my", [493, -7.5, 536, 17.5], T.accent, 79);
  show("lover", [421, 5.5, 511, 36], T.accent, 84, { step: 1.8, reverse: true });
}

function poster(ctx, f, T, env) {
  const { accent, dark } = T;
  if (f >= 76) {
    rect(ctx, 203, 55, 433, 125, accent);
    ctx.save();
    ctx.beginPath();
    ctx.rect(203, 55, 230, 70);
    ctx.clip();
    fit(ctx, "VEO", [198, 55, 452, 125], BLACK, dark, { skew: 0.3 });
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(202, 128, 231, 233);
    ctx.clip();
    rect(ctx, 202, 128, 433, 361, dark);
    const [off] = table([[110, -28], [120, -27.5], [135, -23.5], [140, -17], [145, -7], [150, 0], [160, 5], [175, 12], [201, 25]], f);
    for (let i = -1; i < 5; i++) {
      const y = 130 + i * 66 + off;
      fit(ctx, "UNA", [201, y, 431, y + 63], BLACK, WHITE, { skew: 0.27 });
    }
    ctx.restore();

    polys(ctx, D.burst, dark);
    polys(ctx, D.arrow, accent);
    polys(ctx, D.kanji, accent);

    rect(ctx, 439, 258, 634, 357, dark);
    ctx.save();
    ctx.beginPath();
    ctx.rect(439, 258, 195, 99);
    ctx.clip();
    rays(ctx, 533, 307, 140, 24, accent, 0.9, 0.06 + f * 0.0015);
    ctx.restore();

    rect(ctx, 440, 362, 634, 543, accent);
    fit(ctx, "MU", [466, 381, 604, 425], BLACK, dark, { skew: 0.22 });
    fit(ctx, "NE", [468, 434, 578, 475], BLACK, dark, { skew: 0.22 });
    fit(ctx, "CA", [464, 480, 572, 522], BLACK, dark, { skew: 0.22 });
    polys(ctx, D.step, accent);

    const [right] = table([[110, 648], [120, 681], [125, 697], [130, 708], [135, 715], [140, 719], [150, 720]], f);
    rect(ctx, 646, 54, right, 544, accent);
    if (right > 684) {
      fit(ctx, "WHY", [661, 80, 683, 87.5], HEROS, WHITE);
      fit(ctx, "SIX", [664, 90, 680, 97.5], HEROS, WHITE);
    }

    const [lx, rx] = table([[108, 120, 130], [115, 76, 171], [120, 47, 182], [125, 29, 187], [130, 18, 189], [135, 10, 191], [140, 5, 192], [150, 0, 193]], f);
    if (f >= 108) {
      rect(ctx, lx, 58, rx, 500, dark);
      const dx = (lx + rx) / 2 - 96.5;
      fit(ctx, "EVER", [58 + dx, 79.5, 80 + dx, 86.5], HEROS, WHITE);
      fit(ctx, "LSTG", [58.5 + dx, 90, 80 + dx, 97], HEROS, WHITE);
      fit(ctx, env.wm, [rx - 180, 488, rx - 9, 498], BLACK, WHITE, { skew: 0.25, maxWidth: true, right: true });
    }
  }

  rect(ctx, 0, 506, 193, 709, accent);
  if (env.photos[0]) cover(ctx, env.photos[0], 0, 506, 193, 203);
  microText(ctx, 22, 683, 28, 6, 4.3, WHITE, 11);

  rect(ctx, 214.5, 657.5, 582, 712, accent);
  fit(ctx, "CUANDRO", [219, 664, 579, 707], BLACK, dark, { skew: 0.24 });
  ["W", "H", "Y"].forEach((c, i) => fit(ctx, c, [343 + i * 11, 696.5, 350 + i * 11 + (i ? 0 : 2), 704], HEROS, WHITE));

  rect(ctx, 0, 718, 332, 1141, dark);
  microText(ctx, 18, 724, 33, 18, 4.3, WHITE, 57);
  polys(ctx, D.lines, WHITE);

  ctx.save();
  ctx.beginPath();
  ctx.rect(339, 724, 297, 301);
  ctx.clip();
  for (let i = 0; i < 4; i++) {
    const y = 725 + i * 71;
    rect(ctx, 339, y, 636, y + 69, accent);
    fit(ctx, "MIRO", [337, y, 642, y + 59], BLACK, WHITE, { skew: 0.24 });
  }
  ctx.restore();
  rect(ctx, 515, 939, 640, 992, WHITE);
  fit(ctx, "en", [521, 947, 626, 982], BLACK, dark, { skew: 0.22 });
  rect(ctx, 452, 992, 562, 1056, WHITE);
  fit(ctx, "el", [462, 1002, 543, 1047], BLACK, dark, { skew: 0.22 });
  rect(ctx, 281, 1058, 626, 1121, WHITE);
  fit(ctx, "ESPEJO", [288, 1070, 619, 1112], BLACK, accent, { skew: 0.24 });

  rect(ctx, 0, 1147, 379, 1400, accent);
  polys(ctx, D.squares, "#0b0000");
  microText(ctx, 12, 1332, 40, 7, 3.8, WHITE, 91);
  polys(ctx, D.gear, accent);
  rect(ctx, 662, 1246, 694, 1361, WHITE);
  microText(ctx, 277, 1341, 155, 3, 3.8, WHITE, 133);
}

function sectionPoster(ctx, f, T, env) {
  rect(ctx, 0, 0, BASE, BASE, WHITE);
  const [s, tx, ty] = D.cam[clamp(f, 0, D.cam.length - 1)];
  ctx.save();
  ctx.translate(tx, ty);
  ctx.scale(s, s);
  lyrics(ctx, f, T);
  poster(ctx, f, T, env);
  ctx.restore();
}

function moved(ctx, m, draw) {
  ctx.save();
  ctx.transform(m[0], m[1], -m[1], m[0], m[2], m[3]);
  draw();
  ctx.restore();
}

function sectionKiss(ctx, f, T) {
  rect(ctx, 0, 0, BASE, BASE, T.night);
  if (f < T.out) {
    ctx.globalAlpha = 1 - clamp((f - T.hold) / (T.out - T.hold));
    const mix = clamp((f - 203) / 5);
    const color = `rgb(${T.kiss.map((v, i) => Math.round(v + (T.shade[i] - v) * mix)).join(",")})`;
    const zoom = 1 + (f - 203) * 0.0025;
    moved(ctx, f <= 202 ? D.kissCam[202] : [zoom, 0, 360 * (1 - zoom), 360 * (1 - zoom)], () => {
      polys(ctx, D.kiss, color);
      rect(ctx, 558.8, -110, 560.6, 830, T.night);
    });
    ctx.globalAlpha = 1;
    return;
  }
  const grow = 1 + (f - 222) * 0.002;
  fit(ctx, "KISS", [360 - 27 * grow, 362 - 33 * grow, 360 + 27 * grow, 362 + 33 * grow], ANTON, T.accent);
}

function sectionWords(ctx, f, T) {
  rect(ctx, 0, 0, BASE, BASE, T.night);
  const track = [392, 374, 362, 354, 348, 344, 342, 340, 338, 336, 334, 332, 330, 328, 326, 325, 324, 322, 320, 320, 318, 317, 316, 314, 314, 312, 312, 310, 310, 308, 308, 306, 306, 304, 304, 302, 302, 300, 300, 299, 298, 298, 296, 296, 294, 294, 292, 292, 290, 290, 288, 288, 286, 284, 284, 282, 282, 280, 280, 278, 277, 276, 274, 274, 272, 271, 270, 268, 267, 266, 264, 264, 262, 260, 260, 258, 256, 256, 254, 252, 252, 250, 248, 246, 246, 244, 242, 240, 240, 238, 236, 234];
  const ox = f < 237 ? 344 + (237 - f) * 2 : track[clamp(f - 232, 0, track.length - 1)];
  const oy = 350;
  const word = (text, x0, y0, x1, y1, start, step = 1.2) => fit(ctx, text, [ox + x0, oy + y0, ox + x1, oy + y1], HEROS, T.accent, { reveal: { f, start, step, spread: 18 } });
  word("looking", 0, 0, 79, 25, 231);
  word("dolly", 48, 26, 99, 51, 242);
  word("I", 66, 57, 69, 72, 258);
  word("think", 80, 56, 136, 72, 268);
  word("I may", 103, 78, 161, 103, 282);
  word("go out", 156, 100, 231, 122, 288);
  word("tonight", 209, 123, 294, 145, 302);
  if (f >= 263) {
    const p = clamp((f - 263) / 24);
    const r = 12 + 10 * p;
    rays(ctx, ox + 130, oy + 18, r, 8, T.accent, 0.5, -Math.PI / 2);
    star(ctx, ox + 130, oy + 18, r, r * (0.03 + 0.42 * p), 8, -Math.PI / 2);
    ctx.globalAlpha = 0.35 + 0.65 * p;
    ctx.fillStyle = T.accent;
    ctx.fill();
    ctx.globalAlpha = 1;
  }
}

function sectionSwirl(ctx, f, T, env) {
  rect(ctx, 0, 0, BASE, BASE, WHITE);
  const early = f < 328;
  moved(ctx, early ? D.swirlCamA[clamp(f, 323, 328)] : D.swirlCam[clamp(f, 323, 353)], () => {
    polys(ctx, early ? D.swirlBlackA : D.swirlBlack, T.dark);
    polys(ctx, early ? D.swirlRedA : D.swirlRed, T.accent);
    if (early) return;
    ctx.strokeStyle = T.accent;
    ctx.lineWidth = 3.2;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(125, 270);
    ctx.quadraticCurveTo(178, 138, 328, 111);
    ctx.moveTo(610, 346);
    ctx.quadraticCurveTo(612, 488, 491, 575);
    ctx.stroke();
  });
}

function swirlText(ctx, f, env) {
  moved(ctx, D.swirlCam[clamp(f, 323, 353)], () => {
    fit(ctx, "I JUST", [107, 105, 154, 145], ANTON, INK);
    fit(ctx, "WANNA", [107, 150, 162, 190], ANTON, INK);
    fit(ctx, "RIDE", [107, 196, 140, 236], ANTON, INK);
    fit(ctx, "GET HIGH", [447, 421, 471, 427], ANTON, INK);
    fit(ctx, "IN THE", [447, 428.5, 465, 434.5], ANTON, INK);
    fit(ctx, "MOONLIGHT", [447, 436, 480, 442.5], ANTON, INK);
    fit(ctx, env.wm, [430, 443.5, 478, 449], BLACK, INK, { maxWidth: true, right: true });
  });
}

function sectionFinale(ctx, f, T, env) {
  moved(ctx, D.finaleCam[clamp(f, 354, 424)], () => {
    const phase = -1.737;
    ctx.lineJoin = "miter";
    star(ctx, 357.5, 362, 217, 138, 13, phase);
    ctx.strokeStyle = T.dark;
    ctx.lineWidth = 1.6;
    ctx.stroke();
    star(ctx, 357.5, 362, 224, 143, 13, phase);
    ctx.strokeStyle = T.accent;
    ctx.lineWidth = 0.9;
    ctx.stroke();
    polys(ctx, D.finaleBlack, T.dark);
    polys(ctx, D.finaleRed, T.accent);
    fit(ctx, "GET HIGH", [545, 510, 607, 526], ANTON, INK);
    fit(ctx, "IN THE", [545, 527.5, 592, 543.5], ANTON, INK);
    fit(ctx, "MOONLIGHT", [545, 545, 627, 562], ANTON, INK);
    fit(ctx, env.wm, [520, 567.5, 634, 579], BLACK, INK, { maxWidth: true, right: true });
  });
}

function scene(ctx, frame, env, fx) {
  let cycle = STARTS.length - 1;
  while (frame < STARTS[cycle]) cycle--;
  const f = frame - STARTS[cycle];
  const T = THEMES[cycle];
  fx.swirl = false;

  if (cycle === STARTS.length - 1 && f >= 419) {
    rect(ctx, 0, 0, BASE, BASE, WHITE);
    const fade = 1 - clamp((f - 419) / 8);
    if (fade > 0) {
      ctx.globalAlpha = fade;
      sectionFinale(ctx, f, T, env);
      ctx.globalAlpha = 1;
    }
    const a = clamp((frame - 1705) / 10);
    if (a > 0 && env.photos[1]) {
      ctx.globalAlpha = a;
      cover(ctx, env.photos[1], 360 - 66.7, 360 - 66.7, 133.4, 133.4);
      ctx.globalAlpha = 1;
    }
    return cycle;
  }

  if (f < 18) {
    rect(ctx, 0, 0, BASE, BASE, WHITE);
    if (cycle > 0) {
      const prev = frame - STARTS[cycle - 1];
      const fade = 1 - clamp(f / 9);
      if (fade > 0) {
        ctx.globalAlpha = fade;
        sectionFinale(ctx, prev, THEMES[cycle - 1], env);
        ctx.globalAlpha = 1;
      }
    }
  } else if (f < 202) sectionPoster(ctx, f, T, env);
  else if (f < 231) sectionKiss(ctx, f, T);
  else if (f < 324) sectionWords(ctx, f, T);
  else if (f < 354) {
    sectionSwirl(ctx, f, T, env);
    fx.swirl = f;
  } else {
    rect(ctx, 0, 0, BASE, BASE, WHITE);
    sectionFinale(ctx, f, T, env);
  }
  return cycle;
}

function fringe(ctx, size, scratch) {
  const image = ctx.getImageData(0, 0, size, size);
  const out = image.data;
  scratch.set(out);
  const half = size / 2;
  const limit = size - 1;
  for (let y = 0; y < size; y++) {
    const dy = y - half;
    for (let x = 0; x < size; x++) {
      const dx = x - half;
      const k = 0.022 * Math.min(1, (dx * dx + dy * dy) / (half * half)) ** 2;
      if (k < 0.0015) continue;
      const i = (y * size + x) * 4;
      for (let c = 0; c < 3; c++) {
        const shift = (c - 1) * k * 0.7;
        let sum = 0;
        for (let n = 0; n < 3; n++) {
          const s = 1 + shift + (n - 1) * k * 0.45;
          const sx = Math.max(0, Math.min(limit, (half + dx * s + 0.5) | 0));
          const sy = Math.max(0, Math.min(limit, (half + dy * s + 0.5) | 0));
          sum += scratch[(sy * size + sx) * 4 + c];
        }
        out[i + c] = sum / 3;
      }
    }
  }
  ctx.putImageData(image, 0, 0);
}

function vhs(ctx, size, scratch, noise, frame) {
  const image = ctx.getImageData(0, 0, size, size);
  const out = image.data;
  scratch.set(out);
  const k = size / BASE;
  const shiftX = Math.floor(hash(frame) * size);
  const shiftY = Math.floor(hash(frame + 7) * size);
  const tear = frame % 23 < 3 ? Math.floor(hash(Math.floor(frame / 23)) * size) : -1000;
  const half = size / 2;
  for (let y = 0; y < size; y++) {
    const dy = (y - half) / half;
    let off = Math.sin(y / (9 * k) + frame * 0.9) * 0.8 * k + (hash(Math.floor(y / (3 * k)) * 13 + frame) - 0.5) * 1.6 * k;
    if (y > tear && y < tear + 26 * k) off += 9 * k * Math.sin(((y - tear) / (26 * k)) * Math.PI);
    off = Math.round(off);
    const row = y * size;
    const noiseRow = ((y + shiftY) % size) * size;
    const scan = (Math.floor(y / k) & 1) === 0 ? 0 : -3;
    for (let x = 0; x < size; x++) {
      const i = (row + x) * 4;
      let sx = x + off;
      if (sx < 0) sx = 0;
      else if (sx >= size) sx = size - 1;
      let rx = sx + 3;
      if (rx >= size) rx = size - 1;
      let bx = sx - 3;
      if (bx < 0) bx = 0;
      const r = scratch[(row + rx) * 4];
      const g = scratch[(row + sx) * 4 + 1];
      const b = scratch[(row + bx) * 4 + 2];
      const lum = (r * 0.3 + g * 0.59 + b * 0.11) * 0.25;
      const red = r * 0.75 + lum;
      const dx = (x - half) / half;
      const shade = 1 - 0.025 * (dx * dx + dy * dy);
      const n = noise[noiseRow + ((x + shiftX) % size)] + scan;
      out[i] = (4 + red * 0.687) * shade + n;
      out[i + 1] = (4 + (g * 0.75 + lum) * 0.668 + red * 0.05) * shade + n;
      out[i + 2] = (4 + (b * 0.75 + lum) * 0.639 + red * 0.09) * shade + n;
    }
  }
  ctx.putImageData(image, 0, 0);
}

const PIXELS = {
  0: "01110 10001 10011 10101 11001 10001 01110",
  1: "00100 01100 00100 00100 00100 00100 01110",
  2: "01110 10001 00001 00010 00100 01000 11111",
  3: "11110 00001 00001 01110 00001 00001 11110",
  4: "00010 00110 01010 10010 11111 00010 00010",
  5: "11111 10000 11110 00001 00001 10001 01110",
  6: "00110 01000 10000 11110 10001 10001 01110",
  7: "11111 00001 00010 00100 01000 01000 01000",
  8: "01110 10001 10001 01110 10001 10001 01110",
  9: "01110 10001 10001 01111 00001 00010 01100",
  ":": "00000 00100 00100 00000 00100 00100 00000",
  F: "11111 10000 10000 11110 10000 10000 10000",
  S: "01111 10000 10000 01110 00001 00001 11110",
  L: "10000 10000 10000 10000 10000 10000 11111",
  P: "11110 10001 10001 11110 10000 10000 10000",
  ">": "10000 11000 11100 11110 11100 11000 10000",
};

function pixelText(ctx, text, x, y, unit) {
  for (const [color, d] of [["rgba(0,0,0,0.75)", 2.4], ["#e8ecee", 0]]) {
    ctx.fillStyle = color;
    let cx = x + d;
    for (const ch of text) {
      (PIXELS[ch] || "").split(" ").forEach((row, r) => {
        for (let c = 0; c < row.length; c++) if (row[c] === "1") ctx.fillRect(cx + c * unit, y + d + r * unit * 1.25, unit, unit * 1.25);
      });
      cx += unit * 6.4;
    }
  }
}

function hud(ctx, frame) {
  pixelText(ctx, "FF>>", 146, 92, 2.6);
  pixelText(ctx, "SLP", 146, 606, 2.6);
  const t = Math.max(0, Math.floor((frame - 1265) / FPS));
  pixelText(ctx, `00:${String(t).padStart(2, "0")}`, 434, 606, 2.6);
  if (frame % 17 < 2) {
    const y = hash(Math.floor(frame / 17)) * BASE;
    for (let x = 0; x < BASE; x += 14) {
      if (hash(x + frame) < 0.3) continue;
      ctx.fillStyle = `rgba(235,240,242,${0.25 + 0.5 * hash(x * 3 + frame)})`;
      ctx.fillRect(x, y, 10 + 12 * hash(x + 5), 1.6);
    }
  }
}

export function createRenderer({ photos = [], wm = "NimzzAI", size = 1080 } = {}) {
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext("2d");
  const scratch = new Uint8ClampedArray(size * size * 4);
  let seed = 9187;
  const noise = Int8Array.from({ length: size * size }, () => {
    seed = (seed * 48271) % 2147483647;
    return (seed % 19) - 9;
  });
  const env = { photos, wm };
  const fx = {};
  return {
    frames: FRAMES,
    canvas,
    frame(index) {
      const k = size / BASE;
      ctx.setTransform(k, 0, 0, k, 0, 0);
      ctx.globalAlpha = 1;
      const cycle = scene(ctx, index, env, fx);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (fx.swirl !== false) {
        fringe(ctx, size, scratch);
        ctx.setTransform(k, 0, 0, k, 0, 0);
        swirlText(ctx, fx.swirl, env);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
      }
      if (index >= 1269) {
        vhs(ctx, size, scratch, noise, index);
        ctx.setTransform(k, 0, 0, k, 0, 0);
        hud(ctx, index);
        const dim = clamp((index - 1802) / 24);
        if (dim > 0) rect(ctx, 0, 0, BASE, BASE, `rgba(0,0,0,${dim * 0.98})`);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
      }
      return canvas;
    },
  };
}

export async function loadPhoto(file) {
  const image = await loadImage(fs.readFileSync(file));
  const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
  if (scale === 1) return image;
  const canvas = createCanvas(Math.round(image.width * scale), Math.round(image.height * scale));
  canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

async function main() {
  const { ffmpegPath, audioPath, photoPaths, outPath, wm, size } = workerData;
  const photos = await Promise.all(photoPaths.map(loadPhoto));
  const renderer = createRenderer({ photos, wm, size });
  const duration = renderer.frames / FPS;
  const args = ["-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${size}x${size}`, "-r", String(FPS), "-i", "pipe:0"];
  if (audioPath) args.push("-i", audioPath, "-map", "0:v", "-map", "1:a", "-c:a", "aac", "-b:a", "160k", "-af", "apad");
  args.push("-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-maxrate", "6000k", "-bufsize", "12000k", "-pix_fmt", "yuv420p", "-t", duration.toFixed(3), "-movflags", "+faststart", outPath);
  const ffmpeg = spawn(ffmpegPath, args, { stdio: ["pipe", "ignore", "pipe"] });
  let errors = "";
  ffmpeg.stderr.on("data", (d) => (errors = (errors + d).slice(-2000)));
  ffmpeg.stdin.on("error", () => {});
  const closed = new Promise((resolve, reject) => {
    ffmpeg.on("error", reject);
    ffmpeg.on("close", (code) => (code === 0 ? resolve() : reject(new Error(errors || `ffmpeg kode ${code}`))));
  });
  closed.catch(() => {});
  for (let i = 0; i < renderer.frames; i++) {
    if (ffmpeg.exitCode !== null || ffmpeg.stdin.destroyed) break;
    const canvas = renderer.frame(i);
    if (!ffmpeg.stdin.write(Buffer.from(canvas.data()))) {
      await Promise.race([new Promise((resolve) => ffmpeg.stdin.once("drain", resolve)), closed]);
    }
    if (i % 30 === 0) parentPort.postMessage({ progress: i / renderer.frames });
  }
  ffmpeg.stdin.end();
  await closed;
  parentPort.postMessage({ done: true, duration });
}

if (!isMainThread) await main();
