import {
  downloadX,
  isXUrl,
  normalizeXUrl,
  removeDownloadedFile,
  X_QUALITIES,
  xCaption,
  xDownloadError,
} from "../src/services/x.js";

export const name = "x";

const FORMAT_HINT = "Format: .xdl <url> [360|480|720|1080|best]";

export function match(ctx) {
  return /^\.x(?:dl)?(?:\s|$)/.test(ctx.text);
}

export function parseArgs(text) {
  const args = text.trim().split(/\s+/).slice(1);
  if (args.length < 1 || args.length > 2) return { error: FORMAT_HINT };
  const [url, quality = "best"] = args;
  if (!isXUrl(url)) return { error: `Send an X post link. ${FORMAT_HINT}` };
  if (!X_QUALITIES.has(quality)) {
    return { error: `Quality must be 360, 480, 720, 1080, or best. ${FORMAT_HINT}` };
  }
  return { url: normalizeXUrl(url), quality };
}

export async function run(
  { text, sock, from, sendText },
  download = downloadX,
  removeFile = removeDownloadedFile,
) {
  const parsed = parseArgs(text);
  if (parsed.error) return sendText(parsed.error);

  const originalUrl = text.trim().split(/\s+/)[1];
  await sendText("· Downloading X media...");

  let media;
  try {
    media = await download(parsed.url, parsed.quality);
  } catch (error) {
    if (error?.empty) return sendText("✗ This post has no photo or video to download.");
    console.error("x download:", error?.message || error);
    return sendText(xDownloadError(error));
  }

  const { status, items } = media;
  const caption = xCaption(status, originalUrl);
  const photos = items.filter((item) => item.type === "photo");
  const videos = items.filter((item) => item.type === "video");

  try {
    await sendText("· Sending media...");
    for (const video of videos) {
      await sock.sendMessage(from, {
        video: video.buffer,
        mimetype: video.mimeType,
        fileName: video.fileName,
        caption,
      });
    }
    // The full post text is long; only the first media message carries it so a
    // four-photo post does not repeat the whole caption four times.
    for (const [index, photo] of photos.entries()) {
      await sock.sendMessage(from, {
        image: photo.buffer,
        mimetype: photo.mimeType,
        fileName: photo.fileName,
        ...(index === 0 && !videos.length ? { caption } : {}),
      });
      if (index < photos.length - 1) await new Promise((resolve) => setTimeout(resolve, 300));
    }
  } catch (error) {
    console.error("x send:", error?.message || error);
    return sendText("✗ Failed to send the X media to WhatsApp.");
  } finally {
    for (const item of items) await removeFile(item.filePath).catch(() => {});
  }
}
