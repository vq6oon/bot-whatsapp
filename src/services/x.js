import fetch from "node-fetch";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { PATHS } from "../config.js";
import {
  encodeWhatsAppVideo,
  needsWhatsAppTranscode,
  probeVideoStreams,
} from "./transcode.js";

export const FXTWITTER_BASE = process.env.FXTWITTER_BASE_URL || "https://api.fxtwitter.com";
// X serves every rendition from video.twimg.com without a login, so the bot
// never needs an X account or the yt-dlp guest-token dance.
export const X_MAX_VIDEO_BYTES = Number(process.env.X_MAX_VIDEO_MB || 64) * 1024 * 1024;
export const X_QUALITIES = new Set(["360", "480", "720", "1080", "best"]);

// Mirrors and short forms people paste: x.com, twitter.com, mobile.*, and the
// embed proxies (fxtwitter/vxtwitter/fixupx/fixvx) that keep the status path.
const X_HOSTS = new Set([
  "x.com", "twitter.com", "mobile.x.com", "mobile.twitter.com",
  "www.x.com", "www.twitter.com", "fxtwitter.com", "vxtwitter.com",
  "fixupx.com", "fixvx.com",
]);

export function isXUrl(value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  const hostname = parsed.hostname.toLowerCase();
  return X_HOSTS.has(hostname) && Boolean(xStatusId(value));
}

export function xStatusId(value) {
  const match = String(value).match(/\/(?:i\/)?(?:web\/)?status(?:es)?\/(\d+)/i);
  return match ? match[1] : null;
}

export function normalizeXUrl(value) {
  const id = xStatusId(value);
  return id ? `https://x.com/i/status/${id}` : null;
}

// Media list as { type, url, ... } regardless of which shape the API used.
// `media.all` interleaves photos and videos in post order; older responses
// only carry separate `photos`/`videos` arrays.
export function parseXStatus(payload) {
  const status = payload?.status || payload?.tweet;
  if (!status) return null;
  if (payload?.code && payload.code !== 200) return null;

  const media = status.media || {};
  const all = Array.isArray(media.all) && media.all.length
    ? media.all
    : [...(media.photos || []), ...(media.videos || [])];
  const items = all
    .filter((item) => item?.url && ["photo", "video", "gif", "mosaic_photo"].includes(item.type))
    .map((item) => ({
      type: item.type === "gif" ? "video" : item.type,
      url: item.url,
      width: item.width,
      height: item.height,
      duration: item.duration,
      formats: item.formats,
      mosaic: item.formats?.jpeg || item.formats?.webp,
    }));

  return {
    id: status.id,
    url: status.url || (status.id ? `https://x.com/i/status/${status.id}` : null),
    text: status.text || "",
    author: status.author
      ? {
          name: status.author.name,
          screenName: status.author.screen_name,
          url: status.author.url,
        }
      : null,
    media: items,
  };
}

// video.twimg.com renditions are plain mp4 files; the m3u8 playlist entry is a
// streaming manifest, not a file the bot can save and send.
export function videoRenditions(item) {
  const formats = Array.isArray(item?.formats) ? item.formats : [];
  return formats
    .filter((format) => format?.url && format.container === "mp4")
    .map((format) => {
      const dims = String(format.url).match(/\/(\d+)x(\d+)\//);
      const width = format.width ?? (dims ? Number(dims[1]) : item?.width) ?? 0;
      const height = format.height ?? (dims ? Number(dims[2]) : item?.height) ?? 0;
      return {
        url: format.url,
        codec: format.codec,
        bitrate: format.bitrate || 0,
        size: format.size || null,
        width,
        height,
        shortSide: Math.min(width, height),
      };
    })
    .sort((a, b) => b.shortSide - a.shortSide || b.bitrate - a.bitrate);
}

// Prefer the highest h264 rendition at or below the requested resolution.
// h264 decodes on every WhatsApp client; hevc/av1 renditions would need a
// full re-encode. Falls back to the smallest rendition when the request is
// below everything X offers.
export function pickVideoRendition(item, quality = "best", maxBytes = X_MAX_VIDEO_BYTES) {
  const renditions = videoRenditions(item);
  if (!renditions.length) return null;
  const fits = renditions.filter((r) => !r.size || r.size <= maxBytes);
  const pool = fits.length ? fits : [renditions.at(-1)];
  const wanted = quality === "best" ? Infinity : Number(quality);

  const h264 = pool.filter((r) => !r.codec || r.codec === "h264");
  const usable = h264.length ? h264 : pool;
  const under = usable.filter((r) => r.shortSide <= wanted);
  const chosen = under.length ? under[0] : usable.at(-1);
  return chosen;
}

export function xCaption(status, originalUrl) {
  const author = status.author
    ? `${status.author.name} (@${status.author.screenName})`
    : "X post";
  const body = String(status.text || "").replace(/https:\/\/t\.co\/\w+/g, "").trim();
  const trimmed = body.length > 600 ? `${body.slice(0, 597)}...` : body;
  return [`· X · ${author}`, "", trimmed, "", originalUrl]
    .filter((line, index, lines) => !(line === "" && lines[index - 1] === ""))
    .join("\n")
    .trim();
}

export function xDownloadError(error) {
  if (error?.code === "ENOENT") return "✗ ffmpeg is missing. Install ffmpeg to convert this video.";
  if (error?.name === "404" || error?.code === 404) {
    return "✗ X returned no post. It may be deleted, protected, or age-restricted.";
  }
  const detail = error?.message ? `\n· reason: ${String(error.message).slice(0, 180)}` : "";
  return "✗ Failed to download the X media. Try again later." + detail;
}

async function fetchJson(url, fetchImpl = fetch) {
  const response = await fetchImpl(url, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; kamui-bot)" },
  });
  if (!response.ok) {
    const error = new Error(`fxtwitter answered ${response.status}`);
    error.code = response.status;
    error.name = String(response.status);
    throw error;
  }
  const payload = await response.json();
  if (payload?.code && payload.code !== 200) {
    const error = new Error(payload?.message || `fxtwitter answered ${payload.code}`);
    error.code = payload.code;
    throw error;
  }
  return payload;
}

