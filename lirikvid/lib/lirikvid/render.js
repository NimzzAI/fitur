import fs from "fs";
import path from "path";
import { spawnSync } from "child_process";
import { Worker } from "worker_threads";
import { fileURLToPath } from "url";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const TMP = path.join(process.cwd(), "tmp");
const STALL = 5 * 60 * 1000;
const FPS = 30;
const MAX_SECONDS = 12 * 60;
const YT_LINK = /(?:https?:\/\/)?(?:(?:www|m|music)\.)?(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:watch\?(?:[^\s#]*&)?v=|shorts\/|live\/|embed\/|v\/))([\w-]{11})(?![\w-])(?:[?&#/][^\s>]*)?/i;
const OTHER_LINK = /https?:\/\/|(?:youtube\.com|youtu\.be)\//i;
const AGENT = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36";

const fontPath = path.join(DIR, "font.ttf");
const cjkPath = ["cjk.ttf", "cjk.otf", "cjk.ttc"].map((n) => path.join(DIR, n)).find((p) => fs.existsSync(p)) || null;
if (cjkPath) GlobalFonts.registerFromPath(cjkPath, "LirikVidCjk");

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

function probe(ffmpeg, file) {
  const info = String(spawnSync(ffmpeg, ["-hide_banner", "-i", file]).stderr);
  const d = info.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const tag = (name) => info.match(new RegExp(`^\\s{4}${name}\\s*:\\s*(.+)$`, "im"))?.[1]?.trim() || "";
  return {
    duration: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : 0,
    hasAudio: /Stream #.*Audio:/.test(info),
    title: tag("title"),
    artist: tag("artist"),
  };
}

const plain = (s) =>
  String(s || "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

function similarity(query, candidate) {
  const words = plain(query).split(" ").filter(Boolean);
  const have = plain(candidate);
  if (!words.length) return 0;
  return words.filter((w) => have.includes(w)).length / words.length;
}

async function lrcSearch(query) {
  if (!query) return [];
  try {
    const res = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(query)}`, {
      headers: { "user-agent": AGENT, referer: `https://lrclib.net/search/${encodeURIComponent(query)}` },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return [];
    const list = await res.json();
    if (!Array.isArray(list)) return [];
    return list
      .filter((x) => x.syncedLyrics && !x.instrumental)
      .map((x) => ({
        artist: x.artistName || "",
        title: x.trackName || x.name || "",
        duration: Number(x.duration) || 0,
        synced: x.syncedLyrics,
        score: similarity(query, `${x.artistName} ${x.trackName}`),
      }))
      .filter((x) => x.score >= 0.5);
  } catch (err) {
    console.error("[LIRIKVID lrclib]", err?.message || err);
    return [];
  }
}

function parseLrc(text, offset) {
  const lines = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const marks = [...raw.matchAll(/\[(\d+):(\d+(?:[.:]\d+)?)\]/g)];
    if (!marks.length) continue;
    const words = raw.replace(/\[[^\]]*\]/g, "").replace(/<[^>]*>/g, "").trim();
    for (const mark of marks) {
      lines.push({ t: Math.max(0, Number(mark[1]) * 60 + Number(mark[2].replace(":", ".")) + offset), text: words });
    }
  }
  return lines.sort((a, b) => a.t - b.t);
}

function canDraw(text) {
  const rare = Array.from(new Set(Array.from(text).filter((c) => c.codePointAt(0) > 0x2e7f && /\p{L}/u.test(c)))).slice(0, 6);
  if (!rare.length) return true;
  const canvas = createCanvas(64, 64);
  const ctx = canvas.getContext("2d");
  const paint = (char) => {
    ctx.clearRect(0, 0, 64, 64);
    ctx.fillStyle = "#fff";
    ctx.font = '40px "LirikVidCjk", "Noto Sans CJK JP", "Noto Sans CJK SC", "Noto Sans JP", "DejaVu Sans", sans-serif';
    ctx.fillText(char, 8, 48);
    return Buffer.from(canvas.data()).toString("base64");
  };
  const missing = paint("\u{10FFFD}");
  const blank = paint(" ");
  return rare.every((c) => {
    const got = paint(c);
    return got !== missing && got !== blank;
  });
}

function pickLyrics(list, chosen, duration) {
  if (!list.length) return { entry: null, blocked: false };
  const name = plain((chosen || list[0]).title);
  const same = list.filter((x) => plain(x.title) === name);
  const pool = same.length ? same : list;
  const ranked = [...pool].sort(
    (a, b) => Math.round(Math.abs(a.duration - duration) / 3) - Math.round(Math.abs(b.duration - duration) / 3) || b.score - a.score,
  );
  const entry = ranked.find((x) => canDraw(x.synced));
  return { entry: entry || null, blocked: !entry };
}

function parseVideoTitle(video) {
  const cleaned = String(video.title || "")
    .replace(/[\(\[\{【][^\)\]\}】]*(official|video|audio|lyrics?|lirik|visuali[sz]er|mv|m\/v|hd|4k|color coded)[^\)\]\}】]*[\)\]\}】]/gi, "")
    .replace(/\s*\|.*$/, "")
    .replace(/\b(official (music )?video|official audio|lyric video|lyrics)\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  const parts = cleaned.split(/\s+[-–—]\s+/);
  if (parts.length >= 2) return { artist: parts[0], title: parts.slice(1).join(" - ") };
  const channel = String(video.author?.name || "").replace(/\s*-\s*Topic$|VEVO$|\s*Official$/i, "");
  return { artist: channel, title: cleaned || String(video.title || "Unknown") };
}

