import test from "node:test";
import assert from "node:assert/strict";
import { resolveWhatsAppVersion } from "../src/wa-version.js";

test("prefers live WhatsApp Web version when Baileys reports stale static version", async () => {
  const liveVersion = [2, 3000, 1056658690];
  const version = await resolveWhatsAppVersion({
    fetchLatestWaWebVersion: async () => ({ version: liveVersion, isLatest: true }),
    fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 1043857760], isLatest: true }),
    logger: { warn() {} },
  });

  assert.deepEqual(version, liveVersion);
});

test("falls back to Baileys version when live lookup fails", async () => {
  const fallbackVersion = [2, 3000, 1043857760];
  const warnings = [];
  const version = await resolveWhatsAppVersion({
    fetchLatestWaWebVersion: async () => ({
      version: fallbackVersion,
      isLatest: false,
      error: { message: "network unavailable" },
    }),
    fetchLatestBaileysVersion: async () => ({ version: fallbackVersion, isLatest: false }),
    logger: { warn: (...args) => warnings.push(args) },
  });

  assert.deepEqual(version, fallbackVersion);
  assert.equal(warnings.length, 1);
});