async function saveResponse(url, filePath, fetchImpl = fetch) {
  const response = await fetchImpl(url, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; kamui-bot)" },
  });
  if (!response.ok) {
    const error = new Error(`media host answered ${response.status}`);
    error.code = response.status;
    throw error;
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  await fs.writeFile(filePath, buffer);
  return buffer;
}

// Downloads every photo, or the single best video, of one X post. Each item
// carries its own buffer and path so the handler can send several messages and
// still clean up exactly what landed on disk.
export async function downloadX(
  url,
  quality = "best",
  {
    fetchJson: fetchMeta = fetchJson,
    fetchBytes = fetch,
    downloadsDir = null,
    probe = probeVideoStreams,
    encode = encodeWhatsAppVideo,
  } = {},
) {
  const id = xStatusId(url);
  if (!id) throw new Error("Not an X post URL.");

  const payload = await fetchMeta(`${FXTWITTER_BASE}/2/status/${id}`);
  const status = parseXStatus(payload);
  if (!status) throw new Error("X returned no post.");
  if (!status.media.length) {
    const error = new Error("This post has no photo or video.");
    error.empty = true;
    throw error;
  }

  const dir = downloadsDir || PATHS.downloads;
  await fs.mkdir(dir, { recursive: true });
  const prefix = `x-${randomUUID()}`;
  const items = [];

  try {
    for (const [index, item] of status.media.entries()) {
      if (item.type === "video") {
        const rendition = pickVideoRendition(item, quality);
        if (!rendition) continue;
        const rawPath = path.join(dir, `${prefix}-${index}.mp4`);
        await saveResponse(rendition.url, rawPath, fetchBytes);

        let streams;
        try {
          streams = await probe(rawPath);
        } catch {
          streams = { videoCodec: null, audioCodec: null, hasAudio: true };
        }
        let finalPath = rawPath;
        if (needsWhatsAppTranscode(streams, "mp4")) {
          const encodedPath = path.join(dir, `${prefix}-${index}-wa.mp4`);
          await encode(rawPath, encodedPath, streams.hasAudio);
          await fs.rm(rawPath, { force: true });
          finalPath = encodedPath;
        }
        const buffer = await fs.readFile(finalPath);
        items.push({
          type: "video",
          fileName: `${prefix}-${index}.mp4`,
          mimeType: "video/mp4",
          buffer,
          size: buffer.length,
          filePath: finalPath,
          width: rendition.width,
          height: rendition.height,
        });
      } else {
        const source = item.type === "mosaic_photo" ? item.mosaic : item.url;
        if (!source) continue;
        const extension = /\.png(\?|$)/i.test(source) || item.mosaic === source ? "png" : "jpg";
        const photoPath = path.join(dir, `${prefix}-${index}.${extension}`);
        const buffer = await saveResponse(source, photoPath, fetchBytes);
        items.push({
          type: "photo",
          fileName: `${prefix}-${index}.${extension}`,
          mimeType: extension === "png" ? "image/png" : "image/jpeg",
          buffer,
          size: buffer.length,
          filePath: photoPath,
          width: item.width,
          height: item.height,
        });
      }
    }
    if (!items.length) {
      const error = new Error("X returned no downloadable media.");
      error.empty = true;
      throw error;
    }
  } catch (error) {
    await Promise.all(items.map((item) => fs.rm(item.filePath, { force: true })));
    const leftovers = await fs.readdir(dir).catch(() => []);
    await Promise.all(leftovers
      .filter((name) => name.startsWith(prefix))
      .map((name) => fs.rm(path.join(dir, name), { force: true })));
    throw error;
  }

  return { status, items };
}

export async function removeDownloadedFile(filePath) {
  if (filePath) await fs.rm(filePath, { force: true });
}
