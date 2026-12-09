import test from "node:test";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import assert from "node:assert/strict";
import * as ig from "../handler/ig.js";
import * as menu from "../handler/menu.js";
import * as help from "../handler/help.js";
import {
  PATHS,
} from "../src/config.js";
import {
  downloadInstagram,
  IG_RETRY_ATTEMPTS,
  igRecoverableFailure,
  instagramDownloadError,
  isInstagramUrl,
} from "../src/services/instagram.js";

function capture() {
  const messages = [];
  return {
    messages,
    sock: { sendMessage: async (to, message) => messages.push({ to, message }) },
    sendText: async (text) => messages.push({ text }),
  };
}

const video = {
  title: "instagram clip",
  fileName: "instagram-clip.mp4",
  mimeType: "video/mp4",
  extension: "mp4",
  size: 2 * 1024 * 1024,
  buffer: Buffer.from("mp4-bytes"),
  filePath: "/downloads/instagram-clip.mp4",
};

const image = {
  title: "instagram photo",
  fileName: "instagram-photo.jpg",
  mimeType: "image/jpeg",
  extension: "jpg",
  size: 512 * 1024,
  buffer: Buffer.from("jpg-bytes"),
  filePath: "/downloads/instagram-photo.jpg",
};

test(".ig downloads a reel and sends the video to the chat", async () => {
  const output = capture();
  const calls = [];
  const removed = [];

  const result = await ig.run(
    { text: ".ig https://www.instagram.com/reel/DgSGcKLs-3l/", sock: output.sock, from: "chat@s.whatsapp.net", sendText: output.sendText },
    async (...args) => { calls.push(args); return video; },
    async (filePath) => removed.push(filePath),
  );

  assert.deepEqual(calls[0], ["https://www.instagram.com/reel/DgSGcKLs-3l/"]);
  assert.equal(output.messages[0].text, "· Downloading Instagram media...");
  assert.equal(output.messages[1].text, "· Sending media...");
  const sent = output.messages.find((message) => message.message);
  assert.ok(sent);
  assert.equal(sent.to, "chat@s.whatsapp.net");
  const payload = sent.message;
  assert.equal(payload.mimetype, "video/mp4");
  assert.equal(payload.fileName, "instagram-clip.mp4");
  assert.equal(payload.caption, "https://www.instagram.com/reel/DgSGcKLs-3l/");
  assert.deepEqual(payload.video, video.buffer);
  assert.deepEqual(removed, [video.filePath]);
});

test(".ig sends an image for a photo post", async () => {
  const output = capture();

  await ig.run(
    { text: ".ig https://www.instagram.com/p/AbCdEf/", sock: output.sock, from: "chat@s.whatsapp.net", sendText: output.sendText },
    async () => image,
  );

  const sent = output.messages.find((message) => message.message);
  assert.ok(sent.message.image);
  assert.equal(sent.message.mimetype, "image/jpeg");
  assert.equal(sent.message.fileName, "instagram-photo.jpg");
});

test(".ig rejects non-Instagram hosts", async () => {
  const output = capture();
  let downloads = 0;

  await ig.run(
    { text: ".ig https://youtu.be/abc123", sendText: output.sendText, sock: output.sock, from: "x", },
    async () => { downloads += 1; return video; },
  );

  assert.equal(downloads, 0);
  assert.match(output.messages[0].text, /Send an Instagram link/);
});

test(".ig requires exactly one argument", async () => {
  const output = capture();
  let downloads = 0;

  await ig.run({ text: ".ig", sendText: output.sendText, sock: output.sock, from: "x" }, async () => { downloads += 1; return video; });
  await ig.run({ text: ".ig a b", sendText: output.sendText, sock: output.sock, from: "x" }, async () => { downloads += 1; return video; });

  assert.equal(downloads, 0);
  assert.equal(output.messages.length, 2);
  assert.match(output.messages[0].text, /Format: \.ig <url>/);
});

