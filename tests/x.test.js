import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as xHandler from "../handler/x.js";
import * as help from "../handler/help.js";
import * as menu from "../handler/menu.js";
import {
  downloadX,
  isXUrl,
  normalizeXUrl,
  parseXStatus,
  pickVideoRendition,
  videoRenditions,
  xCaption,
  xStatusId,
} from "../src/services/x.js";

function capture() {
  const messages = [];
  return {
    messages,
    sock: { sendMessage: async (to, message) => messages.push({ to, message }) },
    sendText: async (text) => messages.push({ text }),
  };
}

const videoStatus = {
  code: 200,
  status: {
    id: "2094024294988701975",
    url: "https://x.com/NASA/status/2094024294988701975",
    text: "Liftoff! The Roman telescope begins its flight to space.",
    author: { name: "NASA", screen_name: "NASA", url: "https://x.com/NASA" },
    media: {
      videos: [{
        type: "video",
        url: "https://video.twimg.com/amplify_video/1/vid/avc1/3840x2160/hi.mp4?tag=29",
        width: 3840,
        height: 2160,
        duration: 32.896,
        formats: [
          { url: "https://video.twimg.com/amplify_video/1/pl/abc.m3u8?tag=29", container: "m3u8" },
          { url: "https://video.twimg.com/amplify_video/1/vid/avc1/480x270/a.mp4?tag=29", container: "mp4", codec: "h264", bitrate: 256000 },
          { url: "https://video.twimg.com/amplify_video/1/vid/avc1/1280x720/b.mp4?tag=29", container: "mp4", codec: "h264", bitrate: 2176000 },
          { url: "https://video.twimg.com/amplify_video/1/vid/avc1/1920x1080/c.mp4?tag=29", container: "mp4", codec: "h264", bitrate: 10368000 },
        ],
      }],
    },
  },
};

const photoStatus = {
  status: {
    id: "2127803429531648325",
    url: "https://x.com/astro_watkins/status/2127803429531648325",
    text: "Three views from orbit.",
    author: { name: "Astro", screen_name: "astro_watkins", url: "https://x.com/astro_watkins" },
    media: {
      all: [
        { type: "photo", url: "https://pbs.twimg.com/media/a.jpg?name=orig", width: 899, height: 1600 },
        { type: "photo", url: "https://pbs.twimg.com/media/b.jpg?name=orig", width: 1200, height: 1600 },
        { type: "photo", url: "https://pbs.twimg.com/media/c.jpg?name=orig", width: 1200, height: 1600 },
      ],
    },
  },
};

test("isXUrl accepts x, twitter, mobile hosts and mirrors", () => {
  assert.equal(isXUrl("https://x.com/NASA/status/2094024294988701975"), true);
  assert.equal(isXUrl("https://twitter.com/NASA/status/2094024294988701975?s=20"), true);
  assert.equal(isXUrl("https://mobile.x.com/i/status/2094024294988701975"), true);
  assert.equal(isXUrl("https://fixupx.com/NASA/status/2094024294988701975"), true);
  assert.equal(isXUrl("https://x.com.evil.example/NASA/status/2094024294988701975"), false);
  assert.equal(isXUrl("https://x.com/NASA"), false);
  assert.equal(isXUrl("not a url"), false);
});

test("xStatusId and normalizeXUrl strip the handle and query", () => {
  assert.equal(xStatusId("https://x.com/NASA/status/2094024294988701975?s=20"), "2094024294988701975");
  assert.equal(normalizeXUrl("https://twitter.com/abc/statuses/12345"), "https://x.com/i/status/12345");
  assert.equal(normalizeXUrl("https://x.com/abc"), null);
});

test("parseXStatus keeps photos and videos in post order", () => {
  const parsed = parseXStatus(photoStatus);
  assert.equal(parsed.media.length, 3);
  assert.deepEqual(parsed.media.map((item) => item.type), ["photo", "photo", "photo"]);

  const mixed = parseXStatus({
    status: {
      id: "1",
      text: "",
      media: { all: [
        { type: "photo", url: "https://pbs.twimg.com/media/a.jpg", width: 1, height: 1 },
        { type: "gif", url: "https://video.twimg.com/tweet_video/x.mp4", width: 1, height: 1 },
      ] },
    },
  });
  assert.deepEqual(mixed.media.map((item) => item.type), ["photo", "video"]);
});

