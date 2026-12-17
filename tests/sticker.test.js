import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { proto } from "../src/baileys.js";
import { encodeVideoSticker, match, run } from "../handler/sticker.js";
import { addSoundMetadata, canSendSoundSticker, enableSoundStickerEncoding, sendSoundSticker } from "../src/services/sound-sticker.js";
import { helpText, catalogLines } from "../handler/help.js";

const exec = promisify(execFile);

// Inspect wire fields independently of Baileys' old schema, which drops them.
function fields(buffer) {
  let offset = 0;
  function varint() {
    let value = 0;
    let shift = 0;
    let byte;
    do {
      byte = buffer[offset++];
      assert.ok(byte !== undefined);
      value += (byte & 127) * 2 ** shift;
      shift += 7;
    } while (byte & 128);
    return value;
  }
  const result = new Map();
  while (offset < buffer.length) {
    const tag = varint();
    if ((tag & 7) === 0) result.set(tag >>> 3, varint());
    else {
      assert.equal(tag & 7, 2);
      const length = varint();
      result.set(tag >>> 3, buffer.subarray(offset, offset + length));
      offset += length;
    }
  }
  return result;
}

test("sound sticker encoding preserves metadata, nested device copies, and ordinary messages", () => {
  const ordinary = { stickerMessage: { mimetype: "image/webp", isAnimated: true } };
  const before = proto.Message.encode(ordinary).finish();
  enableSoundStickerEncoding();
  enableSoundStickerEncoding();
  assert.deepEqual(proto.Message.encode(ordinary).finish(), before);

  const message = {
    ...ordinary,
    stickerMessage: {
      ...ordinary.stickerMessage,
      audioMessage: { mimetype: "audio/ogg; codecs=opus", seconds: 3, directPath: "/audio" },
    },
    messageContextInfo: { messageSecret: Buffer.alloc(32, 7) },
  };
  const encoded = fields(proto.Message.encode(message).finish());
  assert.equal(encoded.has(26), false);
  assert.ok(encoded.has(35));
  const inner = fields(fields(encoded.get(134)).get(1));
  const stickerFields = fields(inner.get(26));
  assert.equal(stickerFields.get(24), 0);
  const audio = proto.Message.AudioMessage.decode(stickerFields.get(26));
  assert.equal(audio.directPath, "/audio");
  assert.equal(audio.seconds, 3);
  assert.equal(audio.mimetype, "audio/ogg; codecs=opus");
  assert.equal(proto.Message.StickerMessage.decode(inner.get(26)).isAnimated, true);
  assert.ok(message.stickerMessage.audioMessage);

  const copy = proto.Message.encode({ deviceSentMessage: { destinationJid: "123@s.whatsapp.net", message } }).finish();
  const device = fields(fields(copy).get(31));
  assert.ok(fields(device.get(2)).has(134));
});

test("sound command validates arguments and media before downloading", async () => {
  for (const text of [".sticker", ".s", ".s --sound", ".sticker --sound"]) assert.equal(match({ text }), true);
  assert.equal(match({ text: ".scan" }), false);
  const replies = [];
  const ctx = {
    from: "123@s.whatsapp.net", msg: { message: { imageMessage: {} } },
    text: ".s --sound", sendText: async (text) => replies.push(text),
  };
  const noDownload = { downloadOwnBuffer: () => assert.fail("unexpected download") };
  await run(ctx, noDownload);
  assert.match(replies.pop(), /video with audio/);
  await run({ ...ctx, text: ".s --unknown" }, noDownload);
  assert.match(replies.pop(), /Format:/);
  await run({ ...ctx, msg: { message: { videoMessage: { fileLength: 21 * 1024 * 1024 } } } }, noDownload);
  assert.match(replies.pop(), /20 MB/);
  await run({ ...ctx, from: "123@newsletter", msg: { message: { videoMessage: {} } } }, noDownload);
  assert.match(replies.pop(), /private and group/);
  assert.equal(canSendSoundSticker("123@g.us"), true);
  assert.equal(canSendSoundSticker("123@lid"), true);
  assert.equal(canSendSoundSticker("status@broadcast"), false);
  assert.match(helpText("s"), /--sound/);
  assert.ok(catalogLines().some((line) => line.includes("--sound")));
});

