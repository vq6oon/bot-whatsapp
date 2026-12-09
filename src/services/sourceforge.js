import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import fetch from "node-fetch";
import { PATHS } from "../config.js";

// SourceForge's /download endpoint answers with a 302 to a per-request mirror
// URL that carries a time-limited token, so a copied project link cannot be
// streamed twice. Resolve it here, then follow the mirror host.
export const SF_TIMEOUT_MS = Number(process.env.MIRROR_TIMEOUT_MS || 30 * 60 * 1000);
export const SF_MAX_BYTES = Number(process.env.MIRROR_MAX_MB || 0) * 1024 * 1024;

// The bot wall rejects a browser UA; curl/wget/requests style UAs pass through.
const RESOLVE_UA = "python-requests";

const PROJECT_FILE_RE = /^\/projects\/([A-Za-z0-9._+-]+)\/files\/(.+?)\/download\/?$/;
const MIRROR_FILE_RE = /^\/project\/([A-Za-z0-9._+-]+)\/(.+)$/;
const DIRECT_FILE_RE = /^(?:.+?\/)?(\d[\w.+-]*)\/([^/]+)$/;

export class SourceForgeUrlError extends Error {}
export class SourceForgeBlockedError extends Error {}

export function isSourceForgeUrl(value) {
  let parsed;
  try {
    parsed = new URL(String(value || "").trim());
  } catch {
    return false;
  }
  if (!["http:", "https:"].includes(parsed.protocol)) return false;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  return host === "sourceforge.net" || host.endsWith(".sourceforge.net") || host.endsWith(".sf.net");
}

// Returns { project, filePath, fileName, version, downloadUrl } for a file link.
// Folder and project pages are rejected before any network call.
export function parseSourceForgeUrl(value) {
  if (!isSourceForgeUrl(value)) throw new SourceForgeUrlError("Not a SourceForge link.");
  const parsed = new URL(String(value).trim());
  const pathname = decodeURIComponent(parsed.pathname || "");

  let match = pathname.match(PROJECT_FILE_RE);
  if (!match && pathname.startsWith("/project/")) match = pathname.match(MIRROR_FILE_RE);
  if (!match) throw new SourceForgeUrlError("Send a SourceForge file link, not a project or folder page.");

  const project = match[1];
  let filePath = match[2].replace(/^\/+|\/+$/g, "");
  if (filePath.endsWith("/download")) filePath = filePath.slice(0, -"/download".length);
  if (!filePath) throw new SourceForgeUrlError("Send a SourceForge file link, not a folder page.");

  const fileName = filePath.split("/").pop();
  // SourceForge folder URLs carry no /download suffix and no extension.
  if (!fileName || (!fileName.includes(".") && !filePath.includes("/"))) {
    throw new SourceForgeUrlError("That link points at a folder, not a file.");
  }

  const direct = filePath.match(DIRECT_FILE_RE);
  return {
    project,
    filePath,
    fileName,
    version: direct ? direct[1] : null,
    downloadUrl: `https://sourceforge.net/projects/${project}/files/${filePath}/download`,
  };
}

function fileNameFromDisposition(disposition) {
  const match = /filename\*?="?([^";]+)"?/i.exec(disposition || "");
  if (!match) return null;
  return path.basename(decodeURIComponent(match[1]));
}

// Follows the redirect chain and returns { url, fileName, contentType, size }.
export async function resolveSourceForgeUrl(url, fetchImpl = fetch) {
  const response = await fetchImpl(url, { headers: { "User-Agent": RESOLVE_UA }, redirect: "follow" });
  const contentType = String(response.headers.get("content-type") || "").toLowerCase();
  const disposition = response.headers.get("content-disposition") || "";
  if (!response.ok) {
    const error = new Error(`SourceForge answered ${response.status}`);
    error.code = response.status;
    throw error;
  }
  if (contentType.includes("text/html") && !/attachment/i.test(disposition)) {
    throw new SourceForgeBlockedError(
      "SourceForge answered with a web page instead of the file. Open the project page once in a browser, then retry.",
    );
  }
  const length = response.headers.get("content-length");
  return {
    url: response.url,
    fileName: fileNameFromDisposition(disposition),
    contentType,
    size: length && /^\d+$/.test(length) ? Number(length) : null,
  };
}

// Downloads one release into downloadsDir. Partial files are always removed on
// failure so a retry never resumes a corrupt prefix.
export async function downloadSourceForgeFile(
  url,
  {
    downloadsDir = PATHS.downloads,
    onProgress = null,
    fetchImpl = fetch,
    resolve = resolveSourceForgeUrl,
    maxBytes = SF_MAX_BYTES,
    timeoutMs = SF_TIMEOUT_MS,
  } = {},
) {
  const info = parseSourceForgeUrl(url);
  const resolved = await resolve(info.downloadUrl, fetchImpl);
  const fileName = resolved.fileName || info.fileName;
  if (maxBytes && resolved.size && resolved.size > maxBytes) {
    const error = new Error(
      `${(resolved.size / 1024 / 1024).toFixed(1)} MB is over the MIRROR_MAX_MB limit of ${maxBytes / 1024 / 1024} MB.`,
    );
    error.tooLarge = true;
    throw error;
  }

  await fs.mkdir(downloadsDir, { recursive: true });
  const prefix = `sf-${randomUUID()}`;
  const target = path.join(downloadsDir, `${prefix}-${fileName}`);
  const tmp = `${target}.part`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let written = 0;
  try {
    const response = await fetchImpl(resolved.url, {
      headers: { "User-Agent": RESOLVE_UA },
      signal: controller.signal,
    });
    if (!response.ok) {
      const error = new Error(`mirror host answered ${response.status}`);
      error.code = response.status;
      throw error;
    }
    const handle = await fs.open(tmp, "w");
    try {
      for await (const chunk of response.body) {
        written += chunk.length;
        if (maxBytes && written > maxBytes) {
          const error = new Error(`The download crossed the MIRROR_MAX_MB limit of ${maxBytes / 1024 / 1024} MB.`);
          error.tooLarge = true;
          throw error;
        }
        await handle.write(chunk);
        if (onProgress) onProgress(written, resolved.size);
      }
    } finally {
      await handle.close();
    }
    if (!written) throw new Error("SourceForge returned an empty file.");
    if (resolved.size && written !== resolved.size) {
      throw new Error(`Expected ${resolved.size} bytes, received ${written}.`);
    }
    await fs.rename(tmp, target);
  } catch (error) {
    await fs.rm(tmp, { force: true });
    await fs.rm(target, { force: true });
    throw error;
  } finally {
    clearTimeout(timer);
  }

  return {
    filePath: target,
    fileName,
    size: written,
    project: info.project,
    version: info.version,
    sourceUrl: url,
  };
}

export function sourceForgeErrorText(error) {
  if (error instanceof SourceForgeUrlError) return `✗ ${error.message}`;
  if (error instanceof SourceForgeBlockedError) return `✗ ${error.message}`;
  if (error?.tooLarge) return `✗ ${error.message}`;
  if (error?.name === "AbortError") return "✗ The SourceForge download timed out. Retry, or pick a smaller file.";
  if (error?.code === 404) return "✗ SourceForge has no file at that path. Check the project page for the current release.";
  if (error?.code) return `✗ SourceForge answered HTTP ${error.code}.`;
  const detail = error?.message ? `\n· reason: ${String(error.message).slice(0, 180)}` : "";
  return "✗ Failed to mirror the SourceForge file." + detail;
}

export async function removeDownloadedFile(filePath) {
  if (filePath) await fs.rm(filePath, { force: true });
}