test(".ig reports download failures and removes no file", async () => {
  const output = capture();
  const rejected = Object.assign(new Error("rejected"), { code: 1 });

  await ig.run(
    { text: ".ig https://www.instagram.com/reel/DgSGcKLs-3l/", sendText: output.sendText, sock: output.sock, from: "x" },
    async () => { throw rejected; },
  );

  assert.match(output.messages.at(-1).text, /Failed to download the Instagram media/);
});

test(".ig reports an empty download instead of sending nothing", async () => {
  const output = capture();

  await ig.run(
    { text: ".ig https://www.instagram.com/reel/DgSGcKLs-3l/", sendText: output.sendText, sock: output.sock, from: "x" },
    async () => ({ ...video, buffer: Buffer.alloc(0) }),
  );

  assert.match(output.messages.at(-1).text, /Could not download/);
});

test("isInstagramUrl accepts instagram hosts and rejects lookalikes", () => {
  assert.equal(isInstagramUrl("https://www.instagram.com/reel/abc/"), true);
  assert.equal(isInstagramUrl("https://instagram.com/p/abc/"), true);
  assert.equal(isInstagramUrl("https://instagram.com.evil.example/reel/abc"), false);
  assert.equal(isInstagramUrl("https://youtu.be/abc"), false);
  assert.equal(isInstagramUrl("not a url"), false);
});

test("instagramDownloadError mentions install when yt-dlp is missing", () => {
  const missing = Object.assign(new Error("spawn yt-dlp ENOENT"), { code: "ENOENT" });
  assert.match(instagramDownloadError(missing), /yt-dlp could not run/);
});

test("igRecoverableFailure detects rate-limit and empty media responses", () => {
  const rate = Object.assign(new Error("x"), {
    stderr: "ERROR: [Instagram] abc: The webpage request was redirected to the login page. You have exceeded the rate-limit for accessing posts anonymously.",
  });
  const empty = Object.assign(new Error("x"), {
    stderr: "ERROR: [Instagram] abc: Instagram sent an empty media response.",
  });
  const other = Object.assign(new Error("x"), { stderr: "ERROR: unable to extract player" });
  assert.equal(igRecoverableFailure(rate), true);
  assert.equal(igRecoverableFailure(empty), true);
  assert.equal(igRecoverableFailure(other), false);
});

test(".ig and .yt match only their own command prefix", () => {
  assert.equal(ig.match({ text: ".ig https://www.instagram.com/reel/abc/" }), true);
  assert.equal(ig.match({ text: ".ig" }), true);
  assert.equal(ig.match({ text: ".yt https://youtu.be/abc" }), false);
  assert.equal(ig.match({ text: ".igfoo" }), false);
});

