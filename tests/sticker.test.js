import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import * as sticker from "../handler/sticker.js";

function capture() {
  const messages = [];
  return {
    messages,
    sock: { sendMessage: async (to, message) => messages.push({ to, message }) },
    sendText: async (text) => messages.push({ text }),
  };
}

test("sticker match accepts .sticker and .s only", () => {
  assert.equal(sticker.match({ text: ".sticker" }), true);
  assert.equal(sticker.match({ text: ".s" }), true);
  assert.equal(sticker.match({ text: ".sticker foo" }), false);
  assert.equal(sticker.match({ text: ".st" }), false);
});

test("pickMedia prefers the quoted media over the message's own", () => {
  const quoted = { videoMessage: {} };
  assert.deepEqual(sticker.pickMedia({ message: { imageMessage: {} } }, quoted), { kind: "video", quoted: true });
  assert.deepEqual(sticker.pickMedia({ message: { imageMessage: {} } }, { imageMessage: {} }), { kind: "image", quoted: true });
  assert.deepEqual(sticker.pickMedia({ message: { videoMessage: {} } }, null), { kind: "video", quoted: false });
  assert.equal(sticker.pickMedia({ message: { conversation: ".s" } }, null), null);
});

test("videoStickerArgs caps the clip, squares it and drops audio", () => {
  const args = sticker.videoStickerArgs("in.mp4", "out.webp", { fps: 12, quality: 45 });
  assert.deepEqual(args.slice(0, 3), ["-y", "-i", "in.mp4"]);
  assert.equal(args[args.indexOf("-t") + 1], "3");
  assert.match(args[args.indexOf("-vf") + 1], /fps=12/);
  assert.match(args[args.indexOf("-vf") + 1], /scale=512:512/);
  assert.match(args[args.indexOf("-vf") + 1], /format=yuva420p/);
  assert.ok(args.includes("-an"));
  assert.equal(args[args.indexOf("-c:v") + 1], "libwebp_anim");
});

test(".s sends an animated sticker for a video and skips the video transcode", async () => {
  const output = capture();
  const encoded = [];
  const encode = async (_bin, args) => {
    encoded.push(args);
    await fs.writeFile(args.at(-1), Buffer.from("animated-webp"));
  };

  await sticker.run(
    { ...output, msg: { message: { videoMessage: {} } }, from: "chat@s.whatsapp.net" },
    { downloadOwnBuffer: async () => Buffer.from("mp4-bytes") },
    encode,
  );

  assert.equal(output.messages[0].text, "· Creating video sticker...");
  assert.equal(encoded.length, 1);
  const sent = output.messages.at(-1);
  assert.equal(sent.message.isAnimated, true);
  assert.deepEqual(sent.message.sticker, Buffer.from("animated-webp"));
});

test(".s falls back to a lower-fps encode when the first webp is too big", async () => {
  const output = capture();
  let calls = 0;
  const encode = async (_bin, args) => {
    calls += 1;
    await fs.writeFile(args.at(-1), Buffer.alloc(calls === 1 ? 2 * 1024 * 1024 : 300 * 1024));
  };

  await sticker.run(
    { ...output, msg: { message: { videoMessage: {} } }, from: "c" },
    { downloadOwnBuffer: async () => Buffer.from("mp4-bytes") },
    encode,
  );

  assert.equal(calls, 2);
  assert.equal(output.messages.at(-1).message.sticker.length, 300 * 1024);
});

test(".s reports missing media instead of sending a sticker", async () => {
  const output = capture();
  await sticker.run({ ...output, msg: { message: { conversation: ".s" } }, from: "c" });
  assert.equal(output.messages.at(-1).text, "✗ Send or reply to an image or video.");
});
