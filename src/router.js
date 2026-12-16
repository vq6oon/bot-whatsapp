import * as help from "../handler/help.js";
import * as menu from "../handler/menu.js";
import * as info from "../handler/info.js";
import * as rules from "../handler/rules.js";
import * as checkdrive from "../handler/checkdrive.js";
import * as tts from "../handler/tts.js";
import * as scan from "../handler/scan.js";
import * as tiktok from "../handler/tiktok.js";
import * as ig from "../handler/ig.js";
import * as x from "../handler/x.js";
import * as mirror from "../handler/mirror.js";
import * as yt from "../handler/yt.js";
import * as ytm from "../handler/ytm.js";
import * as hitung from "../handler/hitung.js";
import * as anime from "../handler/anime.js";
import * as shorturl from "../handler/shorturl.js";
import * as morse from "../handler/morse.js";
import * as encode from "../handler/encode.js";
import * as binary from "../handler/binary.js";
import * as upload from "../handler/upload.js";
import * as list from "../handler/list.js";
import * as sticker from "../handler/sticker.js";
import * as upscale from "../handler/upscale.js";
import { logLine, timeNow } from "./logger.js";

// Handler order determines command matching priority.
const HANDLERS = [
  help,
  menu,
  info,
  rules,
  checkdrive,
  tts,
  scan,
  tiktok,
  ig,
  x,
  mirror,
  yt,
  ytm,
  hitung,
  anime,
  shorturl,
  morse,
  encode,
  binary,
  upload,
  list,
  sticker,
  upscale,
];

function preview(text, limit = 80) {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  if (flat.length <= limit) return flat;
  return flat.slice(0, limit) + "…";
}

function duration(startedAt) {
  return ((Date.now() - startedAt) / 1000).toFixed(2);
}

// Run the first matching handler. Each message triggers one command.
// Every handler invocation is logged with its name, sender, and duration.
export async function dispatch(ctx) {
  const stamp = ctx.time || timeNow();

  for (const handler of HANDLERS) {
    if (!handler.match(ctx)) continue;

    const startedAt = Date.now();
    logLine(`[${stamp}] > ${handler.name} <- ${ctx.sender} :: ${preview(ctx.text)}`);

    try {
      await handler.run(ctx);
    } catch (error) {
      logLine(
        `[${stamp}] x ${handler.name} from ${ctx.sender} failed after ${duration(startedAt)}s: ${error?.message || error}`,
      );
      throw error;
    }

    logLine(`[${stamp}] < ${handler.name} done in ${duration(startedAt)}s`);
    return handler.name;
  }

  if (typeof ctx.text === "string" && ctx.text.trim()) {
    logLine(`[${stamp}] ! no handler for ${ctx.sender} :: ${preview(ctx.text)}`);
    await ctx.sendText("Unknown command. Try .menu.");
  }

  return null;
}
