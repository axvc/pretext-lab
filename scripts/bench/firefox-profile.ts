import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** Fresh Firefox profile prefs for marionette attach + no auto-update. */
export function userJs(): string {
  return [
    'user_pref("marionette.port", 2828);',
    'user_pref("app.update.disabledForTesting", true);',
    'user_pref("app.update.auto", false);',
    "",
  ].join("\n");
}

/** Create a temp profile dir under os.tmpdir()/pretext-bench-ff-* with user.js written. */
export async function createProfileDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pretext-bench-ff-"));
  await writeFile(path.join(dir, "user.js"), userJs(), "utf8");
  return dir;
}
