import fs from "fs";
import gTTS from "gtts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PATHS } from "../src/config.js";

const execFileAsync = promisify(execFile);

export const name = "tts";

export function match(ctx) {
  return ctx.text.startsWith(".tts ");
}

// gTTS emits a 24 kHz mono MP3 that many WhatsApp clients cannot decode as a
// voice note, so re-encode to Opus in an Ogg container (the native PTT format).
async function toVoiceNote(mp3Path, oggPath, ffmpeg = execFileAsync) {
  await ffmpeg(
    "ffmpeg",
    ["-y", "-i", mp3Path, "-c:a", "libopus", "-b:a", "24k", oggPath],
    { timeout: 30000 },
  );
}

function removeQuietly(file) {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // best-effort cleanup
  }
}

export async function runWithDeps(
  { text, sock, from, sendText },
  synthesize = gTTS,
  encode = toVoiceNote,
) {
  const input = text.slice(5).trim();
  if (!input) return sendText("✗ Enter text to convert to speech.");

  await sendText("· Creating speech...");

  const stamp = Date.now();
  const mp3Path = `${PATHS.downloads}/tts_${stamp}.mp3`;
  const oggPath = `${PATHS.downloads}/tts_${stamp}.ogg`;

  try {
    const speech = new synthesize(input, "en");
    await new Promise((resolve, reject) => {
      speech.save(mp3Path, (error) => (error ? reject(error) : resolve()));
    });
    await encode(mp3Path, oggPath);
  } catch (error) {
    console.error("tts:", error?.message || error);
    removeQuietly(mp3Path);
    removeQuietly(oggPath);
    return sendText("✗ Failed to generate speech.");
  }

  try {
    const audio = fs.readFileSync(oggPath);
    await sock.sendMessage(from, {
      audio,
      mimetype: "audio/ogg; codecs=opus",
      ptt: true,
    });
  } catch (error) {
    console.error("tts send:", error?.message || error);
    return sendText("✗ Failed to send the voice note.");
  } finally {
    removeQuietly(mp3Path);
    removeQuietly(oggPath);
  }
}

export function run(ctx) {
  return runWithDeps(ctx);
}
