require("dotenv").config();
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

(async () => {
  const authDir = path.join(__dirname, "playwright", ".auth");
  const authFile = path.join(authDir, "wellfound.json");
  fs.mkdirSync(authDir, { recursive: true });

  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();

  console.log("Opening Wellfound. Sign in manually, complete any verification, then return here.");
  await page.goto("https://wellfound.com/", { waitUntil: "domcontentloaded", timeout: 60000 });

  console.log("Waiting up to 5 minutes for you to finish signing in...");
  const started = Date.now();
  let signedIn = false;

  while (Date.now() - started < 5 * 60 * 1000) {
    if (page.isClosed()) break;

    const loginLink = await page.getByRole("link", { name: /log in|sign in/i })
      .first().isVisible().catch(() => false);
    const signupLink = await page.getByRole("link", { name: /create profile|sign up/i })
      .first().isVisible().catch(() => false);

    // A visible account/profile control is a stronger positive signal.
    const accountControl = await page.getByRole("button", {
      name: /profile|account|user menu/i
    }).first().isVisible().catch(() => false);

    if (accountControl || (!loginLink && !signupLink)) {
      signedIn = true;
      break;
    }
    await page.waitForTimeout(1000).catch(() => {});
  }

  if (!signedIn) {
    console.error("Could not confirm login. No auth file was saved.");
    await browser.close().catch(() => {});
    process.exitCode = 1;
    return;
  }

  await context.storageState({ path: authFile });
  console.log(`Saved Playwright session to: ${authFile}`);
  console.log("Treat this file as a password. Do not commit it to GitHub.");
  await browser.close();
})().catch(err => {
  console.error(err);
  process.exit(1);
});
