import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { PATHS } from "../src/config.js";
import * as tts from "../handler/tts.js";

function capture() {
  const messages = [];
  return {
    messages,
    sock: { sendMessage: async (to, message) => messages.push({ to, message }) },
    sendText: async (text) => messages.push({ text }),
  };
}

function fakeSynthesize(mp3Bytes) {
  let lastPath = null;
  return class {
    constructor(text, lang) {
      this.text = text;
      this.lang = lang;
    }
    save(path, cb) {
      lastPath = path;
      fs.writeFileSync(path, Buffer.from(mp3Bytes));
      process.nextTick(() => cb(null));
    }
  };
}

function leftoverTtsFiles() {
  const dir = PATHS.downloads;
  return fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((n) => n.startsWith("tts_"))
    : [];
}

function cleanTtsFiles() {
  try {
    for (const name of leftoverTtsFiles()) {
      fs.rmSync(`${PATHS.downloads}/${name}`, { force: true });
    }
  } catch {
    /* best-effort */
  }
}

test(".tts sends an ogg/opus voice note and cleans up files", async () => {
  cleanTtsFiles();
  const output = capture();
  const Synth = fakeSynthesize("mp3-bytes");
  let oggBytes = null;

  await tts.runWithDeps(
    { text: ".tts hello there", sock: output.sock, from: "chat@s.whatsapp.net", sendText: output.sendText },
    Synth,
    async (mp3Path, oggPath) => {
      assert.ok(fs.existsSync(mp3Path));
      oggBytes = Buffer.from("opus-bytes");
      fs.writeFileSync(oggPath, oggBytes);
    },
  );

  assert.equal(output.messages[0].text, "· Creating speech...");
  const sentMsg = output.messages.find((m) => m.message);
  assert.ok(sentMsg);
  assert.equal(sentMsg.to, "chat@s.whatsapp.net");
  const payload = sentMsg.message;
  assert.equal(payload.mimetype, "audio/ogg; codecs=opus");
  assert.equal(payload.ptt, true);
  assert.deepEqual(payload.audio, oggBytes);
  assert.deepEqual(leftoverTtsFiles(), []);
});

test(".tts reports gTTS failures and leaves no files", async () => {
  cleanTtsFiles();
  const output = capture();
  const FailSynth = class {
    constructor() {}
    save(_path, cb) {
      process.nextTick(() => cb(new Error("network")));
    }
  };

  await tts.runWithDeps(
    { text: ".tts hello", sock: output.sock, from: "x", sendText: output.sendText },
    FailSynth,
    async () => {},
  );

  assert.match(output.messages.at(-1).text, /Failed to generate speech/);
  assert.deepEqual(leftoverTtsFiles(), []);
});

test(".tts reports send failures", async () => {
  cleanTtsFiles();
  const output = capture();
  const Synth = fakeSynthesize("mp3-bytes");
  const failingSock = {
    sendMessage: async () => { throw new Error("upload"); },
  };

  await tts.runWithDeps(
    { text: ".tts hi", sock: failingSock, from: "x", sendText: output.sendText },
    Synth,
    async (_mp3, oggPath) => fs.writeFileSync(oggPath, Buffer.from("opus-bytes")),
  );

  assert.match(output.messages.at(-1).text, /Failed to send the voice note/);
  assert.deepEqual(leftoverTtsFiles(), []);
});

test(".tts matches the dot-prefixed command only", () => {
  assert.equal(tts.match({ text: ".tts hello" }), true);
  assert.equal(tts.match({ text: ".tts" }), false);
  assert.equal(tts.match({ text: "not tts" }), false);
});