test("parseXStatus rejects error envelopes and missing media", () => {
  assert.equal(parseXStatus({ code: 404, message: "NOT_FOUND", tweet: null }), null);
  assert.equal(parseXStatus(null), null);
  assert.deepEqual(parseXStatus({ status: { id: "1", text: "no media" } }).media, []);
});

test("videoRenditions drops the m3u8 manifest and orders by height", () => {
  const [item] = parseXStatus(videoStatus).media;
  const renditions = videoRenditions(item);
  assert.equal(renditions.length, 3);
  assert.ok(renditions.every((r) => r.url.includes(".mp4")));
  assert.deepEqual(renditions.map((r) => r.shortSide), [1080, 720, 270]);
});

test("pickVideoRendition honours the requested quality", () => {
  const [item] = parseXStatus(videoStatus).media;
  assert.equal(pickVideoRendition(item, "best").shortSide, 1080);
  assert.equal(pickVideoRendition(item, "720").shortSide, 720);
  assert.equal(pickVideoRendition(item, "480").shortSide, 270);
  assert.equal(pickVideoRendition(item, "360").shortSide, 270);
});

test("xCaption carries author, text and the original link", () => {
  const caption = xCaption(parseXStatus(videoStatus), "https://x.com/NASA/status/2094024294988701975");
  assert.match(caption, /^· X · NASA \(@NASA\)\n\n/);
  assert.match(caption, /Liftoff! The Roman telescope/);
  assert.match(caption, /https:\/\/x\.com\/NASA\/status\/2094024294988701975$/);
});

test(".x rejects bad arguments without downloading", async () => {
  const output = capture();
  let downloads = 0;
  const download = async () => { downloads += 1; return { status: {}, items: [] }; };

  await xHandler.run({ text: ".x", sendText: output.sendText, sock: output.sock, from: "c" }, download);
  await xHandler.run({ text: ".x https://youtu.be/abc123", sendText: output.sendText, sock: output.sock, from: "c" }, download);
  await xHandler.run({ text: ".x https://x.com/a/status/1 2160", sendText: output.sendText, sock: output.sock, from: "c" }, download);

  assert.equal(downloads, 0);
  assert.match(output.messages[0].text, /Format: \.xdl <url> \[360\|480\|720\|1080\|best\]/);
  assert.match(output.messages[1].text, /Send an X post link/);
  assert.match(output.messages[2].text, /Quality must be 360, 480, 720, 1080, or best/);
});

test(".x sends one video with the post text as caption", async () => {
  const output = capture();
  const removed = [];
  const status = parseXStatus(videoStatus);
  const items = [{
    type: "video",
    fileName: "x-0.mp4",
    mimeType: "video/mp4",
    buffer: Buffer.from("mp4-bytes"),
    filePath: "/downloads/x-0.mp4",
    width: 1080,
    height: 1920,
  }];

  await xHandler.run(
    { text: ".x https://twitter.com/NASA/status/2094024294988701975?s=20", sock: output.sock, from: "chat@s.whatsapp.net", sendText: output.sendText },
    async () => ({ status, items }),
    async (filePath) => removed.push(filePath),
  );

  const sent = output.messages.find((message) => message.message);
  assert.equal(sent.to, "chat@s.whatsapp.net");
  assert.deepEqual(sent.message.video, Buffer.from("mp4-bytes"));
  assert.equal(sent.message.mimetype, "video/mp4");
  assert.match(sent.message.caption, /· X · NASA \(@NASA\)/);
  assert.deepEqual(removed, ["/downloads/x-0.mp4"]);
});

test(".x sends every photo and captions only the first", async () => {
  const output = capture();
  const status = parseXStatus(photoStatus);
  const items = status.media.map((_item, index) => ({
    type: "photo",
    fileName: `x-${index}.jpg`,
    mimeType: "image/jpeg",
    buffer: Buffer.from(`jpg-${index}`),
    filePath: `/downloads/x-${index}.jpg`,
  }));

  await xHandler.run(
    { text: ".x https://x.com/astro_watkins/status/2127803429531648325", sock: output.sock, from: "c", sendText: output.sendText },
    async () => ({ status, items }),
    async () => {},
  );

  const photos = output.messages.filter((message) => message.message?.image);
  assert.equal(photos.length, 3);
  assert.match(photos[0].message.caption, /Three views from orbit/);
  assert.equal(photos[1].message.caption, undefined);
  assert.equal(photos[2].message.caption, undefined);
});

