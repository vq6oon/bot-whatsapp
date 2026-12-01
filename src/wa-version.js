export async function resolveWhatsAppVersion({
  fetchLatestWaWebVersion,
  fetchLatestBaileysVersion,
  logger = console,
}) {
  const live = await fetchLatestWaWebVersion();
  if (live.isLatest && Array.isArray(live.version)) return live.version;

  logger.warn(
    "Could not fetch live WhatsApp Web version; falling back to Baileys version:",
    live.error?.message || "live version unavailable",
  );
  const fallback = await fetchLatestBaileysVersion();
  return fallback.version;
}
