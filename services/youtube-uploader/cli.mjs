#!/usr/bin/env node

import { access, readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const supportedVisibility = new Set(["private", "unlisted", "public"]);

export function parseUploadArgs(argv) {
  const values = new Map();
  const flags = new Set();
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (!value.startsWith("--")) continue;
    if (["--dry-run", "--keep-open", "--headless", "--check-auth", "--help"].includes(value)) {
      flags.add(value);
      continue;
    }
    values.set(value, argv[index + 1]);
    index += 1;
  }
  const visibility = (values.get("--visibility") ?? "private").toLowerCase();
  if (!supportedVisibility.has(visibility)) {
    throw new Error("Visibility must be private, unlisted, or public.");
  }
  return {
    file: values.get("--file"),
    plan: values.get("--plan"),
    moment: Math.max(0, Number(values.get("--moment") ?? 0)),
    title: values.get("--title"),
    description: values.get("--description"),
    hashtags: values.get("--hashtags"),
    visibility,
    profile:
      values.get("--profile") ??
      process.env.YOUTUBE_PROFILE ??
      ".clippilot-youtube-profile",
    channel:
      values.get("--channel") ??
      process.env.YOUTUBE_BROWSER_CHANNEL ??
      "chrome",
    cookiesFile:
      values.get("--cookies-file") ?? process.env.YOUTUBE_COOKIES_FILE,
    headless:
      flags.has("--headless") ||
      /^(1|true|yes)$/i.test(process.env.YOUTUBE_HEADLESS ?? ""),
    loginTimeoutMs: Math.max(
      30_000,
      Number(values.get("--login-timeout-ms") ?? 600_000),
    ),
    uploadTimeoutMs: Math.max(
      60_000,
      Number(values.get("--upload-timeout-ms") ?? 3_600_000),
    ),
    dryRun: flags.has("--dry-run"),
    keepOpen: flags.has("--keep-open"),
    checkAuth: flags.has("--check-auth"),
    help: flags.has("--help"),
  };
}

export function parseNetscapeCookies(input) {
  const cookies = [];
  for (const rawLine of String(input).split(/\r?\n/)) {
    const httpOnly = rawLine.startsWith("#HttpOnly_");
    if (!rawLine || (rawLine.startsWith("#") && !httpOnly)) continue;
    const fields = rawLine.replace(/^#HttpOnly_/, "").split("\t");
    if (fields.length < 7) continue;
    const [domain, , path, secure, expires, name, ...valueParts] = fields;
    if (!domain || !name) continue;
    const cookie = {
      name,
      value: valueParts.join("\t"),
      domain,
      path: path || "/",
      httpOnly,
      secure: secure.toUpperCase() === "TRUE",
    };
    const expiry = Number(expires);
    // Chromium rejects sentinel values such as INT64_MAX that browsers may
    // export for effectively non-expiring cookies. Treat those as session
    // cookies instead of failing the entire headless context.
    if (Number.isFinite(expiry) && expiry > 0 && expiry <= 4_102_444_800) {
      cookie.expires = expiry;
    }
    cookies.push(cookie);
  }
  return cookies;
}

export function parseBrowserCookies(input) {
  const source = String(input).trim();
  if (!source.startsWith("[")) return parseNetscapeCookies(source);
  const parsed = JSON.parse(source);
  if (!Array.isArray(parsed)) throw new Error("Browser cookie JSON must be an array.");
  return parsed
    .filter((cookie) => cookie && cookie.name && cookie.domain)
    .map((cookie) => {
      const normalized = {
        name: String(cookie.name),
        value: String(cookie.value ?? ""),
        domain: String(cookie.domain),
        path: String(cookie.path ?? "/"),
        httpOnly: Boolean(cookie.httpOnly),
        secure: Boolean(cookie.secure),
        sameSite: ["Strict", "Lax", "None"].includes(cookie.sameSite)
          ? cookie.sameSite
          : "Lax",
      };
      const expiry = Number(cookie.expires);
      if (Number.isFinite(expiry) && expiry > 0 && expiry <= 4_102_444_800) {
        normalized.expires = expiry;
      }
      return normalized;
    });
}

function normalizeHashtags(value) {
  const source = Array.isArray(value)
    ? value
    : String(value ?? "")
        .split(/[,\s]+/)
        .filter(Boolean);
  const tags = source
    .map((tag) => String(tag).trim().replace(/\s+/g, ""))
    .filter(Boolean)
    .map((tag) => (tag.startsWith("#") ? tag : `#${tag}`))
    .filter((tag, index, all) => all.indexOf(tag) === index)
    .slice(0, 15);
  if (!tags.some((tag) => tag.toLowerCase() === "#shorts")) {
    tags.unshift("#Shorts");
  }
  return tags.slice(0, 15);
}

export function buildUploadMetadata(options, plan) {
  const moment = plan?.moments?.[options.moment];
  if (plan && !moment) {
    throw new Error(`Clip plan does not contain moment ${options.moment}.`);
  }
  const hashtags = normalizeHashtags(
    options.hashtags ?? moment?.hashtags ?? ["#Shorts"],
  );
  const title = String(
    options.title ?? moment?.title ?? basename(options.file ?? "YouTube Short"),
  )
    .trim()
    .slice(0, 100);
  const socialCaption = String(
    options.description ?? moment?.socialCaption ?? moment?.hook ?? "",
  ).trim();
  const hashtagLine = hashtags.join(" ");
  const description = [socialCaption, hashtagLine]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 5_000);
  return { title, description, hashtags };
}

