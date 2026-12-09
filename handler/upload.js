import { DRIVE } from "../src/config.js";
import { downloadOwnBuffer, downloadQuotedBuffer } from "../src/services/media.js";
import * as driveService from "../src/services/drive.js";

export const name = "upload";

export function match(ctx) {
  return /^\.upload(?:\s|$)/.test(ctx.text);
}

function getMedia(message) {
  return message?.imageMessage || message?.videoMessage || message?.audioMessage ||
    message?.documentMessage || message?.stickerMessage;
}

function inferFileName(media, mimeType, timestamp) {
  if (media?.fileName) return media.fileName;
  const extension = mimeType?.split("/")[1]?.split(";")[0]?.replace(/^x-/, "") || "bin";
  return `whatsapp-${timestamp}.${extension}`;
}

export async function run(
  { text, msg, quoted, quotedContext, sendText },
  drive = driveService,
  mediaService = { downloadOwnBuffer, downloadQuotedBuffer },
) {
  if (!DRIVE.folderId) {
    return sendText("! Set DRIVE_FOLDER_ID in .env to your Google Drive folder ID.");
  }

  const hasCaption = text.trim().length > ".upload".length;
  if (hasCaption && !text.startsWith(".upload ")) {
    return sendText("Format: .upload with media or reply to media with .upload");
  }
  const customName = hasCaption ? text.slice(".upload".length).trim() : "";
  const quotedMedia = getMedia(quoted);
  const ownMedia = getMedia(msg?.message);
  const media = quotedMedia || ownMedia;
  if (!media) {
    return sendText("Format: .upload with media or reply to media with .upload");
  }

  try {
    await sendText("· Downloading media...");
    const buffer = quotedMedia
      ? await mediaService.downloadQuotedBuffer(quoted, quotedContext)
      : await mediaService.downloadOwnBuffer(msg);
    if (!buffer?.length) return sendText("✗ Media is empty or could not be downloaded.");

    const mimeType = media.mimetype || "application/octet-stream";
    const fileName = customName || inferFileName(media, mimeType, Date.now());
    await sendText("· Uploading to Google Drive...");
    const auth = await drive.authorize();
    const uploaded = await drive.uploadToDrive(auth, buffer, fileName, mimeType);
    const link = uploaded.webViewLink || `https://drive.google.com/file/d/${uploaded.id}/view`;
    const status = uploaded.reused ? "already in Google Drive" : "saved to Google Drive";
    return sendText(`✓ File ${status}\n\n· ${uploaded.name || fileName}\n→ ${link}`);
  } catch (error) {
    console.error("upload:", error?.message || error);
    if (error?.code === 401 || error?.response?.status === 401) {
      return sendText(`✗ Failed to upload to Google Drive.\n· Google Drive token rejected. Re-run node get_token.js and update credentials/token.json.`);
    }
    if (error?.code === 403 || error?.response?.status === 403) {
      return sendText(`✗ Failed to upload to Google Drive.\n· Google denied access. Check Drive API and OAuth scope.`);
    }
    return sendText(`✗ Failed to upload to Google Drive.\n· Check connection, OAuth token, and folder ID.`);
  }
}
