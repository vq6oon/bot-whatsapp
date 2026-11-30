import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { PATHS } from "../config.js";
import { youtubeDlCommand, ytdlpFailureDetail } from "./youtube.js";

const execFileAsync = promisify(execFile);

export const IG_RETRY_ATTEMPTS = 6;
const IG_MEDIA_EXTS = new Set(["mp4", "m4v", "webm", "jpg", "jpeg", "png"]);

// WhatsApp Android cannot play many container/codec combos yt-dlp hands back for
// reels: HEVC/VP9/AV1 video, 10-bit pixel formats, or webm/m4v mislabeled as
// video/mp4. mpv plays them all, which is why the file opens on the desktop.
// Probe the streams and re-encode anything outside H.264/AAC in an mp4.
export function probeVideoStreams(filePath, probe = execFileAsync) {
  return probe(
    "ffprobe",
    ["-v", "error", "-show_entries", "stream=codec_type,codec_name", "-of", "json", filePath],
    { maxBuffer: 1024 * 1024 },
  ).then(({ stdout }) => {
    const parsed = JSON.parse(stdout);
    const streams = Array.isArray(parsed?.streams) ? parsed.streams : [];
    const video = streams.find((stream) => stream.codec_type === "video");
    const audio = streams.find((stream) => stream.codec_type === "audio");
    return {
      videoCodec: video?.codec_name,
      audioCodec: audio?.codec_name,
      hasAudio: Boolean(audio),
    };
  });
}

export function needsWhatsAppTranscode({ videoCodec, audioCodec, hasAudio }, extension) {
  if (extension === "mp4" && videoCodec === "h264" &&
      (!hasAudio || audioCodec === "aac" || audioCodec === "opus")) {
    return false;
  }
  return true;
}

// H.264/AAC with YUV420p and faststart: the widest-compatible profile for
// WhatsApp media. m4v/webm are always re-contained to mp4 here so the mimetype
// sent to the client matches what the container really is.
export function encodeWhatsAppVideo(input, output, hasAudio, encoder = execFileAsync) {
  const args = [
    "-y",
    "-i", input,
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-crf", "23",
    "-pix_fmt", "yuv420p",
    "-movflags", "+faststart",
  ];
  if (hasAudio) args.push("-c:a", "aac", "-b:a", "128k");
  args.push(output);
  return encoder("ffmpeg", args, { timeout: 600000, maxBuffer: 4 * 1024 * 1024 });
}

export function restartTor(torRunner = execFileAsync) {
  return torRunner("systemctl", ["restart", "tor"], { timeout: 30000 });
}

export function isInstagramUrl(value) {
  let hostname;
  try {
    hostname = new URL(value).hostname.toLowerCase();
  } catch {
    return false;
  }
  return hostname === "instagram.com" || hostname.endsWith(".instagram.com");
}

// yt-dlp's IG extractor fails anonymously when Instagram rate-limits the exit
// IP (login redirect) or returns an empty media payload. Rotating the Tor
// circuit gives a fresh IP, same as the Telegram bot's /ig does.
export function igRecoverableFailure(error) {
  const detail = ytdlpFailureDetail(error);
  return /rate-limit|empty media|login page|redirected/i.test(detail);
}