async function launchPersistentBrowser(options) {
  const launchOptions = {
    headless: options.headless,
    viewport: options.headless ? { width: 1440, height: 1100 } : null,
    ignoreDefaultArgs: ["--enable-automation"],
    args: [
      "--start-maximized",
      "--disable-blink-features=AutomationControlled",
    ],
  };
  const launch = async (useChannel) => {
    const context = await chromium.launchPersistentContext(resolve(options.profile), {
      ...launchOptions,
      ...(useChannel ? { channel: options.channel } : {}),
    });
    if (options.cookiesFile) {
      const cookies = parseBrowserCookies(
        await readFile(resolve(options.cookiesFile), "utf8"),
      );
      if (!cookies.length) {
        await context.close();
        throw new Error("The YouTube cookies file contains no usable cookies.");
      }
      await context.addCookies(cookies);
    }
    return context;
  };
  try {
    return await launch(true);
  } catch (error) {
    if (process.env.YOUTUBE_BROWSER_FALLBACK === "false") throw error;
    process.stderr.write(
      `Could not launch the ${options.channel} channel; trying Playwright Chromium.\n`,
    );
    return launch(false);
  }
}

async function studioIsSignedIn(page, timeout = 15_000) {
  await page.goto("https://studio.youtube.com", {
    waitUntil: "domcontentloaded",
    timeout: 120_000,
  });
  const skipNotice = page.getByText(/^skip to youtube studio$/i).first();
  if (await skipNotice.isVisible().catch(() => false)) {
    const approvalUrl = await skipNotice.getAttribute("href").catch(() => null);
    if (approvalUrl) {
      await page.goto(new URL(approvalUrl, page.url()).href, {
        waitUntil: "domcontentloaded",
        timeout: 120_000,
      });
    } else {
      await skipNotice.click();
    }
    await page.waitForTimeout(3_000);
  }
  try {
    await page.waitForURL(
      (url) => url.hostname === "studio.youtube.com",
      { timeout },
    );
    await page.waitForTimeout(2_000);
    if (new URL(page.url()).hostname !== "studio.youtube.com") return false;
    const stillBlocked = await page
      .getByText(/^skip to youtube studio$/i)
      .first()
      .isVisible()
      .catch(() => false);
    return !stillBlocked;
  } catch {
    return false;
  }
}

async function chromeExecutable() {
  const configured = process.env.YOUTUBE_BROWSER_PATH;
  const candidates = configured
    ? [configured]
    : process.platform === "win32"
      ? [
          `${process.env.PROGRAMFILES ?? "C:\\Program Files"}\\Google\\Chrome\\Application\\chrome.exe`,
          `${process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)"}\\Google\\Chrome\\Application\\chrome.exe`,
          `${process.env.LOCALAPPDATA ?? ""}\\Google\\Chrome\\Application\\chrome.exe`,
        ]
      : process.platform === "darwin"
        ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
        : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"];
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Try the next normal Chrome location.
    }
  }
  throw new Error(
    "Google Chrome was not found. Set YOUTUBE_BROWSER_PATH to the Chrome executable.",
  );
}

async function completeManualSignIn(options) {
  const executable = await chromeExecutable();
  const profile = resolve(options.profile);
  process.stdout.write(
    "A normal Chrome window is opening for YouTube sign-in. Sign in, open YouTube Studio, then close that Chrome window to continue.\n",
  );
  const child = spawn(
    executable,
    [
      `--user-data-dir=${profile}`,
      "--disable-background-mode",
      "--no-first-run",
      "--no-default-browser-check",
      "https://studio.youtube.com",
    ],
    {
      stdio: "ignore",
      windowsHide: false,
    },
  );
  await new Promise((resolveClose, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("YouTube sign-in timed out. Run the upload command again."));
    }, options.loginTimeoutMs);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", () => {
      clearTimeout(timer);
      resolveClose();
    });
  });
}

