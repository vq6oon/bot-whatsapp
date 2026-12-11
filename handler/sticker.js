import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { PATHS } from "../src/config.js";
import { downloadQuotedBuffer, downloadOwnBuffer } from "../src/services/media.js";

const execFileAsync = promisify(execFile);

export const name = "sticker";

const MAX_STICKER_BYTES = 900 * 1024;
const MAX_SECONDS = 3;
// Larger frames smear webp hard, so 512 is the cap and fit-inside padding
// keeps portrait and landscape videos square without cropping.
const VIDEO_FILTER = "fps=15,scale=512:512:force_original_aspect_ratio=decrease," +
  "pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0,setsar=1,format=yuva420p";
const FALLBACK_ENCODES = [
  { fps: 15, quality: 70 },
  { fps: 12, quality: 45 },
  { fps: 10, quality: 30 },
];

export function match(ctx) {
  return ctx.text === ".sticker" || ctx.text === ".s";
}

export function pickMedia(msg, quoted) {
  const own = msg?.message;
  if (quoted?.videoMessage) return { kind: "video", quoted: true };
  if (quoted?.imageMessage) return { kind: "image", quoted: true };
  if (own?.videoMessage) return { kind: "video", quoted: false };
  if (own?.imageMessage) return { kind: "image", quoted: false };
  return null;
}

export function videoStickerArgs(input, output, { fps = 15, quality = 70 } = {}) {
  return [
    "-y",
    "-i", input,
    "-t", String(MAX_SECONDS),
    "-vf", VIDEO_FILTER.replace("fps=15", `fps=${fps}`),
    "-an",
    "-c:v", "libwebp_anim",
    "-lossless", "0",
    "-q:v", String(quality),
    "-loop", "0",
    "-f", "webp",
    output,
  ];
}

async function encodeAnimatedWebp(buffer, { encode = execFileAsync, dir = PATHS.downloads } = {}) {
  await fs.mkdir(dir, { recursive: true });
  const id = randomUUID();
  const input = path.join(dir, `sticker-${id}.mp4`);

  try {
    await fs.writeFile(input, buffer);
    let smallest = null;
    for (const options of FALLBACK_ENCODES) {
      const output = path.join(dir, `sticker-${id}-${options.quality}.webp`);
      try {
        await encode("ffmpeg", videoStickerArgs(input, output, options), {
          timeout: 120000,
          maxBuffer: 4 * 1024 * 1024,
        });
        const webp = await fs.readFile(output);
        await fs.rm(output, { force: true });
        smallest = webp;
        if (webp.length <= MAX_STICKER_BYTES) return webp;
      } catch (error) {
        await fs.rm(output, { force: true });
        throw error;
      }
    }
    // Every rung overshot the budget; the smallest attempt is still a sticker.
    return smallest;
  } finally {
    await fs.rm(input, { force: true });
  }
}

async function fetchBuffer(msg, media, quoted, quotedContext, mediaService) {
  return media.quoted
    ? mediaService.downloadQuotedBuffer(quoted, quotedContext)
    : mediaService.downloadOwnBuffer(msg);
}

export async function run(
  { sock, msg, from, quoted, quotedContext, sendText },
  mediaService = { downloadOwnBuffer, downloadQuotedBuffer },
  encode = execFileAsync,
) {
  const media = pickMedia(msg, quoted);
  if (!media) return sendText("✗ Send or reply to an image or video.");

  await sendText(media.kind === "video" ? "· Creating video sticker..." : "· Creating sticker...");

  let webp;
  try {
    const buffer = await fetchBuffer(msg, media, quoted, quotedContext, mediaService);
    if (!buffer?.length) return sendText("✗ The media is empty or could not be downloaded.");

    if (media.kind === "video") {
      webp = await encodeAnimatedWebp(buffer, { encode });
      if (!webp?.length) return sendText("✗ Could not convert the video to a sticker.");
    } else {
      const sharp = (await import("sharp")).default;
      webp = await sharp(buffer).resize(512, 512, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } }).webp().toBuffer();
    }
  } catch (error) {
    console.error("sticker:", error?.stderr || error?.message || error);
    return sendText("✗ Failed to create the sticker.");
  }

  return sock.sendMessage(from, { sticker: webp, isAnimated: media.kind === "video" });
}
