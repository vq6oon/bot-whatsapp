import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { PATHS } from "../src/config.js";
import { downloadQuotedBuffer, downloadOwnBuffer } from "../src/services/media.js";
import { probeVideoStreams } from "../src/services/transcode.js";
import { canSendSoundSticker, sendSoundSticker } from "../src/services/sound-sticker.js";

const execFileAsync = promisify(execFile);

export const name = "sticker";

const MAX_STICKER_BYTES = 900 * 1024;
const MAX_SECONDS = 3;
const MAX_SOUND_INPUT_BYTES = 20 * 1024 * 1024;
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
  return /^\.(?:sticker|s)(?:\s|$)/.test(ctx.text);
}

// GIFs and videos often arrive wrapped in documentMessage when the sender
// picks "Send as document"; classify by mimetype so they still convert.
function documentKind(document) {
  const mimetype = String(document?.mimetype || "").toLowerCase();
  if (mimetype === "image/gif" || mimetype === "image/webp") return "gif";
  if (mimetype.startsWith("video/")) return "video";
  if (mimetype.startsWith("image/")) return "image";
  return null;
}

function mediaOf(message) {
  if (message?.videoMessage) return { kind: "video" };
  if (message?.imageMessage) return { kind: "image" };
  if (message?.documentMessage) {
    const kind = documentKind(message.documentMessage);
    if (kind) return { kind };
  }
  return null;
}

export function pickMedia(msg, quoted) {
  const fromQuoted = mediaOf(quoted);
  if (fromQuoted) return { ...fromQuoted, quoted: true };
  const own = mediaOf(msg?.message);
  if (own) return { ...own, quoted: false };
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

export function stickerAudioArgs(input, output) {
  return [
    "-y", "-i", input, "-t", String(MAX_SECONDS), "-map", "0:a:0", "-vn",
    "-c:a", "libopus", "-ar", "48000", "-ac", "1", "-b:a", "64k",
    "-avoid_negative_ts", "make_zero", "-f", "ogg", output,
  ];
}

export async function encodeVideoSticker(buffer, { sound = false, encode = execFileAsync, dir = PATHS.downloads, extension = "mp4" } = {}) {
  await fs.mkdir(dir, { recursive: true });
  const id = randomUUID();
  const input = path.join(dir, `sticker-${id}.${extension}`);
  const audioOutput = path.join(dir, `sticker-${id}.ogg`);

  try {
    await fs.writeFile(input, buffer);
    let audio;
    if (sound) {
      const probe = (command, args, options) => encode(command, args, { ...options, timeout: 30000 });
      const { hasAudio } = await probeVideoStreams(input, probe);
      if (!hasAudio) throw new Error("The video has no audio track. Use .sticker for a silent sticker.");
      await encode("ffmpeg", stickerAudioArgs(input, audioOutput), {
        timeout: 120000,
        maxBuffer: 4 * 1024 * 1024,
      });
      audio = await fs.readFile(audioOutput);
      if (!audio.length) throw new Error("The extracted audio is empty.");
    }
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
        if (webp.length <= MAX_STICKER_BYTES) return { sticker: webp, audio };
      } catch (error) {
        await fs.rm(output, { force: true });
        throw error;
      }
    }
    if (sound) throw new Error("The animation is too large. Try a simpler or shorter video.");
    return { sticker: smallest, audio };
  } finally {
    await fs.rm(input, { force: true });
    await fs.rm(audioOutput, { force: true });
  }
}

async function fetchBuffer(msg, media, quoted, quotedContext, mediaService) {
  return media.quoted
    ? mediaService.downloadQuotedBuffer(quoted, quotedContext)
    : mediaService.downloadOwnBuffer(msg);
}

export async function run(
  { sock, msg, from, text = ".sticker", quoted, quotedContext, sendText },
  mediaService = { downloadOwnBuffer, downloadQuotedBuffer },
  encode = execFileAsync,
  sendSound = sendSoundSticker,
) {
  const args = text.trim().split(/\s+/).slice(1);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--sound")) {
    return sendText("Format: .sticker [--sound] / .s [--sound]\n· Sound: send or reply to a video with audio.");
  }
  const sound = args[0] === "--sound";
  const media = pickMedia(msg, quoted);
  if (!media) return sendText("✗ Send or reply to an image or video.");
  if (sound && media.kind !== "video") return sendText("✗ Sound stickers need a video with audio. Send or reply to one with .sticker --sound.");
  if (sound && !canSendSoundSticker(from)) return sendText("✗ Sound stickers are only supported in private and group chats.");
  const source = media.quoted ? quoted : msg?.message;
  if (sound && Number(source?.videoMessage?.fileLength || source?.documentMessage?.fileLength) > MAX_SOUND_INPUT_BYTES) {
    return sendText("✗ Video too large. Sound stickers accept up to 20 MB.");
  }

  await sendText(sound ? "· Creating sound sticker (first 3 seconds)..." : media.kind === "image" ? "· Creating sticker..." : "· Creating video sticker...");

  let webp;
  let audio;
  try {
    const buffer = await fetchBuffer(msg, media, quoted, quotedContext, mediaService);
    if (!buffer?.length) return sendText("✗ The media is empty or could not be downloaded.");
    if (sound && buffer.length > MAX_SOUND_INPUT_BYTES) return sendText("✗ Video too large. Sound stickers accept up to 20 MB.");

    if (media.kind === "video" || media.kind === "gif") {
      ({ sticker: webp, audio } = await encodeVideoSticker(buffer, {
        sound,
        encode,
        extension: media.kind === "gif" ? "gif" : "mp4",
      }));
      if (!webp?.length) return sendText("✗ Could not convert the video to a sticker.");
    } else {
      const sharp = (await import("sharp")).default;
      webp = await sharp(buffer).resize(512, 512, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } }).webp().toBuffer();
    }
  } catch (error) {
    console.error("sticker:", error?.stderr || error?.message || error);
    if (sound && !error?.stderr && !error?.code) return sendText(`✗ ${error.message}`);
    return sendText("✗ Failed to create the sticker.");
  }

  if (sound) {
    try {
      return await sendSound(sock, from, { sticker: webp, audio });
    } catch (error) {
      console.error("sound sticker:", error?.message || error);
      return sendText("✗ Failed to send the sound sticker. Try again and make sure WhatsApp is up to date.");
    }
  }
  return sock.sendMessage(from, { sticker: webp, isAnimated: media.kind !== "image" });
}
