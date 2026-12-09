import * as driveService from "../src/services/drive.js";
import { BOT_NAME, DRIVE } from "../src/config.js";

export const name = "checkdrive";

export function match(ctx) {
  return ctx.text === ".checkdrive";
}

export async function run({ sendText }, drive = driveService) {
  if (!DRIVE.folderId) {
    return sendText("! Set DRIVE_FOLDER_ID in .env to your Google Drive folder ID.");
  }

  await sendText("· Checking Google Drive...");

  try {
    const auth = await drive.authorize();
    const [folder, files] = await Promise.all([
      drive.getDriveFolderInfo(auth),
      drive.listDriveFiles(auth),
    ]);
    const link = folder.webViewLink || `https://drive.google.com/drive/folders/${folder.id}`;
    return sendText(
      `✓ ${BOT_NAME} · Google Drive\n\n✓ Connected\n· Folder: ${folder.name}\n· Files: ${files.length}\n→ ${link}`,
    );
  } catch (error) {
    console.error("checkdrive:", error?.message || error);
    if (error?.code === "ENOENT" || error?.message?.includes("DRIVE_FOLDER_ID")) {
      return sendText("! Set DRIVE_FOLDER_ID in .env to your Google Drive folder ID.");
    }
    return sendText(`✗ Failed to check Google Drive.\n· ${driveErrorMessage(error)}`);
  }
}

function driveErrorMessage(error) {
  if (error?.code === 401 || error?.response?.status === 401) {
    return "Google Drive token rejected. Re-run node get_token.js and update credentials/token.json.";
  }
  if (error?.code === 403 || error?.response?.status === 403) {
    return "Google denied folder access. The drive.file scope only covers files created or opened by the app; older folders need full Drive access and a new OAuth token.";
  }
  if (error?.code === 404 || error?.response?.status === 404) {
    return "Folder not found or not visible to the app. Check DRIVE_FOLDER_ID and the OAuth scope.";
  }
  return "Check the OAuth credentials, token, and folder ID.";
}