test("downloadInstagram retries and returns the produced file", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ig-dl-"));
  const originalDownloads = PATHS.downloads;
  PATHS.downloads = dir;
  try {
    const blocked = Object.assign(new Error("blocked"), {
      code: 1,
      stderr: "ERROR: [Instagram] abc: Instagram sent an empty media response.",
    });
    const attempts = [];
    let writes = 0;
    const runner = async (binary, args) => {
      attempts.push(args);
      const outputIdx = args.indexOf("--output");
      const template = args[outputIdx + 1];
      writes += 1;
      if (writes < 2) throw blocked;
      await fs.writeFile(template.replace("%(ext)s", "mp4"), Buffer.from("media-bytes"));
      return { stdout: "", stderr: "" };
    };
    let torCalls = 0;
    const fakeTor = async () => {
      torCalls += 1;
      return { stdout: "", stderr: "" };
    };

    const media = await downloadInstagram(
      "https://www.instagram.com/reel/DgSGcKLs-3l/",
      runner,
      fakeTor,
      0,
      async () => ({ videoCodec: "h264", audioCodec: "aac", hasAudio: true }),
      async (input, output) => { await fs.writeFile(output, Buffer.from("media-bytes")); },
    );

    assert.equal(attempts.length, 2);
    assert.equal(torCalls, 1);
    assert.equal(media.extension, "mp4");
    assert.equal(media.size, "media-bytes".length);
    assert.deepEqual(media.buffer, Buffer.from("media-bytes"));
    assert.ok(media.filePath.startsWith(`${dir}${path.sep}`));
    const parent = path.dirname(media.filePath);
    const leftovers = (await fs.readdir(parent)).filter(
      (name) => name.startsWith("instagram-"),
    );
    assert.equal(leftovers.length, 1);
    await Promise.all(
      leftovers.map((name) => fs.rm(path.join(parent, name), { force: true })),
    );
  } finally {
    PATHS.downloads = originalDownloads;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("downloadInstagram re-encodes an incompatible mp4 to a distinct output file", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ig-dl-"));
  const originalDownloads = PATHS.downloads;
  PATHS.downloads = dir;
  try {
    const runner = async (_binary, args) => {
      const template = args[args.indexOf("--output") + 1];
      await fs.writeFile(template.replace("%(ext)s", "mp4"), Buffer.from("raw-hevc-bytes"));
      return { stdout: "", stderr: "" };
    };
    const encoded = [];
    const media = await downloadInstagram(
      "https://www.instagram.com/reel/DgSGcKLs-3l/",
      runner,
      async () => ({}),
      0,
      async () => ({ videoCodec: "hevc", audioCodec: "aac", hasAudio: true }),
      async (input, output) => {
        encoded.push({ input, output });
        await fs.writeFile(output, Buffer.from("wa-ready-bytes"));
      },
    );

    assert.equal(encoded.length, 1);
    assert.notEqual(encoded[0].output, encoded[0].input);
    assert.match(encoded[0].output, /-wa\.mp4$/);
    assert.match(media.fileName, /-wa\.mp4$/);
    assert.deepEqual(media.buffer, Buffer.from("wa-ready-bytes"));

    assert.ok(media.filePath.startsWith(`${dir}${path.sep}`));
    const parent = path.dirname(media.filePath);
    const leftovers = (await fs.readdir(parent)).filter(
      (name) => name.startsWith("instagram-"),
    );
    assert.equal(leftovers.length, 1);
    assert.equal(leftovers[0], media.fileName);
    await Promise.all(
      leftovers.map((name) => fs.rm(path.join(parent, name), { force: true })),
    );
  } finally {
    PATHS.downloads = originalDownloads;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("downloadInstagram passes IG_COOKIES to yt-dlp", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ig-dl-"));
  const previous = process.env.IG_COOKIES;
  process.env.IG_COOKIES = "/tmp/ig-cookies.txt";
  try {
    let seenArgs = null;
    const runner = async (_binary, args) => {
      seenArgs = args;
      const template = args[args.indexOf("--output") + 1];
      await fs.writeFile(template.replace("%(ext)s", "mp4"), Buffer.from("media-bytes"));
      return { stdout: "", stderr: "" };
    };
    await downloadInstagram(
      "https://www.instagram.com/reel/DgSGcKLs-3l/",
      runner,
      async () => ({}),
      0,
      async () => ({ videoCodec: "h264", audioCodec: "aac", hasAudio: true }),
      async () => {},
    );
    const cookiesIdx = seenArgs.indexOf("--cookies");
    assert.notEqual(cookiesIdx, -1);
    assert.equal(seenArgs[cookiesIdx + 1], "/tmp/ig-cookies.txt");
  } finally {
    if (previous === undefined) delete process.env.IG_COOKIES;
    else process.env.IG_COOKIES = previous;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("menu advertises .ig alongside the other downloaders", async () => {
  let sent = null;
  const sock = { sendMessage: async (_from, message) => { sent = message; } };

  await menu.run({ sock, from: "chat@s.whatsapp.net" });

  assert.match(sent.caption, /\.ig <url>/);
  assert.match(sent.caption, /\.help ig/);
});

test(".help ig returns the usage block", async () => {
  const output = capture();
  await help.run({ text: ".help ig", sendText: output.sendText });
  assert.match(output.messages[0].text, /^\.ig <url> · instagram media → chat/);
  assert.match(output.messages[0].text, /reels, posts and stories links/);
});
