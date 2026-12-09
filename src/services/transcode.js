import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// WhatsApp Android cannot play many container/codec combos a downloader hands
// back: HEVC/VP9/AV1 video, 10-bit pixel formats, or webm/m4v mislabeled as
// video/mp4. mpv plays them all, which is why the file opens on the desktop.
// Probe the streams and re-encode anything outside H.264/AAC in an mp4.
export function probeVideoStreams(filePath, probe = execFileAsync) {
  return probe(
    "ffprobe",
    ["-v", "error", "-show_entries", "stream=codec_type,codec_name", "-of", "json", filePath],
    { maxBuffer: 1024 * 1024 },
  ).then(({ stdout }) => {
    const parsed = JSON.parse(stdout);
    const streams = Array.isArray(parsed?.streams) ? parsed.streams : [];
    const video = streams.find((stream) => stream.codec_type === "video");
    const audio = streams.find((stream) => stream.codec_type === "audio");
    return {
      videoCodec: video?.codec_name,
      audioCodec: audio?.codec_name,
      hasAudio: Boolean(audio),
    };
  });
}

export function needsWhatsAppTranscode({ videoCodec, audioCodec, hasAudio }, extension) {
  if (extension === "mp4" && videoCodec === "h264" &&
      (!hasAudio || audioCodec === "aac" || audioCodec === "opus")) {
    return false;
  }
  return true;
}

// H.264/AAC with YUV420p and faststart: the widest-compatible profile for
// WhatsApp media. m4v/webm are always re-contained to mp4 here so the mimetype
// sent to the client matches what the container really is.
export function encodeWhatsAppVideo(input, output, hasAudio, encoder = execFileAsync) {
  const args = [
    "-y",
    "-i", input,
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-crf", "23",
    "-pix_fmt", "yuv420p",
    "-movflags", "+faststart",
  ];
  if (hasAudio) args.push("-c:a", "aac", "-b:a", "128k");
  args.push(output);
  return encoder("ffmpeg", args, { timeout: 600000, maxBuffer: 4 * 1024 * 1024 });
}
