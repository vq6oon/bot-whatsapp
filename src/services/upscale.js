import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
export const MAX_BYTES = 20 * 1024 * 1024;
let busy = false;

// Use ffmpeg rather than a native Node addon; ffmpeg is already a bot prerequisite.
export async function upscaleImage(buffer, factor = 2) {
  if (![2, 4].includes(factor)) throw new Error("Scale must be 2 or 4.");
  if (!buffer?.length || buffer.length > MAX_BYTES) throw new Error("Image must be at most 20 MB.");
  const png = buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  const jpeg = buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255;
  const webp = buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP";
  if (!png && !jpeg && !webp) throw new Error("Use a static JPEG, PNG or WebP image.");
  if (png || webp) {
    let offset = png ? 8 : 12;
    while (offset + (png ? 12 : 8) <= buffer.length) {
      const size = png ? buffer.readUInt32BE(offset) : buffer.readUInt32LE(offset + 4);
      const type = buffer.toString("ascii", offset + (png ? 4 : 0), offset + (png ? 8 : 4));
      if (type === "acTL" || type === "ANIM" || type === "ANMF") throw new Error("Animated images are not supported.");
      offset += png ? size + 12 : size + 8 + (size % 2);
    }
  }
  if (busy) throw new Error("Another image is processing. Try again shortly.");
  busy = true;
  let dir;
  try {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "upscale-"));
    const input = path.join(dir, "input");
    const output = path.join(dir, "upscaled.png");
    await fs.writeFile(input, buffer);
    const { stdout } = await run("ffprobe", ["-v", "error", "-show_streams", "-of", "json", input], { timeout: 15000, maxBuffer: 1024 * 1024 });
    const streams = JSON.parse(stdout).streams || [];
    const image = streams[0];
    if (streams.length !== 1 || !["png", "mjpeg", "webp"].includes(image?.codec_name)) throw new Error("Use a static JPEG, PNG or WebP image.");
    const { width, height } = image;
    if (!width || !height || width * height * factor * factor > 16000000 || Math.max(width, height) * factor > 8192) throw new Error("Output exceeds 16 megapixels or 8192 pixels per side. Try 2 or a smaller image.");
    // Frame count is capped: never process an entire animation or video.
    await run("ffmpeg", ["-v", "error", "-nostdin", "-threads", "1", "-i", input, "-frames:v", "1", "-vf", `scale=iw*${factor}:ih*${factor}:flags=lanczos,unsharp=5:5:0.7:5:5:0`, "-threads", "1", output], { timeout: 60000, maxBuffer: 1024 * 1024 });
    if ((await fs.stat(output)).size > MAX_BYTES) throw new Error("Output exceeds 20 MB. Try 2 or a smaller image.");
    return await fs.readFile(output);
  } finally {
    try { if (dir) await fs.rm(dir, { recursive: true, force: true }); }
    finally { busy = false; }
  }
}
