import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as mirror from "../handler/mirror.js";
import * as help from "../handler/help.js";
import {
  SourceForgeUrlError,
  downloadSourceForgeFile,
  isSourceForgeUrl,
  parseSourceForgeUrl,
  sourceForgeErrorText,
} from "../src/services/sourceforge.js";

const RELEASE =
  "https://sourceforge.net/projects/sevenzip/files/7-Zip/26.06/7z2606-linux-x64.tar.xz/download";

function capture() {
  const messages = [];
  return { messages, sendText: async (text) => messages.push(text) };
}

function fakeFetch(chunks, { headers = {}, url = "https://mirror.example/file.bin", ok = true, status = 200 } = {}) {
  return async () => ({
    ok,
    status,
    url,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    body: (async function* () {
      for (const chunk of chunks) yield chunk;
    })(),
  });
}

const drive = {
  authorize: async () => ({}),
  uploadToDrive: async () => ({ id: "drive-1", webViewLink: "https://drive.google.com/file/d/drive-1/view", reused: false }),
};

test(".mirror parses a SourceForge download link", () => {
  const parsed = mirror.parseArguments(`.mirror ${RELEASE}`);
  assert.equal(parsed.project, "sevenzip");
  assert.equal(parsed.fileName, "7z2606-linux-x64.tar.xz");
  assert.equal(parsed.version, "26.06");
  assert.equal(parsed.downloadUrl, RELEASE);
});

test(".mirror rejects a bare project or folder page", () => {
  for (const url of [
    "https://sourceforge.net/projects/sevenzip/",
    "https://sourceforge.net/projects/sevenzip/files/",
    "https://sourceforge.net/projects/sevenzip/files/7-Zip/",
  ]) {
    assert.throws(() => parseSourceForgeUrl(url), SourceForgeUrlError, url);
  }
});

test(".mirror rejects lookalike hosts and non-sourceforge links", () => {
  assert.equal(isSourceForgeUrl("https://sourceforge.net.evil.example/projects/a/files/b/1.0/c.zip/download"), false);
  assert.equal(isSourceForgeUrl("https://downloads.sourceforge.net/project/a/b/1.0/c.zip"), true);
  assert.match(mirror.parseArguments(".mirror https://example.com/x.zip").error, /Send a SourceForge link/);
});

test(".mirror needs exactly one argument", () => {
  assert.match(mirror.parseArguments(".mirror").error, /Format: \.mirror/);
  assert.match(mirror.parseArguments(`${RELEASE} extra`).error, /Format: \.mirror/);
});

test("downloadSourceForgeFile writes the release and reports progress", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "mirror-"));
  const seen = [];
  const result = await downloadSourceForgeFile(RELEASE, {
    downloadsDir: directory,
    resolve: async () => ({ url: "https://mirror.example/7z.tar.xz", fileName: "7z2606-linux-x64.tar.xz", size: 6 }),
    fetchImpl: fakeFetch([Buffer.from("abc"), Buffer.from("def")], { headers: { "content-length": "6" } }),
    onProgress: (written, total) => seen.push([written, total]),
  });

  assert.equal(result.fileName, "7z2606-linux-x64.tar.xz");
  assert.equal(result.size, 6);
  assert.deepEqual(seen.at(-1), [6, 6]);
  assert.equal(await fs.readFile(result.filePath, "utf8"), "abcdef");
  await fs.rm(directory, { recursive: true, force: true });
});

test("downloadSourceForgeFile removes partial files when the size mismatches", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "mirror-"));
  await assert.rejects(
    downloadSourceForgeFile(RELEASE, {
      downloadsDir: directory,
      resolve: async () => ({ url: "https://mirror.example/x.bin", fileName: "x.bin", size: 9 }),
      fetchImpl: fakeFetch([Buffer.from("abc")], { headers: { "content-length": "9" } }),
    }),
  );
  assert.deepEqual(await fs.readdir(directory), []);
  await fs.rm(directory, { recursive: true, force: true });
});

test("an HTML bot wall becomes a readable error", () => {
  const error = new Error("SourceForge answered with a web page instead of the file.");
  error.name = "SourceForgeBlockedError";
  assert.match(sourceForgeErrorText(error), /SourceForge/);
  const missing = new Error("SourceForge answered 404");
  missing.code = 404;
  assert.match(sourceForgeErrorText(missing), /no file at that path/);
});

test(".mirror downloads then uploads to Drive and deletes the temp file", async () => {
  const output = capture();
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "mirror-"));
  const filePath = path.join(directory, "7z2606-linux-x64.tar.xz");
  await fs.writeFile(filePath, "payload");
  const uploads = [];
  const removed = [];
  const customDrive = {
    authorize: async () => ({}),
    uploadToDrive: async (auth, file, name, mime) => {
      uploads.push([file, name, mime]);
      return { id: "drive-2", webViewLink: "https://drive.google.com/file/d/drive-2/view", reused: false };
    },
  };

  await mirror.run(
    { text: `.mirror ${RELEASE}`, sendText: output.sendText },
    async () => ({ filePath, fileName: "7z2606-linux-x64.tar.xz", size: 7, project: "sevenzip" }),
    async (target) => removed.push(target),
    customDrive,
  );

  assert.deepEqual(uploads, [[filePath, "7z2606-linux-x64.tar.xz", "application/octet-stream"]]);
  assert.match(output.messages.at(-1), /saved to Google Drive/);
  assert.match(output.messages.at(-1), /https:\/\/drive\.google\.com\/file\/d\/drive-2\/view/);
  assert.deepEqual(removed, [filePath]);
  await fs.rm(directory, { recursive: true, force: true });
});

test(".mirror reports download failure without uploading", async () => {
  const output = capture();
  const uploads = [];

  await mirror.run(
    { text: `.mirror ${RELEASE}`, sendText: output.sendText },
    async () => {
      throw new Error("sourceforge down");
    },
    async () => {},
    { authorize: async () => ({}), uploadToDrive: async () => uploads.push(1) },
  );

  assert.equal(uploads.length, 0);
  assert.match(output.messages.at(-1), /Failed to mirror/);
});

test(".mirror requires a configured Drive folder", async () => {
  const output = capture();
  const original = process.env.DRIVE_FOLDER_ID;
  process.env.DRIVE_FOLDER_ID = "";
  const { DRIVE } = await import("../src/config.js");
  const savedFolder = DRIVE.folderId;
  DRIVE.folderId = "";
  try {
    await mirror.run({ text: `.mirror ${RELEASE}`, sendText: output.sendText });
  } finally {
    DRIVE.folderId = savedFolder;
    if (original === undefined) delete process.env.DRIVE_FOLDER_ID;
    else process.env.DRIVE_FOLDER_ID = original;
  }
  assert.match(output.messages.at(-1), /DRIVE_FOLDER_ID/);
});

test("the mirror help entry and menu row exist", () => {
  assert.ok(help.HELP.mirror);
  assert.equal(help.HELP.mirror.format, ".mirror <url>");
  const rows = help.SECTIONS.flatMap((section) => section.rows);
  assert.ok(rows.some((row) => row.short === ".mirror <url>"));
});