test("gif sent as a document converts to an animated sticker", { timeout: 120000 }, async () => {
  const { pickMedia } = await import("../handler/sticker.js");
  assert.deepEqual(pickMedia({ message: { documentMessage: { mimetype: "image/gif" } } }, null), { kind: "gif", quoted: false });
  assert.deepEqual(pickMedia({ message: {} }, { documentMessage: { mimetype: "image/gif" } }), { kind: "gif", quoted: true });
  assert.deepEqual(pickMedia({ message: { documentMessage: { mimetype: "application/pdf" } } }, null), null);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kamui-gif-test-"));
  try {
    const input = path.join(dir, "fixture.gif");
    await exec("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "testsrc2=size=64x48:rate=12", "-t", "2",
      "-vf", "split[a][b];[a]palettegen[p];[b][p]paletteuse", input,
    ]);
    const buffer = await fs.readFile(input);
    const sent = [];
    const replies = [];
    const sock = { sendMessage: async (jid, content) => sent.push({ jid, content }) };
    await run({
      sock, msg: { message: { documentMessage: { mimetype: "image/gif", fileName: "fixture.gif", fileLength: buffer.length } } },
      from: "123@s.whatsapp.net", text: ".s", sendText: async (text) => replies.push(text),
    }, { downloadOwnBuffer: async () => buffer }, exec);
    assert.equal(replies.length, 1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].content.isAnimated, true);
    assert.equal(sent[0].content.sticker.toString("ascii", 0, 4), "RIFF");
    assert.ok(sent[0].content.sticker.length <= 900 * 1024);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("sound sticker validation rejects non-gif documents before downloading", () => {
  const replies = [];
  return run({
    from: "123@s.whatsapp.net",
    msg: { message: { documentMessage: { mimetype: "application/pdf" } } },
    quoted: null,
    text: ".s",
    sendText: async (text) => replies.push(text),
  }, { downloadOwnBuffer: () => assert.fail("unexpected download") }).then(() => {
    assert.match(replies.pop(), /image or video/);
  });
});

test("real video conversion clips sound and animation, cleans files, and sends one native message", { timeout: 120000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kamui-sticker-test-"));
  try {
    const input = path.join(dir, "fixture.mp4");
    await exec("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "testsrc2=size=64x48:rate=15",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
      "-t", "4", "-c:v", "libx264", "-c:a", "aac", "-shortest", input,
    ]);
    const buffer = await fs.readFile(input);
    const output = await encodeVideoSticker(buffer, { sound: true, dir });
    assert.ok(output.sticker.length < 900 * 1024);
    assert.equal(output.audio.toString("ascii", 0, 4), "OggS");
    assert.deepEqual(await fs.readdir(dir), ["fixture.mp4"]);

    const audioPath = path.join(dir, "result.ogg");
    await fs.writeFile(audioPath, output.audio);
    const { stdout } = await exec("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", audioPath]);
    const info = JSON.parse(stdout);
    assert.equal(info.streams[0].codec_name, "opus");
    assert.equal(info.streams[0].channels, 1);
    assert.equal(info.streams[0].sample_rate, "48000");
    assert.ok(Number(info.format.duration) >= 3 && Number(info.format.duration) < 3.1);

    const tagged = addSoundMetadata(output.sticker, output.audio);
    assert.equal(tagged.readUInt32LE(4), tagged.length - 8);
    let exif;
    let frameCount = 0;
    let duration = 0;
    for (let offset = 12; offset < tagged.length;) {
      const type = tagged.toString("ascii", offset, offset + 4);
      const size = tagged.readUInt32LE(offset + 4);
      if (type === "VP8X") {
        assert.ok(tagged[offset + 8] & 0x08);
        assert.equal(tagged.readUIntLE(offset + 12, 3) + 1, 512);
        assert.equal(tagged.readUIntLE(offset + 15, 3) + 1, 512);
      }
      if (type === "ANMF") {
        frameCount++;
        duration += tagged.readUIntLE(offset + 20, 3);
      }
      if (type === "EXIF") exif = tagged.subarray(offset + 8, offset + 8 + size);
      offset += 8 + size + size % 2;
    }
    assert.ok(frameCount > 1);
    assert.ok(duration >= 2900 && duration <= 3100);
    assert.equal(exif.toString("ascii", 0, 2), "MM");
    assert.equal(exif.readUInt16BE(10), 0x5741);
    assert.equal(JSON.parse(exif.subarray(26).toString())["sound-sha256"], createHash("sha256").update(output.audio).digest("base64"));

    const uploads = [];
    const relayed = [];
    const sock = {
      user: { id: "456@s.whatsapp.net" },
      waUploadToServer: async (file, options) => {
        uploads.push(options.mediaType);
        return { mediaUrl: `https://example.test/${options.mediaType}`, directPath: `/${options.mediaType}` };
      },
      relayMessage: async (jid, message, options) => relayed.push({ jid, message, options }),
    };
    await sendSoundSticker(sock, "123@g.us", output);
    assert.deepEqual(uploads.sort(), ["audio", "sticker"]);
    assert.equal(relayed.length, 1);
    assert.equal(relayed[0].jid, "123@g.us");
    assert.ok(relayed[0].options.messageId);
    const wire = fields(proto.Message.encode(relayed[0].message).finish());
    assert.ok(wire.has(134));

    const silent = path.join(dir, "silent.mp4");
    await exec("ffmpeg", ["-y", "-i", input, "-an", "-c:v", "copy", silent]);
    const silentBuffer = await fs.readFile(silent);
    await assert.rejects(encodeVideoSticker(silentBuffer, { sound: true, dir }), /no audio track/);
    const plain = await encodeVideoSticker(silentBuffer, { dir });
    assert.ok(plain.sticker.length);
    assert.equal(plain.audio, undefined);
    assert.equal((await fs.readdir(dir)).some((file) => file.startsWith("sticker-")), false);

    const replies = [];
    let sent = 0;
    await run({
      sock, msg: { message: {} }, from: "123@s.whatsapp.net", text: ".s --sound",
      quoted: { videoMessage: {} }, quotedContext: { stanzaId: "quoted-video" },
      sendText: async (text) => replies.push(text),
    }, {
      downloadQuotedBuffer: async (quoted, context) => {
        assert.equal(context.stanzaId, "quoted-video");
        return buffer;
      },
    }, exec, async (_sock, jid, result) => {
      sent++;
      assert.equal(jid, "123@s.whatsapp.net");
      assert.ok(result.sticker.length && result.audio.length);
    });
    assert.equal(sent, 1);
    assert.equal(replies.length, 1);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
