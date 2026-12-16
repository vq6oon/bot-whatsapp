import * as baileysModule from "@whiskeysockets/baileys";

// v6.7.18 exports a CommonJS object; newer releases export ESM bindings.
// Namespace imports work for both without relying on Node's CJS export scan.
const api = typeof baileysModule.default === "object" && baileysModule.default !== null
  ? baileysModule.default
  : baileysModule;

export const makeWASocket = typeof api.default === "function" ? api.default : api.makeWASocket;
export const {
  proto,
  prepareWAMessageMedia,
  generateWAMessageFromContent,
  downloadMediaMessage,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  DisconnectReason,
} = api;
