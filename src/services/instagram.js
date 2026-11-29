import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { PATHS } from "../config.js";
import { youtubeDlCommand, ytdlpFailureDetail } from "./youtube.js";

const execFileAsync = promisify(execFile);

export const IG_RETRY_ATTEMPTS = 4;
const IG_MEDIA_EXTS = new Set(["mp4", "m4v", "webm", "jpg", "jpeg", "png"]);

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
  sleepMs = 6000,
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
    const stat = await fs.stat(filePath);
    const buffer = await fs.readFile(filePath);
    const mimeType = ["mp4", "m4v", "webm"].includes(extension)
      ? "video/mp4"
      : "image/jpeg";

    return {
      title: fileName.replace(/\.[^.]+$/, ""),
      fileName,
      mimeType,
      extension,
      size: stat.size,
      buffer,
      filePath,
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