async function chooseAudience(page) {
  const notForKids = page.locator(
    'tp-yt-paper-radio-button[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"]',
  );
  await notForKids.waitFor({ state: "visible", timeout: 120_000 });
  try {
    await notForKids.click({ timeout: 10_000 });
  } catch {
    await notForKids.evaluate((button) => button.click());
  }
}

async function dismissStudioNotices(page) {
  for (const name of [/^dismiss$/i, /^got it$/i, /^not now$/i, /^close$/i]) {
    const button = page.getByRole("button", { name }).last();
    if (!(await button.isVisible().catch(() => false))) continue;
    await button.click({ force: true }).catch(() => undefined);
    await page.waitForTimeout(500);
  }
}

async function waitForVisibleCandidate(candidates, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const candidate of candidates) {
      if (await candidate.isVisible().catch(() => false)) return candidate;
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));
  }
  return null;
}

async function nextStep(page) {
  const next = page.locator("#next-button");
  await next.waitFor({ state: "visible", timeout: 120_000 });
  try {
    await next.click({ timeout: 10_000 });
  } catch {
    await next.evaluate((button) => button.click());
  }
  await page.waitForTimeout(600);
}

// The upload dialog's Done button becomes Publish for public videos. The
// separate Save button stores an unfinished draft and must never count as a
// confirmed upload.
export const uploadActionSelector =
  "#done-button:not([hidden]), #publish-button:not([hidden])";

async function waitForUploadAction(page, timeout) {
  const action = page.locator(uploadActionSelector).filter({ visible: true }).first();
  await action.waitFor({ state: "visible", timeout });
  await page.waitForFunction(
    (selector) => {
      const buttons = [...document.querySelectorAll(selector)];
      return buttons.some(
        (button) =>
          button.checkVisibility() &&
          !button.hasAttribute("disabled") &&
          button.getAttribute("aria-disabled") !== "true",
      );
    },
    uploadActionSelector,
    { timeout },
  );
  return action;
}

async function openUploadDialog(page) {
  await page.goto("https://www.youtube.com/upload", {
    waitUntil: "domcontentloaded",
    timeout: 120_000,
  });
  const fileInput = page.locator('input[type="file"]');
  try {
    await fileInput.waitFor({ state: "attached", timeout: 10_000 });
    return fileInput;
  } catch {
    await page.goto("https://studio.youtube.com", {
      waitUntil: "domcontentloaded",
      timeout: 120_000,
    });
    const skipNotice = page.getByText(/^skip to youtube studio$/i).first();
    if (await skipNotice.isVisible().catch(() => false)) {
      await skipNotice.click();
      await page.waitForTimeout(1_000);
    }
    await dismissStudioNotices(page);
    const createCandidates = [
      page.getByRole("button", { name: /^create$/i }).first(),
      page.locator("ytcp-button#create-icon").first(),
      page.locator("#create-icon").first(),
    ];
    const createButton = await waitForVisibleCandidate(createCandidates, 30_000);
    if (!createButton) {
      throw new Error("YouTube Studio Create button was not found.");
    }
    await createButton.click();
    const uploadVideos = await waitForVisibleCandidate(
      [
        page.getByRole("menuitem", { name: /^upload videos$/i }).last(),
        page.getByRole("button", { name: /^upload videos$/i }).last(),
        page.getByText(/^upload videos$/i).last(),
      ],
      30_000,
    );
    if (!uploadVideos) {
      throw new Error("YouTube Studio Upload videos action was not found.");
    }
    await uploadVideos.click();
    await fileInput.waitFor({ state: "attached", timeout: 30_000 });
    return fileInput;
  }
}

async function chooseVisibility(page, visibilityName) {
  const upperName = visibilityName.toUpperCase();
  const titleName = `${visibilityName[0].toUpperCase()}${visibilityName.slice(1)}`;
  const visibility = await waitForVisibleCandidate(
    [
      page.locator(`tp-yt-paper-radio-button[name="${upperName}"]`).first(),
      page.getByRole("radio", { name: new RegExp(`^${titleName}$`, "i") }).first(),
      page.locator(`[name="${upperName}"][role="radio"]`).first(),
      page.getByText(new RegExp(`^${titleName}$`, "i")).last(),
    ],
    120_000,
  );
  if (!visibility) {
    throw new Error(`YouTube Studio ${titleName} visibility option was not found.`);
  }
  try {
    await visibility.click({ timeout: 10_000 });
  } catch {
    await visibility.evaluate((button) => button.click());
  }
}

