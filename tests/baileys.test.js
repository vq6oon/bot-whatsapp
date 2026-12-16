import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const adapterUrl = new URL("../src/baileys.js", import.meta.url).href;

test("Baileys adapter loads CommonJS and ESM exports", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kamui-baileys-test-"));
  const functions = [
    "prepareWAMessageMedia", "generateWAMessageFromContent", "downloadMediaMessage",
    "useMultiFileAuthState", "fetchLatestBaileysVersion", "fetchLatestWaWebVersion",
  ];
  try {
    for (const commonjs of [true, false]) {
      const fixture = path.join(dir, commonjs ? "baileys.cjs" : "baileys.mjs");
      const socket = "function makeWASocket() { return 'socket'; }";
      const constants = "const proto = { Message: {} }; const DisconnectReason = { loggedOut: 401 };";
      const declarations = functions.map((name) => `function ${name}() {}`).join("\n");
      const names = ["proto", "DisconnectReason", ...functions].join(", ");
      await fs.writeFile(fixture, `${socket}\n${constants}\n${declarations}\n${commonjs
        ? `module.exports = { default: makeWASocket, ${names} };`
        : `export default makeWASocket; export { ${names} };`}`);
      const loader = `export function resolve(specifier, context, next) {
        return specifier === '@whiskeysockets/baileys'
          ? { url: ${JSON.stringify(pathToFileURL(fixture).href)}, shortCircuit: true }
          : next(specifier, context);
      }`;
      const { stdout } = await exec(process.execPath, ["--input-type=module", "-e", `
        import { register } from 'node:module';
        import assert from 'node:assert/strict';
        register(${JSON.stringify(`data:text/javascript,${encodeURIComponent(loader)}`)});
        const api = await import(${JSON.stringify(adapterUrl)});
        assert.equal(api.makeWASocket(), 'socket');
        for (const name of ${JSON.stringify(functions)}) assert.equal(typeof api[name], 'function', name);
        assert.ok(api.proto.Message);
        assert.equal(api.DisconnectReason.loggedOut, 401);
        console.log('OK');
      `]);
      assert.equal(stdout.trim(), "OK");
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
