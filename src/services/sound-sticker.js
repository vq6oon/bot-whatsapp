import { createHash } from "node:crypto";
import { proto, prepareWAMessageMedia, generateWAMessageFromContent } from "@whiskeysockets/baileys";

let encoderPatched = false;

// Baileys 6 has no sound-sticker fields. Keep stickerMessage visible to its
// relay code (which chooses mediatype="sticker"), then wrap it on the wire.
// Nested Message.encode calls also cover copies sent to our linked devices.
export function enableSoundStickerEncoding() {
  if (encoderPatched) return;
  const encode = proto.Message.encode;
  proto.Message.encode = function (message, writer) {
    const sticker = message.stickerMessage;
    if (!sticker?.audioMessage) return encode.call(this, message, writer);

    const { stickerMessage, ...rest } = message;
    const result = encode.call(this, rest, writer);
    const stickerBytes = proto.Message.StickerMessage.encode(stickerMessage)
      .uint32(24 << 3).int32(0)
      .uint32((26 << 3) | 2).bytes(proto.Message.AudioMessage.encode(sticker.audioMessage).finish())
      .finish();
    // Message.134 -> FutureProofMessage.1 -> Message.26 -> StickerMessage.
    result.uint32((134 << 3) | 2).fork()
      .uint32(10).fork().uint32((26 << 3) | 2).bytes(stickerBytes)
      .ldelim().ldelim();
    return result;
  };
  encoderPatched = true;
}

// WhatsApp uses this hash to retain the audio when the sticker is saved.
export function addSoundMetadata(webp, audio) {
  if (webp.toString("ascii", 0, 4) !== "RIFF" || webp.toString("ascii", 8, 12) !== "WEBP") {
    throw new Error("Invalid WebP sticker");
  }
  const chunks = [];
  let hasExtendedHeader = false;
  for (let offset = 12; offset + 8 <= webp.length;) {
    const type = webp.toString("ascii", offset, offset + 4);
    const size = webp.readUInt32LE(offset + 4);
    const end = offset + 8 + size + (size % 2);
    if (end > webp.length) throw new Error("Invalid WebP chunk");
    const chunk = Buffer.from(webp.subarray(offset, end));
    if (type === "VP8X") {
      if (size !== 10) throw new Error("Invalid WebP extended header");
      chunk[8] |= 0x08; // EXIF present
      hasExtendedHeader = true;
    }
    if (type !== "EXIF") chunks.push(chunk);
    offset = end;
  }
  if (!hasExtendedHeader) throw new Error("Animated WebP header is missing");

  const json = Buffer.from(JSON.stringify({
    "sound-sha256": createHash("sha256").update(audio).digest("base64"),
  }));
  const exif = Buffer.alloc(26 + json.length);
  exif.write("MM");
  exif.writeUInt16BE(42, 2);
  exif.writeUInt32BE(8, 4);
  exif.writeUInt16BE(1, 8);
  exif.writeUInt16BE(0x5741, 10);
  exif.writeUInt16BE(7, 12);
  exif.writeUInt32BE(json.length, 14);
  exif.writeUInt32BE(26, 18);
  json.copy(exif, 26);
  const exifChunk = Buffer.alloc(8 + exif.length + (exif.length % 2));
  exifChunk.write("EXIF");
  exifChunk.writeUInt32LE(exif.length, 4);
  exif.copy(exifChunk, 8);
  chunks.push(exifChunk);
  const result = Buffer.concat([webp.subarray(0, 12), ...chunks]);
  result.writeUInt32LE(result.length - 8, 4);
  return result;
}

export function canSendSoundSticker(jid) {
  return typeof jid === "string" && /@(s\.whatsapp\.net|lid|g\.us)$/.test(jid);
}

export async function sendSoundSticker(sock, jid, { sticker, audio }) {
  if (!canSendSoundSticker(jid)) throw new Error("Sound stickers require a private or group chat");
  const taggedSticker = addSoundMetadata(sticker, audio);
  // Use the library's native API when a future dependency update supports it.
  if ("audioStickerMessage" in proto.Message.prototype && "audioMessage" in proto.Message.StickerMessage.prototype) {
    return sock.sendMessage(jid, { sticker: taggedSticker, sound: audio, isAnimated: true });
  }

  enableSoundStickerEncoding();
  const options = { upload: sock.waUploadToServer };
  const [prepared, { audioMessage }] = await Promise.all([
    prepareWAMessageMedia({ sticker: taggedSticker, isAnimated: true, width: 512, height: 512 }, options),
    prepareWAMessageMedia({ audio, mimetype: "audio/ogg; codecs=opus", ptt: false }, options),
  ]);
  const message = generateWAMessageFromContent(jid, prepared, { userJid: sock.user.id });
  // Attach after fromObject conversions, which discard unknown fields in v6.
  message.message.stickerMessage.audioMessage = audioMessage;
  await sock.relayMessage(jid, message.message, { messageId: message.key.id });
  return message;
}
