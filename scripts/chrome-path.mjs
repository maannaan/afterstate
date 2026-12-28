import fs from "node:fs";

const CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];

/** Finds Chrome for the browser checks. The CHROME variable wins when set. */
export function findChrome(env = process.env) {
  const found = env.CHROME || CANDIDATES.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error("Chrome was not found. Install it or set CHROME to its path.");
  return found;
}