const UNWANTED = /\b(cover|karaoke|remix|sped|slowed|reverb|nightcore|live|reaction|instrumental|1 hour|loop)\b/i;

export function parseYoutube(text) {
  const match = String(text || "").match(YT_LINK);
  if (!match) return null;
  return { id: match[1], raw: match[0], url: `https://www.youtube.com/watch?v=${match[1]}` };
}

async function videoFromLink({ id, url }) {
  try {
    const { default: yts } = await import("yt-search");
    const video = await yts({ videoId: id });
    if (video?.title) return { ...video, videoId: id, url, seconds: Number(video.seconds ?? video.duration?.seconds) || 0 };
  } catch (err) {
    console.error("[LIRIKVID youtube]", err?.message || err);
  }
  const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(20000) }).catch(() => null);
  if (!res?.ok) throw new Error("Video tidak bisa dibuka. Pastikan link-nya benar, videonya publik, dan tidak dibatasi umur");
  const info = await res.json();
  return { videoId: id, url, title: info.title, author: { name: info.author_name }, seconds: 0 };
}

function splitName(text) {
  const parts = text.split(/\s+[-–—]\s+/);
  return parts.length >= 2 ? { artist: parts[0], title: parts.slice(1).join(" - ") } : { artist: "", title: text };
}

function checkLength(seconds) {
  if (seconds > MAX_SECONDS + 5) throw new Error(`Videonya kepanjangan, maksimal ${MAX_SECONDS / 60} menit`);
}

async function searchVideos(query) {
  const { search } = await import("../../x-system/src/scrape/yt-search.js");
  const result = await search(query);
  const videos = (result?.results || []).filter((v) => v.type === "video");
  if (!videos.length) throw new Error("Lagu tidak ditemukan di YouTube");
  const normal = videos.filter((v) => v.seconds >= 30 && v.seconds <= 720);
  return (normal.length ? normal : videos).slice(0, 8);
}

function relevant(list, video) {
  const where = `${video.title} ${video.author?.name || ""}`;
  const strong = list
    .filter((c) => similarity(c.title, video.title) >= 0.75)
    .map((c) => ({ ...c, score: c.score + similarity(c.artist, where) }));
  if (strong.length) return strong;
  return list.filter((c) => c.score >= 0.99 && Math.abs(c.duration - video.seconds) <= 5);
}

function closestVideo(videos, candidates, query) {
  const first = videos[0];
  if (!candidates.length) return first;
  const best = [...candidates].sort((a, b) => b.score - a.score)[0];
  const ranked = videos
    .map((v, i) => ({ v, i }))
    .filter(({ v }) => similarity(best.title, v.title) >= 0.75 && (!UNWANTED.test(v.title) || UNWANTED.test(query)))
    .map(({ v, i }) => {
      const diff = Math.min(...candidates.filter((c) => c.score >= best.score - 0.2).map((c) => Math.abs(v.seconds - c.duration)));
      return { v, diff, cost: diff + i * 0.6 };
    })
    .sort((a, b) => a.cost - b.cost);
  return ranked[0] && ranked[0].diff <= 8 ? ranked[0].v : first;
}

async function thumbnail(video) {
  const urls = [
    `https://i.ytimg.com/vi/${video.videoId}/maxresdefault.jpg`,
    `https://i.ytimg.com/vi/${video.videoId}/hqdefault.jpg`,
    video.image || video.thumbnail,
  ];
  for (const url of urls.filter(Boolean)) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) continue;
      const data = Buffer.from(await res.arrayBuffer());
      if (data.length > 3000) return data;
    } catch {}
  }
  return null;
}

async function fallbackBackground(file) {
  const canvas = createCanvas(1280, 720);
  const ctx = canvas.getContext("2d");
  const g = ctx.createLinearGradient(0, 0, 1280, 720);
  g.addColorStop(0, "#0b1030");
  g.addColorStop(0.55, "#2b3fae");
  g.addColorStop(1, "#7fd4ff");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 1280, 720);
  fs.writeFileSync(file, canvas.toBuffer("image/png"));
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