export async function uploadToYouTube(options, metadata) {
  const mediaPath = resolve(options.file);
  await access(mediaPath);
  let context = await launchPersistentBrowser(options);
  try {
    let page = context.pages()[0] ?? (await context.newPage());
    if (!(await studioIsSignedIn(page))) {
      await context.close();
      if (options.headless) {
        throw new Error(
          "YouTube Studio is signed out. Refresh YOUTUBE_COOKIES_FILE from a signed-in browser before running the VPS uploader.",
        );
      }
      await completeManualSignIn(options);
      context = await launchPersistentBrowser(options);
      page = context.pages()[0] ?? (await context.newPage());
      if (!(await studioIsSignedIn(page, 120_000))) {
        throw new Error(
          "YouTube Studio is still signed out. Run the command again after completing sign-in in normal Chrome.",
        );
      }
    }
    await dismissStudioNotices(page);
    const fileInput = await openUploadDialog(page);
    await fileInput.setInputFiles(mediaPath);

    const title = page.locator("#title-textarea #textbox");
    await title.waitFor({ state: "visible", timeout: 120_000 });
    await title.fill(metadata.title);
    const description = page.locator("#description-textarea #textbox");
    await description.fill(metadata.description);
    await chooseAudience(page);

    await nextStep(page);
    await nextStep(page);
    await nextStep(page);

    await chooseVisibility(page, options.visibility);
    if (process.env.YOUTUBE_DEBUG_SCREENSHOT) {
      await page.screenshot({
        path: resolve(process.env.YOUTUBE_DEBUG_SCREENSHOT),
        fullPage: true,
      });
    }
    let videoUrl = await page
      .locator("a#video-url")
      .getAttribute("href")
      .catch(() => null);
    const uploadAction = await waitForUploadAction(
      page,
      options.uploadTimeoutMs,
    );
    try {
      await uploadAction.click({ timeout: 10_000 });
    } catch {
      // YouTube's preview player can overlap the footer even when the publish
      // action is enabled. A DOM click avoids creating a duplicate upload on
      // retry.
      await uploadAction.evaluate((button) => button.click());
    }
    await page.waitForTimeout(5_000);
    videoUrl ??= await page
      .locator("a#video-url")
      .getAttribute("href")
      .catch(() => null);
    return { videoUrl, visibility: options.visibility };
  } finally {
    if (options.keepOpen) {
      process.stdout.write("Browser left open because --keep-open was supplied.\n");
    } else {
      await context.close();
    }
  }
}

function printHelp() {
  process.stdout.write(
    [
      "ClipPilot YouTube uploader (Playwright)",
      "",
      "Usage:",
      "  npm run youtube:upload -- --file ./renders/clip-01.mp4 --plan ./clip-plan.json --moment 0",
      "",
      "Options:",
      "  --title <text>             Override the AI title",
      "  --description <text>       Override the AI social caption",
      "  --hashtags <tags>          Override AI hashtags (comma or space separated)",
      "  --visibility <value>       private (default), unlisted, or public",
      "  --profile <directory>      Persistent local browser profile",
      "  --cookies-file <path>      Netscape cookies file for a headless VPS session",
      "  --headless                 Run without a visible browser window",
      "  --check-auth               Verify the saved Studio session without uploading",
      "  --channel <name>           Playwright browser channel (default: chrome)",
      "  --dry-run                  Print resolved metadata without opening YouTube",
      "  --keep-open                Leave the browser open after upload",
      "  --help                     Show this help",
      "",
    ].join("\n"),
  );
}

async function main() {
  const options = parseUploadArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  if (options.checkAuth) {
    const context = await launchPersistentBrowser(options);
    try {
      const page = context.pages()[0] ?? (await context.newPage());
      const signedIn = await studioIsSignedIn(page, 120_000);
      process.stdout.write(`${JSON.stringify({ signedIn, headless: options.headless })}\n`);
      if (!signedIn) process.exitCode = 1;
    } finally {
      await context.close();
    }
    return;
  }
  if (!options.file) {
    printHelp();
    process.exitCode = 2;
    return;
  }
  const plan = options.plan
    ? JSON.parse(await readFile(resolve(options.plan), "utf8"))
    : undefined;
  const metadata = buildUploadMetadata(options, plan);
  if (options.dryRun) {
    process.stdout.write(
      `${JSON.stringify(
        {
          file: resolve(options.file),
          visibility: options.visibility,
          ...metadata,
        },
        null,
        2,
      )}\n`,
    );
    return;
  }
  const result = await uploadToYouTube(options, metadata);
  process.stdout.write(
    `YouTube upload saved as ${result.visibility}${result.videoUrl ? `: ${result.videoUrl}` : "."}\n`,
  );
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exitCode = 1;
  });
}
