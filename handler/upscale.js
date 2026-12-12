import { downloadOwnBuffer, downloadQuotedBuffer } from "../src/services/media.js";
import { MAX_BYTES, upscaleImage } from "../src/services/upscale.js";

export const name = "upscale";
export function match({ text }) { return /^\.upscale(?:\s|$)/.test(text || ""); }

function imageMedia(message) {
  if (message?.imageMessage) return message.imageMessage;
  if (message?.documentMessage?.mimetype?.startsWith("image/")) return message.documentMessage;
  return null;
}

export async function run({ text, msg, from, quoted, quotedContext, sock, sendText }, services = {}) {
  const args = text.trim().split(/\s+/).slice(1);
  if (args.length > 1 || (args.length && !["2", "4"].includes(args[0]))) return sendText("Format: .upscale [2|4] · send or reply to an image.");
  const factor = Number(args[0] || 2);
  const media = imageMedia(quoted || msg?.message);
  if (!media) return sendText("Send or reply to an image with .upscale [2|4].");
  if (Number(media.fileLength || 0) > MAX_BYTES) return sendText("Image must be at most 20 MB.");
  try {
    await sendText(`· Upscaling image ${factor}×...`);
    const buffer = quoted
      ? await (services.downloadQuotedBuffer || downloadQuotedBuffer)(quoted, quotedContext)
      : await (services.downloadOwnBuffer || downloadOwnBuffer)(msg);
    const result = await (services.upscaleImage || upscaleImage)(buffer, factor);
    return await sock.sendMessage(from, { document: result, mimetype: "image/png", fileName: `upscaled-${factor}x.png`, caption: `Upscaled ${factor}× · Lanczos + sharpening · original PNG` }, { quoted: msg });
  } catch (error) {
    console.error("upscale:", error?.message || error);
    return sendText(`Failed to upscale the image. ${error?.message || "Try a smaller static JPEG, PNG or WebP."}`);
  }
}
