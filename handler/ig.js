import {
  downloadInstagram,
  instagramDownloadError,
  isInstagramUrl,
  removeDownloadedFile,
} from "../src/services/instagram.js";

export const name = "ig";

const FORMAT_HINT = "Format: .ig <url>";

export function match(ctx) {
  return /^\.ig(?:\s|$)/.test(ctx.text);
}

export async function run(
  { text, sock, from, sendText },
  download = downloadInstagram,
  removeFile = removeDownloadedFile,
) {
  const args = text.trim().split(/\s+/).slice(1);
  if (args.length !== 1) return sendText(FORMAT_HINT);
  const [url] = args;
  if (!isInstagramUrl(url)) return sendText(`Send an Instagram link. ${FORMAT_HINT}`);

  await sendText("· Downloading Instagram media...");

  let media;
  try {
    try {
      media = await download(url);
    } catch (error) {
      console.error("ig download:", error?.stderr || error?.message || error);
      return sendText(instagramDownloadError(error));
    }
    if (!media?.buffer?.length) {
      return sendText("✗ Could not download the Instagram media.");
    }

    await sendText("· Sending media...");
    const isVideo = ["mp4", "m4v", "webm"].includes(media.extension);
    const payload = isVideo
      ? {
          video: media.buffer,
          mimetype: "video/mp4",
          fileName: media.fileName,
          caption: url,
        }
      : {
          image: media.buffer,
          mimetype: "image/jpeg",
          fileName: media.fileName,
          caption: url,
        };
    return await sock.sendMessage(from, payload);
  } catch (error) {
    console.error("ig send:", error?.message || error);
    return sendText("✗ Failed to send the Instagram media to WhatsApp.");
  } finally {
    if (media?.filePath) await removeFile(media.filePath).catch(() => {});
  }
}
