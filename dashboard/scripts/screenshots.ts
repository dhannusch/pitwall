// Captures the README screenshots and the social image from the real dashboard with fake sample data.
// It starts `sample-review.ts --fixed-clock` (a local `wrangler dev` and a fake daemon, nothing deployed,
// no CLI runs), opens it in headless Chromium and writes optimized PNGs.
//
// Usage: npm run screenshots              README images and the social image
//        npm run screenshots -- --social  only the social image
//        npm run screenshots -- --out DIR write to DIR instead of docs/images
//
// The Worker, the sample data and the browser share one frozen clock. Motion is off and fonts are
// loaded before each capture, so a rerun on the same UI gives the same pictures.
// Install the browser once with `npx playwright install chromium`.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type BrowserContextOptions, type Page } from "playwright";
import sharp from "sharp";
import { SCREENSHOT_NOW } from "./screenshots/clock.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const args = process.argv.slice(2);
const outIndex = args.indexOf("--out");
const out = outIndex >= 0 ? args[outIndex + 1]! : join(root, "docs/images");
const socialOnly = args.includes("--social");

type Theme = "light" | "dark";
type Size = { width: number; height: number; scale: number; mobile: boolean };
const phone: Size = { width: 430, height: 882, scale: 2, mobile: true };
const desktop: Size = { width: 1440, height: 1200, scale: 1, mobile: false };
type Urls = { origin: string; signIn: string; job: string; loadout: string };
type Shot = { file: string; size: Size; theme: Theme; url: (urls: Urls) => string; ready: string };

const jobs = (u: Urls) => u.origin + "/";
const shots: Shot[] = [
  { file: "jobs-desktop-light.png", size: desktop, theme: "light", url: jobs, ready: ".job .job-title" },
  { file: "jobs-desktop-dark.png", size: desktop, theme: "dark", url: jobs, ready: ".job .job-title" },
  { file: "jobs-phone.png", size: phone, theme: "dark", url: jobs, ready: ".job .job-title" },
  { file: "job-phone.png", size: { ...phone, height: 784 }, theme: "dark", url: u => u.job, ready: ".replay" },
  { file: "loadout-phone.png", size: phone, theme: "dark", url: u => u.loadout, ready: "#tool-updates [data-tool-update]" },
];

/** Starts the sample dashboard and returns its local URLs once it prints them. */
async function startSample() {
  const child = spawn(process.execPath, [fileURLToPath(new URL("./sample-review.ts", import.meta.url)), "--fixed-clock"],
    { stdio: ["ignore", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout! });
  const printed = await new Promise<Omit<Urls, "signIn"> & { signInFile: string }>((resolve, reject) => {
    child.once("exit", code => reject(new Error(`the sample dashboard exited with ${code}`)));
    lines.on("line", line => { if (line.startsWith("{")) resolve(JSON.parse(line) as Omit<Urls, "signIn"> & { signInFile: string }); });
  });
  // The sample writes its one-use link to a private file. Read it once, then remove it.
  const { signInFile, ...rest } = printed;
  const urls: Urls = { ...rest, signIn: readFileSync(signInFile, "utf8").trim() };
  rmSync(dirname(signInFile), { recursive: true, force: true });
  // Never capture anything but the local sample. It has no real computers, people or secrets.
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(urls.origin) ||
      Object.values(urls).some(url => !url.startsWith(urls.origin + "/") && url !== urls.origin)) {
    child.kill();
    throw new Error("Refusing to capture a URL outside the local sample");
  }
  const stop = () => new Promise<void>(resolve => { if (child.exitCode !== null) return resolve(); child.once("exit", () => resolve()); child.kill("SIGTERM"); });
  return { urls, stop };
}