export async function downloadInstagram(
  url,
  runCommand = execFileAsync,
  torRestart = restartTor,
  sleepMs = 8000,
  probe = probeVideoStreams,
  encode = encodeWhatsAppVideo,
) {
  const { default: youtubedl } = await import("youtube-dl-exec");
  const command = youtubeDlCommand(youtubedl);
  await fs.mkdir(PATHS.downloads, { recursive: true });

  const prefix = `instagram-${randomUUID()}`;
  const outputTemplate = path.join(PATHS.downloads, `${prefix}.%(ext)s`);

  const common = {
    output: outputTemplate,
    noWarnings: true,
    noPlaylist: true,
    restrictFilenames: true,
    mergeOutputFormat: "mp4",
    maxFilesize: "200M",
  };
  // A logged-in Instagram cookie (Netscape export in IG_COOKIES) bypasses the
  // anonymous per-IP rate limit that Tor exits and datacenter IPs keep hitting.
  if (process.env.IG_COOKIES) common.cookies = process.env.IG_COOKIES;
  const proxy = process.env.YOUTUBE_PROXY;
  if (proxy) common.proxy = proxy;

  const runYtdlp = (args) =>
    runCommand(command.file, [...command.prefix, url, ...youtubedl.args(args)], {
      maxBuffer: 4 * 1024 * 1024,
    });

  const cleanupPartials = async () => {
    const partials = await fs.readdir(PATHS.downloads).catch(() => []);
    await Promise.all(partials
      .filter((name) => name.startsWith(`${prefix}.`))
      .map((name) => fs.rm(path.join(PATHS.downloads, name), { force: true })));
  };

  try {
    let lastError = null;
    for (let attempt = 0; attempt < IG_RETRY_ATTEMPTS; attempt += 1) {
      try {
        await runYtdlp(common);
        lastError = null;
        break;
      } catch (error) {
        lastError = error;
        await cleanupPartials();
        if (igRecoverableFailure(error) && attempt < IG_RETRY_ATTEMPTS - 1) {
          console.warn(
            `instagram: blocked on attempt ${attempt + 1}, cycling tor: ${ytdlpFailureDetail(error)}`,
          );
          try {
            await torRestart();
            await new Promise((resolve) => setTimeout(resolve, sleepMs));
          } catch (torError) {
            console.error("instagram: tor restart failed:", torError?.message || torError);
          }
          continue;
        }
        throw error;
      }
    }
    if (lastError) throw lastError;

    const candidates = (await fs.readdir(PATHS.downloads))
      .filter((name) => name.startsWith(`${prefix}.`));
    if (candidates.length !== 1) {
      throw new Error("Instagram downloader did not produce one media file.");
    }

    const fileName = candidates[0];
    const filePath = path.join(PATHS.downloads, fileName);
    const extension = path.extname(fileName).slice(1).toLowerCase();

    let finalName = fileName;
    let finalPath = filePath;
    let finalExtension = extension;
    let mimeType = ["mp4", "m4v", "webm"].includes(extension) ? "video/mp4" : "image/jpeg";

    // Re-encode unless the source is already a WhatsApp-compatible mp4. Desktop
    // players (mpv, VLC) decode the raw reel fine, so the only symptom was the
    // Android WhatsApp client refusing the file.
    if (["mp4", "m4v", "webm"].includes(extension)) {
      let streams;
      try {
        streams = await probe(filePath);
      } catch (probeError) {
        console.warn("instagram: ffprobe failed, transcoding anyway:", probeError?.message || probeError);
        streams = { videoCodec: null, audioCodec: null, hasAudio: true };
      }
      if (needsWhatsAppTranscode(streams, extension)) {
        const rawName = fileName.replace(/\.[^.]+$/, "");
        // Keep a distinct output name: ffmpeg refuses to edit an existing file
        // in-place, and the raw reel often already carries the .mp4 extension.
        finalName = `${rawName}-wa.mp4`;
        finalPath = path.join(PATHS.downloads, finalName);
        await encode(filePath, finalPath, streams.hasAudio);
        // The raw reel file no longer matches the returned path; remove it so
        // the handler's cleanup does not leave it behind.
        await fs.rm(filePath, { force: true });
      }
      finalExtension = "mp4";
      mimeType = "video/mp4";
    }

    const buffer = await fs.readFile(finalPath);
    const finalStat = await fs.stat(finalPath);

    return {
      title: finalName.replace(/\.[^.]+$/, ""),
      fileName: finalName,
      mimeType,
      extension: finalExtension,
      size: finalStat.size,
      buffer,
      filePath: finalPath,
    };
  } catch (error) {
    await cleanupPartials();
    throw error;
  }
}

export function instagramDownloadError(error) {
  const detail = ytdlpFailureDetail(error);
  const reason = detail ? `\n· reason: ${detail}` : "";
  if (error?.code === "ENOENT") {
    return "✗ yt-dlp could not run. Install yt-dlp, or point YTDLP_BIN at it." + reason;
  }
  return "✗ Failed to download the Instagram media. Try again later." + reason;
}

export async function removeDownloadedFile(filePath) {
  if (filePath) await fs.rm(filePath, { force: true });
}