async function render(job, hooks) {
  const ffmpegPath = await findFfmpeg();
  fs.mkdirSync(TMP, { recursive: true });
  const dir = fs.mkdtempSync(path.join(TMP, "lirikvid-"));
  let keep = false;
  try {
    const input = String(job.query || "").trim();
    const link = parseYoutube(input);
    const query = link ? input.replace(link.raw, " ").replace(/\s{2,}/g, " ").replace(/^[\s\-–—|:<>]+|[\s\-–—|:<>]+$/g, "") : input;
    if (!job.audio && !link && OTHER_LINK.test(input)) throw new Error("Link itu belum didukung. Kirim link video YouTube (bukan playlist atau channel), atau ketik judul lagunya");
    let audioPath = path.join(dir, "audio.bin");
    let candidates = [];
    let chosen = null;
    let meta = { title: "", artist: "" };
    let video = null;
    let duration = 0;
    let typed = false;

    if (job.audio) {
      fs.writeFileSync(audioPath, job.audio);
      const info = probe(ffmpegPath, audioPath);
      if (!info.hasAudio) throw new Error("File itu tidak punya audio");
      duration = info.duration;
      meta = query ? splitName(query) : { artist: info.artist, title: info.title };
      candidates = (await lrcSearch(query || [info.artist, info.title].filter(Boolean).join(" "))).filter((c) => c.score >= 0.75);
      chosen = [...candidates].sort((a, b) => b.score - a.score)[0] || null;
    } else {
      const videos = link ? [await videoFromLink(link)] : await searchVideos(query);
      if (link) checkLength(videos[0].seconds);
      const guess = parseVideoTitle(videos[0]);
      const found = query ? await lrcSearch(query) : [];
      let matches = link ? found.filter((c) => c.score >= 0.75) : relevant(found, videos[0]);
      typed = Boolean(link && query) && (job.noLyrics || !matches.length);
      if (!matches.length) matches = relevant(await lrcSearch(`${guess.artist} ${guess.title}`.trim()), videos[0]);
      if (!matches.length) matches = relevant(await lrcSearch(guess.title), videos[0]);
      video = link ? videos[0] : closestVideo(videos, matches, query);
      const { ytdlv2 } = await import("../../x-system/src/scrape/media-tools.js");
      const file = await ytdlv2(video.url || `https://www.youtube.com/watch?v=${video.videoId}`, "mp3", 128);
      if (!file?.download || !fs.existsSync(file.download)) throw new Error("Gagal download lagu");
      fs.copyFileSync(file.download, audioPath);
      fs.rmSync(file.download, { force: true });
      duration = probe(ffmpegPath, audioPath).duration || video.seconds || 0;
      if (link) checkLength(duration);
      meta = link && query ? splitName(query) : parseVideoTitle(video);
      candidates = matches;
      chosen = [...candidates].sort((a, b) => b.score - a.score)[0] || null;
    }

    const { entry, blocked } = pickLyrics(candidates, chosen, duration);
    if (entry && !typed && (!job.audio || !query)) meta = { artist: entry.artist, title: entry.title };
    else if (entry && job.audio && !meta.artist) meta = { artist: entry.artist, title: entry.title };
    const lyrics = entry && !job.noLyrics ? parseLrc(entry.synced, job.offset || 0) : [];
    const title = meta.title || "Now Playing";
    const artist = meta.artist || (meta.title ? "" : job.sender || "");

    const bgPath = path.join(dir, "bg.img");
    const picture = job.background || (video ? await thumbnail(video) : null);
    if (picture) fs.writeFileSync(bgPath, picture);
    else await fallbackBackground(bgPath);

    const height = job.hd ? 1080 : 720;
    const width = job.hd ? 1920 : 1280;
    const budget = (job.hd ? 95 : 60) * 1024 * 1024 * 8;
    const maxrate = Math.round(Math.min(job.hd ? 6000 : 3200, Math.max(300, (budget / Math.max(duration, 1) - 128000) / 1000)));
    const info = {
      title,
      artist,
      duration,
      height,
      hasLyrics: lyrics.length > 0,
      lyricsBlocked: blocked,
      lyricsDrift: entry && !job.noLyrics ? Math.abs(entry.duration - duration) : 0,
    };
    await hooks.onInfo?.(info);

    const outPath = path.join(dir, "video.mp4");
    const result = await runWorker(
      { ffmpegPath, audioPath, bgPath, outPath, width, height, fps: FPS, maxrate, title, artist, lyrics, fontPath, cjkPath },
      hooks.onProgress,
    );
    keep = true;
    return {
      ...info,
      duration: result.duration,
      beats: result.beats,
      drops: result.drops,
      path: outPath,
      size: fs.statSync(outPath).size,
      cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
    };
  } finally {
    if (!keep) fs.rmSync(dir, { recursive: true, force: true });
  }
}

let queue = Promise.resolve();
let waiting = 0;

export const queueLength = () => waiting;

export function renderLirikVideo(job, hooks = {}) {
  waiting++;
  const task = queue.then(() => render(job, hooks)).finally(() => waiting--);
  queue = task.catch(() => {});
  return task;
}