async function localContext(browser: Browser, origin: string, options: BrowserContextOptions = {}) {
  const context = await browser.newContext({ ...options, serviceWorkers: "block" });
  await context.route("**/*", route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  return context;
}

function options(size: Size, theme: Theme): BrowserContextOptions {
  return {
    viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.scale, isMobile: size.mobile, hasTouch: size.mobile,
    colorScheme: theme, reducedMotion: "reduce", locale: "en-US", timezoneId: "UTC",
  };
}

// Keep the next sections from peeking through gaps under the floating phone controls.
const still = `
  *,*::before,*::after { animation:none!important; transition:none!important; caret-color:transparent!important }
  @media (max-width:640px) {
    section.recent[aria-label="Recent results"], .replay-grid, #tool-updates ~ section { visibility:hidden }
  }
`;

async function open(browser: Browser, origin: string, cookies: Awaited<ReturnType<typeof signIn>>, size: Size, theme: Theme): Promise<Page> {
  const context = await localContext(browser, origin, options(size, theme));
  await context.clock.setFixedTime(SCREENSHOT_NOW);
  await context.addCookies(cookies);
  await context.addInitScript(theme => localStorage.setItem("pitwall-theme", theme), theme);
  return await context.newPage();
}

/** Uses the one-time owner link once and returns the session cookies for every later page. */
async function signIn(browser: Browser, urls: Urls) {
  const context = await localContext(browser, urls.origin);
  const page = await context.newPage();
  await page.goto(urls.signIn);
  if (new URL(page.url()).pathname === "/auth") {
    await page.locator("#sign-in-form button").click();
    await page.waitForURL(url => url.pathname !== "/auth");
  }
  const cookies = await context.cookies();
  await context.close();
  if (cookies.length === 0) throw new Error("signing in to the sample dashboard failed");
  return cookies;
}

async function capture(page: Page, url: string, ready: string): Promise<Buffer> {
  await page.goto(url);
  await page.locator(ready).first().waitFor();
  await page.locator('#live-status[data-tone="ok"]').waitFor();
  await page.evaluate("document.fonts.ready");
  return await page.screenshot({ style: still, animations: "disabled", caret: "hide" });
}

/** A palette PNG. UI pictures have few colors, so this keeps them small with no visible change. */
const optimize = (image: Buffer) => sharp(image).png({ palette: true, quality: 90, effort: 10, compressionLevel: 9 });

/** The phone Jobs view on a plain brand background, 1600x900, for a post on X. */
async function social(phoneShot: Buffer) {
  const [width, height, phoneHeight] = [1600, 900, 780];
  const phoneWidth = 2 * Math.round(phoneHeight * phone.width / phone.height / 2);
  const radius = 44;
  const left = (width - phoneWidth) / 2, top = (height - phoneHeight) / 2;
  const background = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><radialGradient id="g" cx="50%" cy="38%" r="75%"><stop offset="0" stop-color="#1C2433"/><stop offset="1" stop-color="#0B0E12"/></radialGradient>
    <filter id="s" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="28"/></filter></defs>
    <rect width="100%" height="100%" fill="url(#g)"/>
    <rect x="${left}" y="${top + 24}" width="${phoneWidth}" height="${phoneHeight}" rx="${radius}" fill="#000" opacity=".6" filter="url(#s)"/>
    <rect x="${left - 7}" y="${top - 7}" width="${phoneWidth + 14}" height="${phoneHeight + 14}" rx="${radius + 7}" fill="#05070A" stroke="#2A3240" stroke-width="2"/></svg>`;
  const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${phoneWidth}" height="${phoneHeight}"><rect width="100%" height="100%" rx="${radius}" fill="#fff"/></svg>`);
  const screen = await sharp(phoneShot).resize(phoneWidth, phoneHeight).composite([{ input: mask, blend: "dest-in" }]).png().toBuffer();
  return sharp(Buffer.from(background)).composite([{ input: screen, left, top }]);
}

const sample = await startSample();
let browser: Browser | undefined;
try {
  browser = await chromium.launch();
  const cookies = await signIn(browser, sample.urls);
  mkdirSync(join(out, "social"), { recursive: true });
  for (const shot of socialOnly ? shots.filter(s => s.file === "jobs-phone.png") : shots) {
    const page = await open(browser, sample.urls.origin, cookies, shot.size, shot.theme);
    const image = await capture(page, shot.url(sample.urls), shot.ready);
    await page.context().close();
    if (!socialOnly) {
      await optimize(image).toFile(join(out, shot.file));
      console.log(`wrote ${join(out, shot.file)}`);
    }
    if (shot.file === "jobs-phone.png") {
      // Full color: a palette would band the gradient and grey out the small status lights.
      await (await social(image)).png({ compressionLevel: 9, effort: 10 }).toFile(join(out, "social/pitwall-x.png"));
      console.log(`wrote ${join(out, "social/pitwall-x.png")}`);
    }
  }
} finally {
  await Promise.all([browser?.close(), sample.stop()]);
}
