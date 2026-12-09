import { DRIVE } from "../src/config.js";
import {
  SourceForgeUrlError,
  downloadSourceForgeFile,
  isSourceForgeUrl,
  parseSourceForgeUrl,
  removeDownloadedFile,
  sourceForgeErrorText,
} from "../src/services/sourceforge.js";

export const name = "mirror";

const FORMAT_HINT = "Format: .mirror <sourceforge link>";

function formatSize(bytes) {
  let value = Number(bytes) || 0;
  for (const unit of ["B", "KB", "MB", "GB"]) {
    if (value < 1024) return `${value.toFixed(1)} ${unit}`;
    value /= 1024;
  }
  return `${value.toFixed(1)} TB`;
}

export function match(ctx) {
  return /^\.mirror(?:\s|$)/.test(ctx.text);
}

export function parseArguments(text) {
  const [, ...args] = text.trim().split(/\s+/);
  if (args.length !== 1) return { error: FORMAT_HINT };
  const [url] = args;
  if (!isSourceForgeUrl(url)) return { error: `Send a SourceForge link. ${FORMAT_HINT}` };
  try {
    return parseSourceForgeUrl(url);
  } catch (error) {
    if (error instanceof SourceForgeUrlError) return { error: `✗ ${error.message}\n${FORMAT_HINT}` };
    throw error;
  }
}

export async function run(
  { text, sendText },
  download = downloadSourceForgeFile,
  removeFile = removeDownloadedFile,
  drive,
) {
  const parsed = parseArguments(text);
  if (parsed.error) return sendText(parsed.error);
  if (!drive && !DRIVE.folderId) {
    return sendText("✗ Google Drive folder is not configured. Set DRIVE_FOLDER_ID in .env.");
  }

  await sendText(`· Fetching ${parsed.fileName} from SourceForge...`);

  let media;
  try {
    try {
      media = await download(parsed.downloadUrl);
    } catch (error) {
      console.error("mirror download:", error?.message || error);
      return sendText(sourceForgeErrorText(error));
    }
    if (!media?.filePath || !media.size) {
      return sendText("✗ The SourceForge download produced no file.");
    }

    try {
      await sendText("· Uploading to Google Drive...");
      let uploaded;
      if (drive) {
        const auth = await drive.authorize();
        uploaded = await drive.uploadToDrive(auth, media.filePath, media.fileName, "application/octet-stream");
      } else {
        const { authorize, uploadToDrive } = await import("../src/services/drive.js");
        const auth = await authorize();
        uploaded = await uploadToDrive(auth, media.filePath, media.fileName, "application/octet-stream");
      }
      const link = uploaded.webViewLink || `https://drive.google.com/file/d/${uploaded.id}/view`;
      const status = uploaded.reused ? "already in Google Drive" : "saved to Google Drive";
      return await sendText(`✓ ${media.fileName} (${formatSize(media.size)}) ${status}\n→ ${link}`);
    } catch (error) {
      console.error("mirror Drive upload:", error?.message || error);
      return sendText("✗ Failed to save the SourceForge file to Google Drive.");
    }
  } finally {
    if (media?.filePath) await removeFile(media.filePath).catch(() => {});
  }
}