test(".x reports an empty post instead of sending nothing", async () => {
  const output = capture();
  const error = new Error("no media");
  error.empty = true;

  await xHandler.run(
    { text: ".x https://x.com/a/status/123", sock: output.sock, from: "c", sendText: output.sendText },
    async () => { throw error; },
  );

  assert.match(output.messages.at(-1).text, /no photo or video/);
});

test("downloadX saves the chosen rendition and transcodes only when needed", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "x-dl-"));
  try {
    const fetched = [];
    const encoded = [];
    const result = await downloadX(
      "https://x.com/NASA/status/2094024294988701975",
      "720",
      {
        downloadsDir: dir,
        fetchJson: async () => videoStatus,
        fetchBytes: async (url) => {
          fetched.push(url);
          return { ok: true, arrayBuffer: async () => Buffer.from("raw-hevc") };
        },
        probe: async () => ({ videoCodec: "hevc", audioCodec: "aac", hasAudio: true }),
        encode: async (input, output) => {
          encoded.push({ input, output });
          await fs.writeFile(output, Buffer.from("wa-ready"));
        },
      },
    );

    assert.equal(result.items.length, 1);
    assert.match(fetched[0], /1280x720/);
    assert.equal(encoded.length, 1);
    assert.match(result.items[0].filePath, /-wa\.mp4$/);
    assert.deepEqual(result.items[0].buffer, Buffer.from("wa-ready"));
    const leftovers = (await fs.readdir(dir)).filter((name) => name.startsWith("x-"));
    assert.deepEqual(leftovers, [path.basename(result.items[0].filePath)]);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("downloadX keeps a compatible h264 rendition untouched", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "x-dl-"));
  try {
    let encodes = 0;
    const result = await downloadX(
      "https://x.com/NASA/status/2094024294988701975",
      "1080",
      {
        downloadsDir: dir,
        fetchJson: async () => videoStatus,
        fetchBytes: async () => ({ ok: true, arrayBuffer: async () => Buffer.from("h264-bytes") }),
        probe: async () => ({ videoCodec: "h264", audioCodec: "aac", hasAudio: true }),
        encode: async () => { encodes += 1; },
      },
    );
    assert.equal(encodes, 0);
    assert.match(result.items[0].filePath, /-0\.mp4$/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("downloadX rejects a post without media", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "x-dl-"));
  try {
    await assert.rejects(
      downloadX("https://x.com/a/status/1", "best", {
        downloadsDir: dir,
        fetchJson: async () => ({ status: { id: "1", text: "hi", media: {} } }),
        fetchBytes: async () => { throw new Error("should not fetch"); },
      }),
      /no photo or video/,
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("downloadX points yt-dlp style failures at the reason", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "x-dl-"));
  try {
    const error = Object.assign(new Error("fxtwitter answered 404"), { code: 404, name: "404" });
    await assert.rejects(
      downloadX("https://x.com/a/status/1", "best", {
        downloadsDir: dir,
        fetchJson: async () => { throw error; },
      }),
      /fxtwitter answered 404/,
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("menu and .help advertise .x alongside the other downloaders", async () => {
  let sent = null;
  const sock = { sendMessage: async (_from, message) => { sent = message; } };
  await menu.run({ sock, from: "chat@s.whatsapp.net" });
  assert.match(sent.caption, /\.xdl <url>/);
  assert.match(sent.caption, /\.help x/);

  const output = capture();
  await help.run({ text: ".help x", sendText: output.sendText });
  const block = output.messages[0].text;
  assert.match(block, /^\.xdl <url> \[360\|480\|720\|1080\|best\] · x media → chat/);
  assert.match(block, /\n› Notes\n/);
  assert.match(block, /no X account needed/);
});

test(".x matches only its own command prefix", () => {
  assert.equal(xHandler.match({ text: ".x https://x.com/a/status/1" }), true);
  assert.equal(xHandler.match({ text: ".x" }), true);
  assert.equal(xHandler.match({ text: ".xfoo" }), false);
  assert.equal(xHandler.match({ text: ".xtt https://x.com/a/status/1" }), false);
});
