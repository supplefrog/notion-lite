import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";
import { chromium } from "playwright-core";

const run = promisify(execFile);
const { values } = parseArgs({ options: { "screenshots-dir": { type: "string" } } });
const screenshots = values["screenshots-dir"] || process.env.SCREENSHOTS_DIR;
const port = Number(process.env.E2E_PORT ?? 4173);
assert(Number.isInteger(port) && port > 0 && port <= 65535, "E2E_PORT must be a valid TCP port");

const baseURL = `http://127.0.0.1:${port}`;
const previewVersion = `e2e-${process.pid}`;
const timeout = 10_000;
const windows = process.platform === "win32";
const desktop = { viewport: { width: 1440, height: 920 }, colorScheme: "light" };
const pixel7 = {
  viewport: { width: 412, height: 915 }, screen: { width: 412, height: 915 },
  deviceScaleFactor: 2.625, isMobile: true, hasTouch: true, colorScheme: "light",
};
const imagePath = "/api/blocks/blk-img-expired-demo/image";
const expiredAsset = `${imagePath}?asset=1&expired=1`;
const remoteRoute = /^\/p\/page-[\da-f-]{36}$/;
const localRoute = /^\/p\/local-[\da-f-]{36}$/;
const essayTitle = "Why Fast Tools Change How You Think";
const keyboardTitle = "Mechanical Keyboards 2026";
const sections = new Map([
  ["1. Inbox", ["Messages Archive", "To Do", "Tools", "Unsorted", "Pixel 7 PWA Checklist"]],
  ["2. Private", ["Career & Study", "Creds", "Diary", "Dreams", "Reflections"]],
  ["3. Public (CMS)", ["Buying Guides", "Essays & Ideas", "Protocols", "Skills", "Quick Reference", "Archive Notes"]],
]);

function launchPreview() {
  const args = ["run", "preview", "--", "--host", "127.0.0.1", "--port", String(port), "--strictPort"];
  const child = spawn(windows ? process.env.ComSpec || "cmd.exe" : "npm",
    windows ? ["/d", "/c", "npm", ...args] : args, {
      cwd: resolve(import.meta.dirname, "../.."),
      env: {
        ...process.env,
        NOTION_MODE: "mock", DEV_ALLOW_MOCK: "true", NOTION_TOKEN: "", NOTION_INBOX_PAGE_ID: "",
        APP_PASSPHRASE: "demo", SESSION_SECRET: "notion-lite-local-e2e-session-secret", APP_VERSION: previewVersion,
      },
      detached: !windows, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    });
  let output = "";
  let failure;
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  }
  const closed = new Promise((done) => child.once("close", done));
  child.on("error", (error) => { failure = error; });

  return {
    async ready() {
      const deadline = Date.now() + timeout;
      while (!failure && child.exitCode === null && Date.now() < deadline) {
        const response = await fetch(`${baseURL}/api/health`, { signal: AbortSignal.timeout(1_000) }).catch(() => null);
        const health = response?.status === 200 ? await response.json().catch(() => null) : null;
        if (health?.version === previewVersion && health.mode === "mock" && health.ok === true) return;
        await delay(100);
      }
      throw new Error(`Mock preview failed to start on ${baseURL}\n${output}`, { cause: failure });
    },
    async stop() {
      if (!child.pid) return;
      if (windows) {
        if (child.exitCode === null) {
          try {
            await run("taskkill.exe", ["/pid", String(child.pid), "/T", "/F"], { timeout, windowsHide: true });
          } catch (error) {
            if (child.exitCode === null && child.signalCode === null) throw error;
          }
        }
      } else {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch (error) {
          if (error.code !== "ESRCH") throw error;
        }
      }
      await closed;
    },
  };
}

// Chromium forwards browser-generated resource errors alongside JavaScript console errors.
// The test deliberately rejects one login and disconnects auth status during the offline reload.
function watchContext(context, reportFailure) {
  const expectedNetworkErrors = new Map();
  context.on("weberror", (event) => reportFailure(event.error()));
  context.on("console", (message) => {
    if (message.type() !== "error") return;
    const { url } = message.location();
    const detail = message.text();
    if (message.args().length === 0) {
      if (url === baseURL + expiredAsset && /^Failed to load resource:.*\b403\b/.test(detail)) return;
      const expected = expectedNetworkErrors.get(url);
      if (expected?.test(detail)) {
        expectedNetworkErrors.delete(url);
        return;
      }
    }
    reportFailure(new Error(`Unexpected browser console error at ${url}: ${detail}`));
  });
  return (path, pattern) => expectedNetworkErrors.set(baseURL + path, pattern);
}

function waitForResponse(page, method, path) {
  return page.waitForResponse((response) => response.request().method() === method && response.url() === baseURL + path);
}

async function json(request, path, options) {
  const response = await request.fetch(path, options);
  assert.equal(response.status(), 200, `${options?.method ?? "GET"} ${path}`);
  return response.json();
}

const button = (page, name) => page.getByRole("button", { name, exact: true });
const heading = (page, name) => page.getByRole("heading", { name, level: 1, exact: true });
const navigation = (page) => page.getByRole("navigation", { name: "Notes" });
const closeNavigation = (page) => button(page.getByRole("dialog", { name: "Workspace navigation" }), "Close navigation");
const note = (page) => page.getByRole("article", { name: "Note" });
const treeLink = (page, name) => navigation(page).getByRole("link", { name, exact: true });
const saved = (page) => page.locator(".topbar").getByText("Saved", { exact: true }).waitFor();
const queued = (page, count) => page.locator(".topbar").getByText(`Offline · ${count} queued`, { exact: true }).waitFor();

async function unlock(page, passphrase = "demo") {
  await page.getByLabel("Workspace passphrase").fill(passphrase);
  const [response] = await Promise.all([waitForResponse(page, "POST", "/api/auth/login"), button(page, "Unlock").click()]);
  return response;
}

async function verifyLockScreen(page) {
  await heading(page, "Twilight Notes").waitFor();
  await page.getByText("Local demo workspace — passphrase: demo", { exact: true }).waitFor();
}

async function verifyAuth(page, allowNetworkError) {
  assert.equal((await page.request.get("/api/tree")).status(), 401);
  await page.goto("/");
  await verifyLockScreen(page);
  allowNetworkError("/api/auth/login", /^Failed to load resource:.*\b401\b/);
  assert.equal((await unlock(page, "wrong passphrase")).status(), 401);
  await page.getByRole("alert").getByText("That passphrase didn’t match.").waitFor();
  assert.equal((await unlock(page)).status(), 200);
  await saved(page);
  const session = (await page.context().cookies()).find(({ name }) => name === "nl_session");
  assert(session?.value && session.httpOnly, "Login must set the HttpOnly nl_session cookie");

  const blocked = await page.request.post("/api/pages", {
    headers: { Origin: "https://cross-origin.example", "Sec-Fetch-Site": "cross-site" },
    data: { title: "Cross-origin note" },
  });
  assert.equal(blocked.status(), 403, "Cross-origin writes must be rejected");

  // Use a separate rate-limiter key so the lockout cannot affect subsequent demo logins.
  const headers = { "X-Forwarded-For": "192.0.2.4" };
  for (let attempt = 0; attempt < 6; attempt++) {
    const response = await page.request.post("/api/auth/login", { headers, data: { passphrase: "incorrect" } });
    assert.equal(response.status(), attempt === 5 ? 429 : 401, `Rate limit attempt ${attempt + 1}`);
    if (attempt === 5) assert(Number(response.headers()["retry-after"]) > 0, "429 must include a positive Retry-After");
  }
}

async function verifyTheme(page, colorScheme) {
  const color = colorScheme === "light" ? "#F7F7F8" : "#0B0B0D";
  await page.waitForFunction(({ colorScheme, color }) => document.documentElement.dataset.theme === colorScheme &&
    document.querySelector('meta[name="theme-color"]')?.content === color, { colorScheme, color });
}

async function verifyContrast(page, surface) {
  const { failures, minimum } = await page.evaluate(async (surface) => {
    const root = getComputedStyle(document.documentElement);
    const dark = document.documentElement.dataset.theme === "dark";
    const token = (name) => root.getPropertyValue(name).trim();
    const pixel = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    const parse = (color) => {
      pixel.clearRect(0, 0, 1, 1);
      pixel.fillStyle = color;
      pixel.fillRect(0, 0, 1, 1);
      const [red, green, blue, alpha] = pixel.getImageData(0, 0, 1, 1).data;
      return [red, green, blue, alpha / 255];
    };
    const over = (foreground, background) =>
      foreground.slice(0, 3).map((channel, i) => foreground[3] * channel + (1 - foreground[3]) * background[i]).concat(1);
    // The CSS minifier may shorten tokens to 3/4/8-digit hex or a colour keyword.
    const stops = (paint) => (paint.match(/#[\da-f]{3,8}\b|rgba?\([^)]+\)/gi) ?? [paint.trim()]).map(parse);
    const luminance = (value) => value.slice(0, 3).map((channel, i) => {
      const srgb = channel / 255;
      return (srgb <= .04045 ? srgb / 12.92 : ((srgb + .055) / 1.055) ** 2.4) * [.2126, .7152, .0722][i];
    }).reduce((sum, value) => sum + value, 0);
    const failures = [];
    let minimum = Infinity;
    function check(label, ink, backgrounds) {
      for (const bg of backgrounds) {
        const a = luminance(over(ink, bg)), b = luminance(bg);
        const contrast = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        minimum = Math.min(minimum, contrast);
        if (contrast < 4.5) failures.push(`${label} (${contrast.toFixed(2)}:1)`);
      }
    }
    const style = (selector, pseudo) => getComputedStyle(document.querySelector(selector), pseudo);
    const actual = (selector, colors, pseudo) => check(selector, parse(style(selector, pseudo).color), colors);
    const paint = (selector) => {
      const { backgroundImage, backgroundColor } = style(selector);
      return backgroundImage && backgroundImage !== "none" ? stops(backgroundImage) : [parse(backgroundColor)];
    };
    const layer = (colors, background) => colors.flatMap((color) => background.map((bg) => over(color, bg)));
    const canvas = parse(token("--bg-canvas"));
    const elevated = parse(token("--bg-elevated"));
    const hover = parse(token("--bg-hover"));
    // Read the etched grain's real alpha from the shipped SVG (inlined as a data URI or emitted as an asset).
    const grainSource = token("--glass-grain");
    const matrix = (svg) => svg.match(/type=["']matrix["'][^>]*values=["']([^"']+)["']/)?.[1];
    let grainSvg = decodeURIComponent(grainSource);
    if (!matrix(grainSvg)) grainSvg = await (await fetch(grainSource.match(/url\(\s*["']?([^"')]+)/)[1])).text();
    // The final colour-matrix entry is the constant alpha of every grain speck.
    const grainAlpha = Number(matrix(grainSvg)?.trim().split(/\s+/).at(-1));
    if (!(grainAlpha > 0 && grainAlpha < .2)) throw new Error(`Unexpected glass grain alpha ${grainAlpha}`);
    // A 20px blur and 110% saturation keep black and white at the channel bounds,
    // so test frosted text over the worst backdrop even where a scrim would soften it.
    // The grain speckles span black to white; the worst speck matches the backdrop.
    const worstBackdrop = parse(dark ? "#FFFFFF" : "#000000");
    const grain = [...worstBackdrop.slice(0, 3), grainAlpha];
    const glass = layer([grain], layer([parse(token("--glass-face"))], [worstBackdrop]));
    const glassHover = layer([parse(token("--hover-veil"))], glass);
    const bareTopbarHover = layer([parse(token("--hover-veil"))], [canvas]);
    const cards = stops(token("--card-face"));
    const selection = layer(stops(token("--nav-selection")), glass);
    const thumb = [parse(token("--thumb-face"))];
    const well = (selector, backgrounds) => layer([parse(style(selector).backgroundColor)], backgrounds);
    const dialog = ".dialog[open]";

    function action(selector) {
      const colors = paint(selector);
      const hovered = colors.map((color) =>
        color.map((channel, index) => index === 3 ? channel : Math.min(255, channel * 1.06)));
      actual(selector, [...colors, ...hovered]);
    }
    function dialogChrome() {
      actual(`${dialog} .dialog-header h2`, glass);
      actual(`${dialog} .dialog-header button`, [...glass, ...glassHover]);
    }
    function formControls() {
      actual(`${dialog} label`, glass);
      actual(`${dialog} input`, well(`${dialog} input`, glass));
      action(`${dialog} .primary`);
      actual(`${dialog} .button:not(.primary)`, [...cards, hover]);
    }
    if (surface === "reader") {
      check("Inline code", parse(token("--code-ink")), [canvas, parse(token("--bg-subtle"))]);
      actual(".note-title", [canvas]);
      actual(".prose li", [canvas]);
      actual(".preserved-label", cards);
      actual(".preserved-card", [...cards, hover]);
      actual(".preserved-footer", cards);
      actual(".prose pre code", cards);
      actual(".sync-indicator", [canvas, ...glass, ...bareTopbarHover, ...glassHover]);
      actual(".breadcrumb", [canvas, ...glass]);
      actual(".topbar .icon-button", [canvas, ...glass, ...bareTopbarHover, ...glassHover]);
      actual(".thumb-dock .dock-edit", [...glass, ...glassHover]);
      action(".dock-capture");
      check("Prose links", parse(token("--accent-text")), [canvas, elevated]);
    } else if (surface === "tasks") {
      actual(".todo:has(input:not(:checked)) .todo-text", [canvas]);
      actual(".todo:has(input:checked) .todo-text", [canvas]);
      check("Checked task mark", parse(style(".todo input:checked + svg").stroke),
        [parse(style(".todo input:checked", "::before").backgroundColor)]);
    } else if (surface === "drawer") {
      for (const hue of ["blue", "green", "amber", "rose"]) {
        check(`--hue-${hue}`, parse(token(`--hue-${hue}`)), [...glass, ...glassHover, ...selection, ...cards, hover]);
      }
      const glyph = (name) => {
        const value = Number(token(name).match(/invert\(([\d.]+)\)/)[1]) * 255;
        return [value, value, value, 1];
      };
      check("Notion glyph", glyph("--notion-glyph"), [...glass, ...glassHover]);
      check("Notion glyph current", glyph("--notion-glyph-current"), selection);
      actual(".workspace-name", glass);
      actual(".sidebar-search button", [...well(".sidebar-search button", glass), ...glassHover]);
      actual(".tree-link:not([aria-current])", [...glass, ...glassHover]);
      actual(".tree-link:not([aria-current]) .page-icon", [...glass, ...glassHover]);
      actual(".tree-link[aria-current]", selection);
      actual(".tree-link[aria-current] .page-icon", selection);
      actual(".theme-toggle", [...glass, ...glassHover]);
      actual(".sidebar-header .capture-trigger", [...glass, ...glassHover]);
      actual(".sidebar-footer > button:last-child", [...glass, ...glassHover]);
    } else if (surface === "capture") {
      dialogChrome();
      formControls();
      actual(".capture-form label .muted", glass);
      actual(".capture-form input", well(".capture-form input", glass), "::placeholder");
      actual(".capture-form textarea", well(".capture-form textarea", glass));
      actual(".capture-form select", [...well(".capture-form select", glass), hover]);
      const chipFill = parse(style(".inbox-chip", "::before").backgroundColor);
      actual(".inbox-chip", layer([chipFill], [...glass, ...glassHover]));
    } else if (surface === "actions") {
      dialogChrome();
      actual(".action-page-title", glass);
      actual(".page-actions-list button", [...glass, ...glassHover]);
      actual(".page-actions-list .danger", [...glass, ...glassHover]);
    } else if (surface === "rename") {
      dialogChrome();
      formControls();
    } else if (surface === "search") {
      dialogChrome();
      actual(".search-field input", well(".search-field input", glass), "::placeholder");
      actual(".search-field > svg", well(".search-field input", glass));
      actual(".search-heading", glass);
      actual(".search-results li[aria-selected='true'] strong", selection);
      actual(".search-results li[aria-selected='true'] small", selection);
      actual(".search-results li[aria-selected='false'] strong", [...glass, ...glassHover]);
      actual(".search-results li[aria-selected='false'] small", [...glass, ...glassHover]);
    } else if (surface === "desktop") {
      actual(".sidebar-search kbd", [...well(".sidebar-search button", glass), ...glassHover]);
      actual(".mode-track > span:nth-child(2)", thumb);
      actual(".mode-track > span:nth-child(3)", [...well(".mode-track", [...glass, canvas]), ...glassHover, ...bareTopbarHover]);
      actual(".page-menu-items button", [...glass, ...glassHover]);
      actual(".page-menu-items .danger", [...glass, ...glassHover]);
    }
    return { failures, minimum };
  }, surface);
  assert.deepEqual(failures, [], `WCAG AA contrast failures in ${surface}`);
  return minimum;
}

async function verifyGlassContrast(page) {
  await button(page, "Open navigation").tap();
  const publicSection = treeLink(page, "3. Public (CMS)");
  if (await button(navigation(page), "Expand 3. Public (CMS)").count()) {
    await button(navigation(page), "Expand 3. Public (CMS)").tap();
  }
  assert(await publicSection.isVisible());
  await treeLink(page, "Protocols").tap();
  await heading(page, "Protocols").waitFor();
  const dock = page.getByRole("group", { name: "Note shortcuts" });
  const minimum = {};
  for (const scheme of ["light", "dark"]) {
    const ratios = [];
    await page.emulateMedia({ colorScheme: scheme });
    await verifyTheme(page, scheme);
    await page.waitForFunction(() => document.querySelector(".dock-edit").getAnimations().length === 0);
    ratios.push(await verifyContrast(page, "reader"));
    await button(page, "Open navigation").tap();
    ratios.push(await verifyContrast(page, "drawer"));
    await treeLink(page, "Protocols").press("Shift+F10");
    ratios.push(await verifyContrast(page, "actions"));
    await button(page.getByRole("dialog", { name: "Page Actions" }), "Rename page").tap();
    const rename = page.getByRole("dialog", { name: "Rename page" });
    await rename.getByLabel("Page title").fill("A new title");
    ratios.push(await verifyContrast(page, "rename"));
    await button(rename, "Cancel").tap();
    await closeNavigation(page).tap();
    await button(dock, "Quick Capture").tap();
    ratios.push(await verifyContrast(page, "capture"));
    await button(page.getByRole("dialog", { name: "Quick Capture" }), "Cancel").tap();
    await button(dock, "Search notes").tap();
    await page.locator(".search-results li[aria-selected='false'] small").first().waitFor();
    ratios.push(await verifyContrast(page, "search"));
    await button(page.getByRole("dialog", { name: "Search notes" }), "Close").tap();
    await button(page, "Open navigation").tap();
    const expandInbox = button(navigation(page), "Expand 1. Inbox");
    if (await expandInbox.count()) await expandInbox.tap();
    await openNote(page, "To Do");
    ratios.push(await verifyContrast(page, "tasks"));
    await openNote(page, "Protocols");
    minimum[scheme] = Math.min(...ratios);
  }
  await page.setViewportSize(desktop.viewport);
  await button(page, "Hide sidebar").waitFor();
  await button(page, "Page options").click();
  for (const scheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: scheme });
    await verifyTheme(page, scheme);
    await page.waitForFunction(() => document.querySelector(".mode-switch").getAnimations({ subtree: true }).length === 0);
    minimum[scheme] = Math.min(minimum[scheme], await verifyContrast(page, "desktop"));
  }
  console.log(`PASS glass text contrast (light ${minimum.light}:1, dark ${minimum.dark}:1 minimum)`);
}

async function verifyIcon(page, { src, type, sizes }) {
  const response = await page.request.get(src);
  assert.equal(response.status(), 200, src);
  assert.equal(response.headers()["content-type"]?.split(";")[0], type, src);
  const bytes = await response.body();
  const size = await page.evaluate(async (url) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    return `${image.naturalWidth}x${image.naturalHeight}`;
  }, `data:${type};base64,${bytes.toString("base64")}`);
  assert.notEqual(size, "0x0", src);
  if (sizes !== "any") assert(sizes.split(/\s+/).includes(size), `${src}: decoded ${size}, manifest lists ${sizes}`);
}

async function verifyPwa(page) {
  const manifest = await json(page.request, "/manifest.webmanifest");
  assert.equal(await page.locator('link[rel="manifest"]').getAttribute("href"), "/manifest.webmanifest");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.theme_color, "#F7F7F8");
  assert.equal(manifest.background_color, "#F7F7F8");
  assert(manifest.icons.some(({ type }) => type === "image/svg+xml"), "Missing SVG icon");
  assert(manifest.icons.some(({ sizes, type }) => sizes === "192x192" && type === "image/png"), "Missing 192px PNG icon");
  assert(manifest.icons.some(({ sizes, type, purpose }) => sizes === "512x512" && type === "image/png" && purpose === "any"), "Missing standard 512px PNG icon");
  assert(manifest.icons.some(({ sizes, type, purpose }) => sizes === "512x512" && type === "image/png" && purpose === "maskable"), "Missing maskable 512px PNG icon");
  for (const icon of manifest.icons) await verifyIcon(page, icon);
  const appleTouchIcon = await page.locator('link[rel="apple-touch-icon"]').getAttribute("href");
  await verifyIcon(page, { src: appleTouchIcon, type: "image/png", sizes: "180x180" });
  await page.waitForFunction(async () => {
    const registration = await navigator.serviceWorker.ready;
    return registration.active?.state === "activated" &&
      new URL(registration.active.scriptURL).pathname === "/sw.js" && !!navigator.serviceWorker.controller;
  });
  const shellIcons = [...manifest.icons.map(({ src }) => src), appleTouchIcon];
  const cachedIcons = await page.evaluate(async (paths) => {
    const cache = await caches.open("notion-lite-shell-v3");
    return (await Promise.all(paths.map((path) => cache.match(path)))).filter(Boolean).length;
  }, shellIcons);
  assert.equal(cachedIcons, shellIcons.length, "The versioned offline shell must contain every new icon");
  const [tree] = await Promise.all([
    waitForResponse(page, "GET", "/api/tree"), page.evaluate(async () => (await fetch("/api/tree")).status),
  ]);
  assert.equal(tree.status(), 200, "The controlled page can still reach the authenticated API");
  assert.equal(tree.fromServiceWorker(), false, "The service worker must bypass the workspace API");
}

async function verifyTree(page) {
  const tree = navigation(page).locator(".workspace-tree");
  await treeLink(page, "3. Public (CMS)").waitFor();
  const roots = tree.locator(":scope > li > .tree-row .tree-title");
  assert.deepEqual(await roots.allTextContents(), [...sections.keys()]);
  for (const [title, children] of sections) {
    const branch = tree.locator(":scope > li").filter({ has: page.getByRole("link", { name: title, exact: true }) });
    const expand = button(branch, `Expand ${title}`);
    if (await expand.isVisible()) await expand.click();
    assert.deepEqual((await branch.locator(":scope > .tree-disclosure > .tree-clip > ul > li > .tree-row .tree-title").allTextContents()).sort(), [...children].sort());
  }
  for (const [title, child] of [["Buying Guides", keyboardTitle], ["Essays & Ideas", essayTitle]]) {
    const expand = button(navigation(page), `Expand ${title}`);
    if (await expand.isVisible()) await expand.click();
    await treeLink(page, child).waitFor();
  }
  const iconX = async (title) => (await treeLink(page, title).locator(".page-icon, .tree-icon-img, .tree-emoji").boundingBox()).x;
  const parentX = await iconX("Buying Guides");
  assert.equal(await iconX("Archive Notes"), parentX, "Sibling note icons should align");
  assert.equal(await iconX(keyboardTitle), parentX + 16, "Child note icons should indent by 16px");
  if (page.viewportSize().width < 900) {
    const disclosure = await button(navigation(page), "Collapse Buying Guides").boundingBox();
    assert(disclosure.width >= 44 && disclosure.height >= 44, "Mobile disclosure needs a 44px touch target");
    const title = treeLink(page, keyboardTitle).locator(".tree-title");
    assert(await title.evaluate((element) => element.scrollWidth <= element.clientWidth), "The keyboard note title should fit the Pixel 7 drawer");
  }
}

async function openNote(page, title) {
  if (await button(page, "Open navigation").isVisible()) await button(page, "Open navigation").click();
  await treeLink(page, title).click();
  await heading(page, title).waitFor();
}

async function verifyImages(page) {
  const [old, metadata, asset] = await Promise.all([
    waitForResponse(page, "GET", expiredAsset),
    waitForResponse(page, "GET", imagePath),
    page.waitForResponse((response) => response.url().startsWith(`${baseURL}${imagePath}?asset=1&token=`)),
    openNote(page, "Reflections"),
  ]);
  assert.equal(old.status(), 403);
  assert.equal(metadata.status(), 200);
  assert.equal(asset.url(), baseURL + (await metadata.json()).url);
  assert.equal(asset.status(), 200);
  assert.match(asset.headers()["content-type"], /^image\/svg\+xml\b/);
  await page.waitForFunction(() => {
    const images = [...document.querySelectorAll(".note img")];
    return images.length === 2 && images.every((image) => image.complete && image.naturalWidth > 0);
  });
}

async function verifyReading(page) {
  for (const title of ["Tools", essayTitle, "To Do", "Reflections"]) {
    if (title === "Reflections") await verifyImages(page);
    else await openNote(page, title);
    if (title === "Tools") assert.equal(await note(page).locator("pre code").count(), 2);
    if (title === essayTitle) await note(page).getByRole("link", { name: "web performance notes" }).waitFor();
    const { scrollWidth, clientWidth, noteWidth, noteClient } = await page.evaluate(() => {
      const root = document.documentElement;
      const note = document.querySelector(".note-scroll");
      return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth, noteWidth: note.scrollWidth, noteClient: note.clientWidth };
    });
    assert(scrollWidth <= clientWidth && noteWidth <= noteClient,
      `Horizontal overflow in ${title} at ${page.viewportSize().width}px (${scrollWidth}/${clientWidth}, note ${noteWidth}/${noteClient})`);
  }
}

async function verifyDrawer(page) {
  await openNote(page, essayTitle);
  const scroll = page.locator(".note-scroll");
  await scroll.evaluate((element) => { element.scrollTop = Math.min(350, element.scrollHeight - element.clientHeight - 60); });
  await page.locator('.topbar[data-scrolled="true"]').waitFor();
  await page.waitForFunction(() => {
    const dock = document.querySelector('.thumb-dock[data-hidden="true"]');
    return dock && getComputedStyle(dock).opacity === "0" && dock.inert;
  });
  const start = await scroll.evaluate((element) => {
    element.scrollTop -= 30;
    return element.scrollTop;
  });
  assert(start > 0, "Expected the mobile essay to scroll");
  const scrollTop = () => scroll.evaluate((element) => element.scrollTop);
  await button(page, "Edit note").tap();
  assert.equal(await scrollTop(), start, "Entering Edit mode moved the note");
  await button(page, "Done editing").tap();
  assert.equal(await scrollTop(), start, "Returning to Read mode moved the note");
  const open = button(page, "Open navigation");
  const close = closeNavigation(page);
  const dismissals = [
    () => page.keyboard.press("Escape"),
    () => page.locator(".drawer-scrim[data-open=true]").tap({ position: { x: 400, y: 240 } }),
    () => close.tap(),
  ];
  for (const dismiss of dismissals) {
    await open.tap();
    await close.waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Close navigation");
    await page.waitForFunction(() => {
      const style = getComputedStyle(document.querySelector(".thumb-dock"));
      return style.opacity === "0" && style.pointerEvents === "none";
    });
    assert.equal(await button(page, "Quick Capture").count(), 1, "Only the drawer capture action should be accessible");
    await dismiss();
    await open.waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Open navigation");
    assert.equal(await scrollTop(), start, "Opening or dismissing navigation moved the note");
  }
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".thumb-dock")).opacity === "1");
  await openNote(page, "To Do");
  assert.equal(await scrollTop(), 0, "Opening another note should reset scroll");
  await openNote(page, essayTitle);
  assert.equal(await scrollTop(), 0, "Reopening a previously scrolled note should start at the top");
}

async function verifyModalityAndTheme(page) {
  await verifyTheme(page, "light");
  const link = treeLink(page, "Reflections");
  await link.click();
  assert.equal(await link.evaluate((element) => document.activeElement === element && getComputedStyle(element).outlineStyle === "none"),
    true, "A tree link should take pointer focus without a focus ring");
  const theme = (preference) => button(page, `${preference} theme`).filter({ hasText: preference });
  await theme("System").click();
  await verifyTheme(page, "dark");
  assert.equal(await page.locator("html").getAttribute("data-input-modality"), "pointer");
  assert.equal(await theme("Dark").evaluate((element) => getComputedStyle(element).outlineStyle), "none");
  await page.keyboard.press("Tab");
  assert.equal(await page.locator("html").getAttribute("data-input-modality"), "keyboard");
  assert.equal(await page.locator(":focus").evaluate((element) => getComputedStyle(element).outlineWidth), "2px");
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await page.locator("html").evaluate((element) => parseFloat(getComputedStyle(element).getPropertyValue("--dur-ui"))), 0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await theme("Dark").click();
  await verifyTheme(page, "light");
  await theme("Light").click();
  await theme("System").waitFor();
  await page.emulateMedia({ colorScheme: "dark" });
  await verifyTheme(page, "dark");
}

async function expandAll(page) {
  const expanded = [];
  for (;;) {
    // Parents precede their descendants, so the first collapsed control is always reachable.
    const collapsed = navigation(page).locator('button.disclosure[aria-expanded="false"]');
    if (!(await collapsed.count())) return expanded;
    const control = collapsed.first();
    expanded.push((await control.getAttribute("aria-label")).replace(/^Expand /, ""));
    await control.click();
  }
}

async function collapseAll(page, titles) {
  for (const title of titles.toReversed()) await button(navigation(page), `Collapse ${title}`).click();
}

const corners = (locator) => locator.evaluate((element) => {
  const style = getComputedStyle(element);
  return [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius];
});

const innerCorners = Array(4).fill("12px");
const shellCorners = Array(4).fill("18px");

async function expectRadius(label, locator, expected = innerCorners) {
  assert.deepEqual(await corners(locator), expected, `${label} should have corners ${expected.join(", ")}`);
}

async function verifyRadii(page) {
  await expectRadius("Desktop sidebar", page.locator(".sidebar"), Array(4).fill("0px"));
  await openNote(page, "Tools");
  for (const [label, selector] of [
    ["Top bar buttons", ".topbar .icon-button"], ["Sidebar search", ".sidebar-search button"],
    ["Active tree row", ".tree-row[data-current='true']"], ["Tree rows", ".tree-row:not([data-current='true'])"],
    ["Tree links", ".tree-link"], ["Read/Edit switch", ".mode-track"], ["Theme switch", ".theme-track"],
    ["Footer buttons", ".sidebar-footer .icon-button"], ["Code blocks", ".prose pre"],
  ]) await expectRadius(label, page.locator(selector).first());
  await openNote(page, "Protocols");
  await expectRadius("Preserved cards", note(page).locator(".preserved-card").first());
  await button(page, "Page options").click();
  await expectRadius("Page menu", page.locator(".page-menu-items"), shellCorners);
  await expectRadius("Page menu items", page.locator(".page-menu-items button").first());
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  const search = page.getByRole("dialog", { name: "Search notes" });
  await search.waitFor();
  await expectRadius("Dialogs", search, shellCorners);
  await expectRadius("Inputs", search.getByRole("combobox", { name: "Search notes" }));
  await expectRadius("Search results", search.getByRole("option").first());
  await page.keyboard.press("Escape");
  await search.waitFor({ state: "detached" });
  await button(page, "Edit note").click();
  await expectRadius("Desktop formatting bar", page.locator(".formatting-bar"), shellCorners);
  await expectRadius("Formatting buttons", page.locator(".formatting-bar .icon-button").first());
  await button(page, "Done editing").click();
}

async function verifyFrostedRows(hovered, selected) {
  await hovered.hover();
  const alphas = await hovered.evaluate(async (row) => {
    await Promise.all(row.getAnimations().map(({ finished }) => finished));
    const current = row.closest(".workspace-tree").querySelector('.tree-row[data-current="true"]');
    return [row, current].map((element) => {
      const paint = getComputedStyle(element).backgroundColor;
      return Number(/^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)$/.exec(paint)?.[1]);
    });
  });
  assert(alphas[0] > 0 && alphas[0] < alphas[1] && alphas[1] < 1,
    `Hovered and selected rows should use distinct translucent fills (alpha ${alphas.join(", ")})`);
  const { railEnd, badgeStart } = await selected.evaluate((row) => {
    const rail = getComputedStyle(row, "::before");
    const disclosure = getComputedStyle(row.querySelector("button.disclosure"), "::after");
    return { railEnd: parseFloat(rail.left) + parseFloat(rail.width), badgeStart: parseFloat(disclosure.left) };
  });
  assert(railEnd < badgeStart, "The current rail should clear the hover badge");
}

async function verifyChromeEtch(page) {
  const read = () => page.evaluate(() => ({
    chrome: getComputedStyle(document.querySelector(".workspace-name")).textShadow,
    chromeIcon: getComputedStyle(document.querySelector(".topbar .sidebar-toggle svg")).filter,
    note: getComputedStyle(document.querySelector(".note-title")).textShadow,
  }));
  const etch = await read();
  assert.notEqual(etch.chrome, "none", "Frosted text should have an etched edge");
  assert.match(etch.chromeIcon, /drop-shadow/, "Frosted icons should have an etched edge");
  assert.equal(etch.note, "none", "Note text should retain normal rendering");
  await page.emulateMedia({ forcedColors: "active" });
  assert.deepEqual(await read(), { chrome: "none", chromeIcon: "none", note: "none" });
  await page.emulateMedia({ forcedColors: "none" });
}

async function verifyMenuIcon(page) {
  const icon = page.locator(".topbar .menu-icon");
  const transitions = () => icon.evaluate((element) => element.getAnimations({ subtree: true })
    .filter((animation) => animation.transitionProperty === "transform").length);
  const settle = () => icon.evaluate((element) =>
    Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)).then(() => true));
  const offCentre = () => icon.evaluate((element) => {
    const frame = element.getBoundingClientRect();
    const [top, , bottom] = [...element.querySelectorAll("path")].map((path) => path.getBoundingClientRect());
    return Math.max(...[top, bottom].flatMap((box) => [
      Math.abs(box.x + box.width / 2 - frame.x - frame.width / 2), Math.abs(box.y + box.height / 2 - frame.y - frame.height / 2),
    ]));
  });
  assert.equal(await icon.getAttribute("data-open"), "true", "The desktop toggle shows an X while the sidebar is open");
  await settle();
  assert(await offCentre() < .5, "Both X bars must cross at the icon centre");
  for (const [name, open] of [["Hide sidebar", "false"], ["Show sidebar", "true"]]) {
    await button(page, name).click();
    assert.equal(await icon.getAttribute("data-open"), open);
    assert(await transitions() >= 2, `${name} should morph the menu icon with a transform transition`);
    await settle();
  }
  assert(await offCentre() < .5);
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [name, open] of [["Hide sidebar", "false"], ["Show sidebar", "true"]]) {
    await button(page, name).click();
    assert.equal(await icon.getAttribute("data-open"), open);
    assert.equal(await icon.evaluate((element) => element.getAnimations({ subtree: true }).length), 0,
      "Reduced motion must switch the menu icon without animation");
  }
  await page.emulateMedia({ reducedMotion: "no-preference" });
}

async function verifyDesktopScroll(page) {
  await page.setViewportSize({ width: 1440, height: 700 });
  await openNote(page, essayTitle);
  const expanded = await expandAll(page);
  const geometry = await page.evaluate(() => {
    const box = (selector) => document.querySelector(selector).getBoundingClientRect();
    const tree = document.querySelector(".sidebar-scroll");
    return {
      viewport: innerHeight, sidebar: box(".sidebar").height, main: box(".workspace-main").height,
      footer: box(".sidebar-footer").bottom, overflow: tree.scrollHeight - tree.clientHeight,
      document: document.documentElement.scrollHeight,
    };
  });
  assert(Math.abs(geometry.sidebar - geometry.viewport) < .5, `Sidebar must fit the viewport: ${JSON.stringify(geometry)}`);
  assert(Math.abs(geometry.main - geometry.viewport) < .5, `Workspace must fit the viewport: ${JSON.stringify(geometry)}`);
  assert(geometry.footer <= geometry.viewport + .5, "The sidebar footer must stay on screen");
  assert(geometry.overflow > 0, "The fully expanded tree should overflow its scroller");
  assert(geometry.document <= geometry.viewport, "The document itself must not scroll");
  for (const selector of [".sidebar-scroll", ".note-scroll"]) {
    const box = await page.locator(selector).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 480);
    await page.waitForFunction((selector) => document.querySelector(selector).scrollTop > 0, selector);
  }
  await page.evaluate(() => { document.querySelector(".sidebar-scroll").scrollTop = 0; });
  await collapseAll(page, expanded);
  await page.setViewportSize(desktop.viewport);
}

async function verifyMobileScroll(page) {
  const cdp = await page.context().newCDPSession(page);
  // A finger that drags and then rests before lifting scrolls without a fling, so the next tap is never swallowed.
  const drag = async (x, from, to) => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: from, id: 1 }] });
    for (let step = 1; step <= 20; step++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: from + (to - from) * step / 20, id: 1 }] });
      await delay(16);
    }
    for (let rest = 0; rest < 4; rest++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + rest % 2, y: to, id: 1 }] });
      await delay(40);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  // Chrome swallows a tap that lands during fling momentum, so wait for the scroller to come to rest.
  const settle = (selector) => page.waitForFunction((selector) => new Promise((done) => {
    const element = document.querySelector(selector);
    const start = element.scrollTop;
    setTimeout(() => done(element.scrollTop > 0 && element.scrollTop === start), 250);
  }), selector);
  await openNote(page, "To Do");
  await openNote(page, essayTitle);
  assert.equal(await page.locator(".note-scroll").evaluate((element) => element.scrollTop), 0);
  await drag(206, 700, 300);
  await settle(".note-scroll");
  await expectRadius("Thumb dock", page.locator(".thumb-dock"), shellCorners);
  await expectRadius("Thumb dock buttons", page.locator(".thumb-dock .icon-button").first());

  await button(page, "Open navigation").tap();
  await closeNavigation(page).waitFor();
  await page.waitForFunction(() => Math.abs(document.querySelector(".sidebar").getBoundingClientRect().x) < .1);
  const expanded = await expandAll(page);
  await expectRadius("Mobile drawer", page.locator(".sidebar"), ["0px", "18px", "18px", "0px"]);
  const geometry = await page.evaluate(() => {
    const tree = document.querySelector(".sidebar-scroll");
    tree.scrollTop = 0;
    return { viewport: innerHeight, drawer: document.querySelector(".sidebar").getBoundingClientRect().height, overflow: tree.scrollHeight - tree.clientHeight };
  });
  assert(Math.abs(geometry.drawer - geometry.viewport) < .5 && geometry.overflow > 0, `Drawer tree must scroll inside the viewport: ${JSON.stringify(geometry)}`);
  await drag(150, 760, 260);
  await settle(".sidebar-scroll");
  await page.evaluate(() => { document.querySelector(".sidebar-scroll").scrollTop = 0; });
  await collapseAll(page, expanded);
  await closeNavigation(page).tap();
  await button(page, "Open navigation").waitFor();
  await cdp.detach();
}

async function capture(page, name, clip) {
  if (!screenshots) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: resolve(screenshots, `${name}.png`), animations: "disabled", scale: "device", clip });
}

async function verifyFormatting(page) {
  await openNote(page, "To Do");
  await button(page, "Edit note").tap();
  const bar = page.getByRole("group", { name: "Markdown formatting" });
  await bar.waitFor();
  const controls = bar.getByRole("button");
  assert.equal(await controls.count(), 10);
  for (const control of await controls.all()) {
    const box = await control.boundingBox();
    assert(box && box.width >= 44 && box.height >= 44, `${await control.getAttribute("aria-label")} must have a 44×44px hit area`);
  }
  const field = page.getByRole("textbox", { name: "Markdown", exact: true });
  const original = await field.inputValue();
  const selection = "Back up travel photos";
  const start = original.indexOf(selection);
  assert(start >= 0, "Expected a known Markdown selection");
  await field.focus();
  await field.evaluate((element, { start, length }) => element.setSelectionRange(start, start + length), { start, length: selection.length });
  await button(bar, "Bold").tap();
  assert.equal(await field.inputValue(), original.replace(selection, `**${selection}**`));
  await page.waitForFunction(({ start, length }) => {
    const element = document.activeElement;
    return element instanceof HTMLTextAreaElement && element.selectionStart === start && element.selectionEnd === start + length;
  }, { start: start + 2, length: selection.length });
  await field.fill(original);
  await button(bar, "Done editing").tap();
  await saved(page);
}

async function verifyMobileMotion(page) {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, ...points) => cdp.send("Input.dispatchTouchEvent", {
    type, touchPoints: points.map(([x, y], id) => ({ x, y, id })),
  });
  const drawer = page.locator(".sidebar");
  const open = button(page, "Open navigation");
  const close = closeNavigation(page);
  const dock = page.getByRole("group", { name: "Note shortcuts" });
  const press = (control) => control.tap();
  const pointerFocus = async (control) => {
    assert.equal(await page.locator("html").getAttribute("data-input-modality"), "pointer");
    assert.equal(await control.evaluate((element) => getComputedStyle(element).outlineStyle), "none");
  };
  const trackedProgress = () => page.locator(".app-shell").evaluate((element) =>
    Number(element.style.getPropertyValue("--drawer-progress")));

  await touch("touchStart", [12, 440]);
  await touch("touchMove", [160, 440]);
  await touch("touchEnd");
  await open.waitFor();

  await openNote(page, "Tools");
  const pre = note(page).locator("pre").first();
  const code = await pre.boundingBox();
  const startLeft = await pre.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
    return element.scrollLeft;
  });
  assert(startLeft > 0, "The fixture must have horizontal code overflow");
  const codeY = Math.round(code.y + code.height / 2);
  await touch("touchStart", [90, codeY]);
  await touch("touchMove", [150, codeY]);
  await touch("touchMove", [210, codeY]);
  await touch("touchEnd");
  await page.waitForFunction((left) => document.querySelector(".prose pre").scrollLeft < left, startLeft);
  await open.waitFor();
  await openNote(page, "To Do");
  await page.waitForFunction(() => document.querySelector(".sidebar").getBoundingClientRect().right <= .1);

  await touch("touchStart", [65, 440]);
  await touch("touchMove", [175, 440]);
  assert(Math.abs(await trackedProgress() - 110 / 312) < .015, "Drawer should follow the finger 1:1");
  const [drawerX, scrimOpacity, canvasX] = await page.evaluate(() => [
    document.querySelector(".sidebar").getBoundingClientRect().x,
    Number(getComputedStyle(document.querySelector(".drawer-scrim")).opacity),
    document.querySelector(".workspace-main").getBoundingClientRect().x,
  ]);
  assert(Math.abs(drawerX + 202) < 2 && Math.abs(scrimOpacity - 110 / 312) < .02 && canvasX > 3,
    "The drawer, scrim and canvas should move together");
  await touch("touchCancel");
  await page.waitForFunction(() => document.querySelector(".sidebar").getBoundingClientRect().right <= .1);
  await open.waitFor();

  await touch("touchStart", [65, 440]);
  await touch("touchMove", [165, 440]);
  await touch("touchStart", [165, 440], [100, 490]);
  await touch("touchEnd");
  assert.equal(await trackedProgress(), 0, "Adding a touch must cancel the drag and clear progress");
  await page.waitForFunction(() => document.querySelector(".sidebar").getBoundingClientRect().right <= .1);

  await touch("touchStart", [65, 440]);
  await touch("touchMove", [100, 440]);
  await touch("touchEnd");
  await close.waitFor();
  await page.waitForFunction(() => Math.abs(document.querySelector(".sidebar").getBoundingClientRect().x) < .1);
  await pointerFocus(close);

  const expand = button(navigation(page), "Collapse 1. Inbox");
  const branch = treeLink(page, "1. Inbox").locator("xpath=../..").locator(":scope > .tree-disclosure");
  const child = treeLink(page, "To Do");
  const childIndent = await child.evaluate((element) =>
    element.getBoundingClientRect().x - element.closest(".tree-disclosure").previousElementSibling.querySelector("a").getBoundingClientRect().x);
  assert(Math.abs(childIndent - 16) < .01);
  await branch.evaluate((element) => {
    const observer = new MutationObserver(() => {
      if (element.dataset.expanded !== "false") return;
      observer.disconnect();
      element.dataset.exitObserved = String(element.inert && element.getBoundingClientRect().height > 0 &&
        element.getAnimations().some((animation) => animation.transitionProperty === "grid-template-rows"));
    });
    observer.observe(element, { attributes: true, attributeFilter: ["data-expanded"] });
  });
  await expand.focus();
  await expand.press("Enter");
  await page.waitForFunction(() => document.querySelector('.tree-disclosure[data-exit-observed]'));
  assert.equal(await branch.getAttribute("data-exit-observed"), "true",
    "Collapsing must make the subtree inert at the start of the grid transition");
  assert.equal(await branch.evaluate((element) => {
    const link = element.querySelector("a");
    link.focus();
    return document.activeElement === link;
  }), false, "Collapsed tree links must skip focus");
  await branch.evaluate(async (element) => { await Promise.all(element.getAnimations().map((animation) => animation.finished)); });
  assert.equal(await branch.evaluate((element) => element.getBoundingClientRect().height), 0);
  await button(navigation(page), "Expand 1. Inbox").press("Enter");
  assert.equal(await branch.evaluate((element) => element.inert), false);
  await child.tap();
  await heading(page, "To Do").waitFor();
  await pointerFocus(open);

  await press(open);
  await close.waitFor();
  await page.waitForFunction(() => Math.abs(document.querySelector(".sidebar").getBoundingClientRect().x) < .1);
  await touch("touchStart", [240, 430]);
  await touch("touchMove", [136, 430]);
  assert(Math.abs(await trackedProgress() - (1 - 104 / 312)) < .015, "Closing should also follow the finger 1:1");
  await touch("touchEnd");
  await open.waitFor();
  assert.equal(await drawer.getAttribute("data-open"), "false");
  await page.waitForFunction(() => document.querySelector(".sidebar").getBoundingClientRect().right <= .1);

  // Hold a real opening transition mid-flight so scheduler timing cannot move the starting point.
  await open.press("Enter");
  await close.waitFor();
  const partial = await drawer.evaluate((element) => {
    const transition = element.getAnimations().find((animation) => animation.transitionProperty === "transform");
    if (!transition) throw new Error("Expected the opening transform to be in flight");
    transition.pause();
    transition.currentTime = 42;
    const bounds = element.getBoundingClientRect();
    return bounds.right / bounds.width;
  });
  assert(partial > .15 && partial < .85);
  await touch("touchStart", [180, 340]);
  await touch("touchMove", [155, 340]);
  await page.locator(".app-shell[data-drawer-dragging]").waitFor();
  assert(Math.abs(await trackedProgress() - (partial - 25 / 312)) < .02);
  await touch("touchMove", [65, 340]);
  await touch("touchEnd");
  await open.waitFor();
  await page.waitForFunction(() => document.querySelector(".sidebar").getBoundingClientRect().right <= .1 &&
    new DOMMatrixReadOnly(getComputedStyle(document.querySelector(".workspace-main")).transform).isIdentity);

  const readTitle = await heading(page, "To Do").boundingBox();
  const prose = note(page).getByText("This week", { exact: true });
  const point = await prose.boundingBox();
  await page.touchscreen.tap(point.x + 32, point.y + 10);
  await page.touchscreen.tap(point.x + 32, point.y + 10);
  const input = page.getByRole("textbox", { name: "Markdown", exact: true });
  const title = page.getByRole("textbox", { name: "Note title" });
  await input.waitFor();
  assert(await input.evaluate((element) => document.activeElement === element), "Double-tap should focus Markdown immediately");
  await pointerFocus(input);
  await title.tap();
  await pointerFocus(title);
  const editTitle = await title.boundingBox();
  assert(Math.abs(readTitle.x - editTitle.x) < 1 && Math.abs(readTitle.y - editTitle.y) < 1 &&
    Math.abs(readTitle.height - editTitle.height) < 1,
    `Read and Edit title geometry differs: ${JSON.stringify({ readTitle, editTitle })}`);

  const original = await input.inputValue();
  for (const [current, expected] of [
    ["- item", "- item\n- "], ["* item", "* item\n- "], ["- [ ] task", "- [ ] task\n- [ ] "],
    ["- [x] task", "- [x] task\n- [ ] "], ["9. item", "9. item\n10. "], ["> quote", "> quote\n> "],
    ["above\n- ", "above\n"], ["above\n- [ ] ", "above\n"], ["```md\n- example", "```md\n- example\n"],
  ]) {
    await input.fill(current);
    await input.press("End");
    await input.press("Enter");
    assert.equal(await input.inputValue(), expected, `Smart Enter after ${JSON.stringify(current)}`);
    assert.equal(await input.evaluate((element) => element.selectionStart), expected.length);
  }
  const continuedTask = "- [x] task\n- [ ] ";
  await input.fill("- [x] task");
  await input.press("End");
  await Promise.all([waitForResponse(page, "PATCH", "/api/pages/page-todo"), input.press("Enter")]);
  await saved(page);
  assert.equal(await input.inputValue(), continuedTask, "Syncing should preserve the new task prefix and caret");
  assert.equal(await input.evaluate((element) => element.selectionStart), continuedTask.length);
  await input.fill(original);
  await button(page.getByRole("group", { name: "Markdown formatting" }), "Done editing").tap();
  await heading(page, "To Do").waitFor();
  await saved(page);

  const captureButton = button(dock, "Quick Capture");
  await captureButton.tap();
  const sheet = page.getByRole("dialog", { name: "Quick Capture" });
  await sheet.waitFor();
  await page.waitForFunction(() => Math.abs(document.querySelector(".dialog[open]").getBoundingClientRect().bottom - innerHeight) < 1);
  await expectRadius("Mobile sheet", sheet, ["18px", "18px", "0px", "0px"]);
  await expectRadius("Capture title", sheet.getByRole("textbox", { name: "Title" }));
  await expectRadius("Capture Markdown", sheet.getByRole("textbox", { name: "Note (optional)" }));
  await expectRadius("Capture destination", sheet.getByRole("combobox", { name: "Save to" }));
  await pointerFocus(sheet.getByRole("textbox", { name: "Title" }));
  await sheet.getByRole("combobox", { name: "Save to" }).dispatchEvent("pointerdown", { pointerType: "touch", bubbles: true });
  await sheet.getByRole("combobox", { name: "Save to" }).focus();
  await pointerFocus(sheet.getByRole("combobox", { name: "Save to" }));
  const sheetTop = (await sheet.boundingBox()).y;
  const grabber = await sheet.locator(".sheet-grabber").boundingBox();
  const x = Math.round(grabber.x + grabber.width / 2);
  const y = Math.round(grabber.y + grabber.height / 2);
  await touch("touchStart", [x, y]);
  await touch("touchMove", [x, y + 120]);
  assert(Math.abs((await sheet.boundingBox()).y - sheetTop - 120) < 3, "Sheet header should drag the sheet 1:1");
  await touch("touchEnd");
  assert.equal(await sheet.getAttribute("data-closing"), "true");
  await sheet.waitFor({ state: "detached" });
  await pointerFocus(captureButton);
  await cdp.detach();

  const options = button(page, "Page options");
  await options.click();
  await pointerFocus(options);
  const menu = page.locator(".page-menu-items");
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".page-menu-items")).opacity === "1");
  await page.keyboard.press("Escape");
  assert(await menu.evaluate((element) => element.inert && getComputedStyle(element).visibility === "visible"),
    "The menu should stay painted during exit with its actions inert");
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".page-menu-items")).visibility === "hidden");

  await open.press("Enter");
  await button(page.getByRole("dialog", { name: "Workspace navigation" }), "Search notes").press("Enter");
  const searchSheet = page.getByRole("dialog", { name: "Search notes" });
  const query = searchSheet.getByRole("combobox", { name: "Search notes" });
  await query.fill("Pixel 7 PWA Checklist");
  await searchSheet.getByRole("option", { name: /^Pixel 7 PWA Checklist/ }).waitFor();
  await query.press("Enter");
  await heading(page, "Pixel 7 PWA Checklist").waitFor();
  await searchSheet.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Open navigation");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await captureButton.tap();
  await sheet.waitFor();
  assert.equal(await sheet.evaluate((element) => element.getAnimations().length), 0);
  await button(sheet, "Close").tap();
  await sheet.waitFor({ state: "detached" });
  await button(dock, "Edit note").tap();
  await input.waitFor();
  assert.deepEqual(await note(page).evaluate((element) => [getComputedStyle(element).opacity, element.getAnimations().length]), ["1", 0]);
  await button(page, "Done editing").tap();
}

async function verifyCheckbox(page) {
  await openNote(page, "To Do");
  const checkbox = page.getByRole("checkbox", { name: "Back up travel photos" });
  assert.equal(await checkbox.isChecked(), false, "Seeded checkbox should start unchecked");
  const [patched] = await Promise.all([waitForResponse(page, "PATCH", "/api/pages/page-todo"), checkbox.check()]);
  assert.equal(patched.status(), 200);
  assert.equal((await patched.json()).stats.updated, 1);
  await saved(page);
  await page.reload();
  await heading(page, "To Do").waitFor();
  assert.equal(await checkbox.isChecked(), true, "Checkbox must survive reload");
}

async function verifyPreservedCard(page, { title, label, card, id }) {
  await openNote(page, title);
  const preserved = note(page).getByRole("complementary").filter({ hasText: card });
  await preserved.getByText("Preserved from Notion", { exact: true }).waitFor();
  assert.equal(await preserved.innerText(), `${label}\n${card}\nPreserved from Notion`);

  const path = `/api/pages/${id}`;
  const before = await json(page.request, path);
  const index = before.blocks.findIndex((block) => block.kind === "opaque");
  assert(index > 0 && index < before.blocks.length - 1, "Expected editable content around the preserved card");
  const edits = ["Revised opening paragraph.", "Revised closing paragraph."];
  await button(page, "Edit note").click();
  const above = page.getByRole("textbox", { name: "Markdown segment 1" });
  const below = page.getByRole("textbox", { name: "Markdown segment 2" });
  const headingPrefix = (await above.inputValue()).match(/^#{1,3} /)?.[0] ?? "";
  const belowMarkdown = await below.inputValue();
  const [patched] = await Promise.all([
    waitForResponse(page, "PATCH", path),
    (async () => {
      await above.fill(headingPrefix + edits[0]);
      await below.fill(belowMarkdown.replace(/[^\n]+(?=(?:\n```)?$)/, edits[1]));
      await button(page, "Done editing").click();
    })(),
  ]);
  assert.equal(patched.status(), 200);
  assert.deepEqual((await patched.json()).stats, {
    unchanged: before.blocks.length - 3, updated: 2, inserted: 0, deleted: 0, preservedOpaque: 1, apiCalls: 2,
  });
  await saved(page);
  const after = await json(page.request, path);
  assert.deepEqual(after.blocks.map(({ id }) => id), before.blocks.map(({ id }) => id));
  assert.deepEqual(after.blocks[index], before.blocks[index]);
  await page.reload();
  await heading(page, title).waitFor();
  const blocks = note(page).locator(".prose > *");
  assert((await blocks.nth(index - 1).innerText()).includes(edits[0]));
  assert((await blocks.nth(index).innerText()).includes(card));
  assert((await blocks.last().innerText()).includes(edits[1]));
}

async function verifySubpageAndSearch(page) {
  await openNote(page, "Buying Guides");
  await note(page).getByRole("link", { name: `Subpage ${keyboardTitle}` }).click();
  assert.equal(new URL(page.url()).pathname, "/p/page-keyboards-2026");
  await heading(page, keyboardTitle).waitFor();
  await page.goBack();
  await heading(page, "Buying Guides").waitFor();

  await page.keyboard.press("Control+k");
  const input = page.getByRole("combobox", { name: "Search notes" });
  const recent = page.getByRole("listbox", { name: "Recent notes" });
  assert.equal(await input.inputValue(), "");
  await recent.getByRole("option").first().waitFor();
  const query = "/api/search?q=Keyboards&limit=20";
  const result = page.getByRole("listbox", { name: "Matching notes" }).getByRole("option", { name: new RegExp(keyboardTitle) });
  const localResultSeen = Promise.withResolvers();
  const holdRemote = async (route) => {
    await localResultSeen.promise;
    await route.continue();
  };
  await page.route(baseURL + query, holdRemote);
  try {
    const [remote] = await Promise.all([
      waitForResponse(page, "GET", query),
      (async () => {
        await input.fill("Keyboards");
        await result.waitFor();
        localResultSeen.resolve();
      })(),
    ]);
    assert.equal(remote.status(), 200);
    assert((await remote.json()).results.some(({ title }) => title === keyboardTitle));
    assert.equal(await result.count(), 1);
  } finally {
    localResultSeen.resolve();
    await page.unroute(baseURL + query, holdRemote);
  }
  await input.press("Enter");
  await heading(page, keyboardTitle).waitFor();
  assert.equal(new URL(page.url()).pathname, "/p/page-keyboards-2026");
}

async function quickCapture(page, title, body) {
  const sidebar = page.getByRole("complementary", { name: "Workspace navigation" });
  await button(sidebar, "Quick Capture").click();
  const dialog = page.getByRole("dialog", { name: "Quick Capture" });
  await dialog.getByLabel("Title").fill(title);
  await dialog.getByLabel("Note (optional)").fill(body);
  const inbox = button(dialog, "Inbox");
  if (await inbox.count()) await inbox.click();
  assert.equal(await captureDestination(dialog), "1. Inbox");
  await button(dialog, "Create note").click();
  await heading(page, title).waitFor();
}

function captureDestination(dialog) {
  return dialog.getByLabel("Save to").locator(":checked").textContent();
}

async function verifyCaptureDefaults(page) {
  const sidebar = page.getByRole("complementary", { name: "Workspace navigation" });
  const dialog = page.getByRole("dialog", { name: "Quick Capture" });
  await button(sidebar, "Quick Capture").click();
  assert.equal(await captureDestination(dialog), "1. Inbox");
  assert.equal(await button(dialog, "Inbox").count(), 0);
  await button(dialog, "Cancel").click();
  await openNote(page, "1. Inbox");
  await openNote(page, "To Do");
  await page.keyboard.press("Control+n");
  assert.equal(await captureDestination(dialog), "1. Inbox / To Do");
  await button(dialog, "Inbox").click();
  assert.equal(await captureDestination(dialog), "1. Inbox");
  assert.equal(await button(dialog, "Inbox").count(), 0);
  await button(dialog, "Cancel").click();
}

async function verifyMobilePageActions(page) {
  await openNote(page, "To Do");
  const originalPath = new URL(page.url()).pathname;
  await button(page, "Open navigation").tap();
  const target = treeLink(page, "Tools");
  const box = await target.boundingBox();
  const [x, y] = [Math.round(box.x + 48), Math.round(box.y + box.height / 2)];
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, point) => cdp.send("Input.dispatchTouchEvent", {
    type, touchPoints: point ? [{ x: point[0], y: point[1], id: 1 }] : [],
  });
  const actions = page.getByRole("dialog", { name: "Page Actions" });
  for (const offset of [12, -82]) {
    await touch("touchStart", [x, y]);
    await touch("touchMove", [x + offset, y]);
    await delay(550);
    assert.equal(await actions.count(), 0, "Moving more than 8px must cancel the hold");
    await touch("touchEnd");
    assert.equal(new URL(page.url()).pathname, originalPath, "Dragging a row must not navigate");
  }
  await button(page, "Open navigation").tap();
  await target.waitFor();
  await touch("touchStart", [x, y]);
  await delay(240);
  assert.equal(await actions.count(), 0, "A short touch must not open Page Actions");
  await actions.waitFor();
  await touch("touchEnd");
  await delay(300);
  assert(await actions.isVisible(), "Releasing the hold must keep Page Actions open");
  assert.equal(await actions.locator(".action-page-title").textContent(), "Tools");
  assert.equal(new URL(page.url()).pathname, originalPath, "Releasing the hold must not navigate");
  await button(actions, "New subpage here").tap();
  const capture = page.getByRole("dialog", { name: "Quick Capture" });
  assert.equal(await captureDestination(capture), "1. Inbox / Tools");
  await button(capture, "Cancel").tap();
  await closeNavigation(page).tap();
  await cdp.detach();
}

async function verifyPageActions(page, allowNetworkError) {
  const context = page.context();
  const actions = page.getByRole("dialog", { name: "Page Actions" });
  const rename = page.getByRole("dialog", { name: "Rename page" });
  const capture = page.getByRole("dialog", { name: "Quick Capture" });
  const startPath = new URL(page.url()).pathname;
  const target = treeLink(page, "Archive Notes");
  const targetPath = await target.getAttribute("href");
  const id = targetPath.split("/").at(-1);
  const apiPath = "/api/pages/" + id;
  const renamed = "Archived notes index";
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);

  await target.click({ button: "right" });
  const [fetched] = await Promise.all([
    waitForResponse(page, "GET", apiPath), button(actions, "Copy Markdown").click(),
  ]);
  const before = await fetched.json();
  await page.getByText("Markdown copied", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), before.markdown);
  assert.equal(new URL(page.url()).pathname, startPath);
  await actions.waitFor({ state: "hidden" });

  await target.press("Shift+F10");
  await button(actions, "Rename page").click();
  assert.equal(await rename.getByLabel("Page title").inputValue(), "Archive Notes");
  await rename.getByLabel("Page title").fill(renamed);
  const [patched] = await Promise.all([waitForResponse(page, "PATCH", apiPath), button(rename, "Rename").click()]);
  assert.equal(patched.status(), 200);
  assert.equal((await patched.json()).page.markdown, before.markdown);
  assert.deepEqual(patched.request().postDataJSON(), { title: renamed });
  await treeLink(page, renamed).waitFor();
  assert.equal(new URL(page.url()).pathname, startPath);
  await rename.waitFor({ state: "hidden" });

  await treeLink(page, renamed).hover();
  await button(navigation(page), "Actions for " + renamed).click();
  await button(actions, "New subpage here").click();
  assert.equal(await capture.getByLabel("Save to").inputValue(), id);
  await capture.getByLabel("Title").fill("Nested from Page Actions");
  const [created] = await Promise.all([
    waitForResponse(page, "POST", "/api/pages"), button(capture, "Create note").click(),
  ]);
  assert.equal(created.status(), 201);
  const child = await created.json();
  assert.equal(child.parentId, id);
  await heading(page, child.title).waitFor();
  await page.waitForURL(`**/p/${child.id}`);
  await capture.waitFor({ state: "hidden" });
  await treeLink(page, child.title).press("Shift+F10");
  await button(actions, "Archive page").click();
  const archive = page.getByRole("dialog", { name: "Archive this note?" });
  await button(archive, "Cancel").click();
  await archive.waitFor({ state: "hidden" });
  assert.equal(new URL(page.url()).pathname, `/p/${child.id}`);
  await treeLink(page, child.title).press("Shift+F10");
  await button(actions, "Archive page").click();
  const [archived] = await Promise.all([
    waitForResponse(page, "DELETE", `/api/pages/${child.id}`), button(archive, "Archive note").click(),
  ]);
  assert.equal(archived.status(), 200);
  await heading(page, renamed).waitFor();
  assert.equal(new URL(page.url()).pathname, targetPath);
  await archive.waitFor({ state: "hidden" });
  await saved(page);

  const offlineTitle = "Quick Reference";
  const renamedOffline = "Quick Reference · offline";
  const offlineTarget = treeLink(page, offlineTitle);
  const offlineId = (await offlineTarget.getAttribute("href")).split("/").at(-1);
  await context.setOffline(true);
  await page.locator(".topbar").getByText("Offline", { exact: true }).waitFor();
  await offlineTarget.press("Shift+F10");
  await button(actions, "Rename page").click();
  await rename.getByLabel("Page title").fill(renamedOffline);
  await button(rename, "Rename").click();
  await treeLink(page, renamedOffline).waitFor();
  await queued(page, 1);
  await waitForOfflineState(page, { present: id, queued: 1 });

  allowNetworkError("/api/auth/status", /^Failed to load resource: net::ERR_INTERNET_DISCONNECTED$/);
  await page.reload();
  await treeLink(page, renamedOffline).waitFor();
  await queued(page, 1);
  await treeLink(page, renamed).press("Shift+F10");
  await button(actions, "New subpage here").click();
  await capture.getByLabel("Title").fill("Discarded offline draft");
  await button(capture, "Create note").click();
  await heading(page, "Discarded offline draft").waitFor();
  const draftPath = new URL(page.url()).pathname;
  assert.match(draftPath, localRoute);
  await capture.waitFor({ state: "hidden" });
  await treeLink(page, "Discarded offline draft").press("Shift+F10");
  await button(actions, "Discard page").click();
  await button(page.getByRole("dialog", { name: "Discard this note?" }), "Discard note").click();
  await heading(page, renamed).waitFor();
  await waitForOfflineState(page, { present: id, absent: draftPath.split("/").at(-1), queued: 1 });

  const [replayed] = await Promise.all([
    waitForResponse(page, "PATCH", "/api/pages/" + offlineId), context.setOffline(false),
  ]);
  assert.equal(replayed.status(), 200);
  assert.deepEqual(replayed.request().postDataJSON(), { title: renamedOffline });
  await saved(page);
  assert.equal((await json(page.request, "/api/tree")).flatIndex[offlineId].title, renamedOffline);
  await page.reload();
  await heading(page, renamed).waitFor();
  await treeLink(page, renamedOffline).waitFor();
  await saved(page);
}

async function editMarkdown(page, text) {
  await button(page, "Edit note").click();
  const field = page.getByRole("textbox", { name: "Markdown", exact: true });
  await field.fill(text);
  await button(page, "Done editing").click();
  await note(page).getByText(text, { exact: true }).waitFor();
}

// Read committed records without modifying the application's database or opening it after sign-out.
async function waitForOfflineState(page, expected) {
  await page.waitForFunction(async ({ present, absent, queued }) => {
    const database = (await indexedDB.databases()).find(({ name }) => name === "notion-lite");
    if (!database) return false;
    return new Promise((resolve, reject) => {
      const opening = indexedDB.open(database.name);
      opening.onerror = () => reject(opening.error);
      opening.onsuccess = () => {
        const db = opening.result;
        const transaction = db.transaction(["tree", "pages", "queue"]);
        const tree = transaction.objectStore("tree").get("current");
        const pages = transaction.objectStore("pages").getAllKeys();
        const queue = transaction.objectStore("queue").getAllKeys();
        transaction.onabort = () => { db.close(); reject(transaction.error); };
        transaction.oncomplete = () => {
          db.close();
          const nodes = tree.result?.data.flatIndex ?? {};
          resolve(!!nodes[present] && pages.result.includes(present) && !nodes[absent] &&
            !pages.result.includes(absent) && queue.result.length === queued);
        };
      };
    });
  }, expected);
}

async function verifyCaptureAndOffline(page, allowNetworkError) {
  const context = page.context();
  const onlineTitle = "E2E online capture";
  const offlineTitle = "E2E offline capture";
  const onlineBody = "Captured while connected.";
  const editedBody = "Edited the existing note while offline.";
  const offlineBody = "Drafted offline and then edited before reconnecting.";
  const [created] = await Promise.all([
    waitForResponse(page, "POST", "/api/pages"), quickCapture(page, onlineTitle, onlineBody),
  ]);
  assert.equal(created.status(), 201);
  const { id: onlineId } = await created.json();
  await page.waitForURL((url) => remoteRoute.test(url.pathname) && url.pathname === `/p/${onlineId}`);
  await saved(page);
  assert.equal(await treeLink(page, onlineTitle).getAttribute("href"), `/p/${onlineId}`);
  await page.reload();
  await heading(page, onlineTitle).waitFor();
  await note(page).getByText(onlineBody, { exact: true }).waitFor();
  await saved(page);
  assert.equal((await json(page.request, `/api/pages/${onlineId}`)).markdown, onlineBody);

  await context.setOffline(true);
  await page.locator(".topbar").getByText("Offline", { exact: true }).waitFor();
  await editMarkdown(page, editedBody);
  await queued(page, 1);
  await quickCapture(page, offlineTitle, "Drafted offline.");
  const localPath = new URL(page.url()).pathname;
  assert.match(localPath, localRoute);
  assert.equal(await treeLink(page, offlineTitle).getAttribute("href"), localPath);
  await editMarkdown(page, offlineBody);
  await queued(page, 2);
  const localId = localPath.split("/").at(-1);
  await waitForOfflineState(page, { present: localId, queued: 2 });

  allowNetworkError("/api/auth/status", /^Failed to load resource: net::ERR_INTERNET_DISCONNECTED$/);
  const [apiFailure, reload] = await Promise.all([
    page.waitForEvent("requestfailed", (request) => request.url() === `${baseURL}/api/auth/status`),
    page.reload(),
  ]);
  assert(reload?.fromServiceWorker(), "Offline deep link must load the app shell from the service worker");
  assert.equal(apiFailure.failure()?.errorText, "net::ERR_INTERNET_DISCONNECTED", "Service worker must bypass the API");
  assert.equal(new URL(page.url()).pathname, localPath);
  assert.equal(await page.evaluate(() => navigator.onLine), false);
  await heading(page, offlineTitle).waitFor();
  await note(page).getByText(offlineBody, { exact: true }).waitFor();
  await queued(page, 2);
  assert.equal(await treeLink(page, offlineTitle).getAttribute("href"), localPath);

  await context.setOffline(false);
  await page.waitForURL((url) => remoteRoute.test(url.pathname) && url.pathname !== `/p/${onlineId}`);
  await saved(page);
  const remotePath = new URL(page.url()).pathname;
  const remoteId = remotePath.split("/").at(-1);
  await waitForOfflineState(page, { present: remoteId, absent: localId, queued: 0 });
  await page.reload();
  await heading(page, offlineTitle).waitFor();
  await note(page).getByText(offlineBody, { exact: true }).waitFor();
  await saved(page);
  const tree = await json(page.request, "/api/tree");
  const inbox = tree.sections.find(({ id }) => id === tree.inboxPageId);
  for (const [title, id, markdown] of [[onlineTitle, onlineId, editedBody], [offlineTitle, remoteId, offlineBody]]) {
    assert.deepEqual(inbox.children.filter((child) => child.title === title).map((child) => child.id), [id]);
    const links = treeLink(page, title);
    assert.equal(await links.count(), 1, `${title} should appear exactly once in the sidebar`);
    assert.equal(await links.getAttribute("href"), `/p/${id}`);
    assert.equal((await json(page.request, `/api/pages/${id}`)).markdown, markdown);
  }
  assert(!tree.flatIndex[localId], "The reconciled local ID must no longer appear in the server tree");
  await openNote(page, onlineTitle);
  await note(page).getByText(editedBody, { exact: true }).waitFor();
}

async function verifySignOut(page) {
  await button(page, "Sign out").click();
  const confirmation = page.getByRole("dialog", { name: "Sign out?" });
  await button(confirmation, "Sign out").click();
  await verifyLockScreen(page);
  assert(!(await page.context().cookies()).some(({ name }) => name === "nl_session"), "Sign-out must clear the session cookie");
  await page.waitForFunction(async () => !(await indexedDB.databases()).some(({ name }) => name === "notion-lite"));
  assert.equal((await page.request.get("/api/tree")).status(), 401);
}

async function verify(browser, reportFailure) {
  if (screenshots) await mkdir(screenshots, { recursive: true });
  async function newPage(options) {
    const context = await browser.newContext({ baseURL, ...options });
    context.setDefaultTimeout(timeout);
    const allowNetworkError = watchContext(context, reportFailure);
    return { page: await context.newPage(), allowNetworkError };
  }

  const { page, allowNetworkError } = await newPage(desktop);
  await verifyAuth(page, allowNetworkError);
  await verifyPwa(page);
  await verifyCaptureDefaults(page);
  console.log("PASS AC-1 login and fail-closed checks, AC-9 manifest and service worker");
  await verifyTree(page);
  await verifyReading(page);
  await page.evaluate(() => document.fonts.ready);
  const reflections = await page.locator(".note-scroll").evaluate((element) => {
    const viewport = element.getBoundingClientRect();
    const content = [...element.querySelectorAll(".note-title, .note h3, .note figure")];
    return {
      top: element.scrollTop,
      texts: content.slice(0, 2).map((item) => item.textContent.trim()),
      visible: content.filter((item) => item.getBoundingClientRect().top < viewport.bottom).length,
      firstImageFullyVisible: content[2].getBoundingClientRect().bottom <= viewport.bottom,
    };
  });
  assert.deepEqual(reflections, { top: 0, texts: ["Reflections", "A quieter review"], visible: 4, firstImageFullyVisible: true });
  await capture(page, "desktop-light");
  await verifyChromeEtch(page);
  await verifyRadii(page);
  await verifyMenuIcon(page);
  await verifyDesktopScroll(page);
  console.log("PASS desktop scroll containment, 12px/18px radii and menu icon morph");
  await verifyModalityAndTheme(page);
  await openNote(page, "Career & Study");
  await page.mouse.move(800, 400);
  await capture(page, "desktop-dark");
  await openNote(page, "1. Inbox");
  const collapseInbox = button(navigation(page), "Collapse 1. Inbox");
  const inboxWasExpanded = await collapseInbox.isVisible();
  if (inboxWasExpanded) await collapseInbox.click();
  await navigation(page).evaluate(async (element) => {
    await Promise.allSettled(element.getAnimations({ subtree: true }).map(({ finished }) => finished));
    element.scrollTop = 0;
  });
  const selected = page.locator('.tree-row[data-current="true"]');
  const hovered = page.locator('.tree-row:not([data-current="true"])')
    .filter({ has: page.getByRole("link", { name: "2. Private", exact: true }) });
  await verifyFrostedRows(hovered, selected);
  if (screenshots) {
    const drawerBox = await navigation(page).boundingBox();
    const activeBox = await selected.boundingBox();
    const hoverBox = await hovered.boundingBox();
    assert(activeBox.y >= drawerBox.y, "The crop must show the full selected row");
    await capture(page, "desktop-hover-vs-selected-source", {
      x: 0, y: Math.floor(activeBox.y) - 7, width: Math.ceil(drawerBox.width),
      height: Math.ceil(hoverBox.y + hoverBox.height - activeBox.y) + 14,
    });
  }
  await page.emulateMedia({ colorScheme: "light" });
  await verifyTheme(page, "light");
  await verifyFrostedRows(hovered, selected);
  if (inboxWasExpanded) await button(navigation(page), "Expand 1. Inbox").click();
  console.log("PASS AC-8 theme, focus and reduced motion, etched chrome and translucent row hover");

  const { page: mobile } = await newPage(pixel7);
  await mobile.goto("/");
  await verifyLockScreen(mobile);
  assert.equal((await unlock(mobile)).status(), 200);
  await saved(mobile);
  await verifyTheme(mobile, "light");
  await button(mobile, "Open navigation").tap();
  await verifyTree(mobile);
  await navigation(mobile).evaluate((element) => { element.scrollTop = 0; });
  await capture(mobile, "pixel7-drawer-light");
  await closeNavigation(mobile).tap();
  await verifyReading(mobile);
  await verifyDrawer(mobile);
  await verifyMobileScroll(mobile);
  console.log("PASS mobile touch scroll in the note and the expanded drawer");
  console.log("PASS AC-2 desktop/mobile tree, mobile drawer focus and scroll, AC-5 image recovery");
  await openNote(mobile, "To Do");
  await capture(mobile, "pixel7-note-light");

  if (screenshots) {
    const { page: darkMobile } = await newPage({ ...pixel7, colorScheme: "dark" });
    await darkMobile.goto("/");
    await verifyLockScreen(darkMobile);
    await capture(darkMobile, "pixel7-login-dark");
    await verifyTheme(darkMobile, "dark");
    assert.equal((await unlock(darkMobile)).status(), 200);
    await saved(darkMobile);
    await button(darkMobile, "Open navigation").tap();
    await button(navigation(darkMobile), "Expand 2. Private").tap();
    await verifyImages(darkMobile);
    await capture(darkMobile, "pixel-read-dark");
    await capture(darkMobile, "pixel7-note-dark");
    await button(darkMobile, "Open navigation").tap();
    await capture(darkMobile, "pixel-drawer-dark");
    await closeNavigation(darkMobile).tap();
    const dock = darkMobile.getByRole("group", { name: "Note shortcuts" });
    await button(dock, "Quick Capture").tap();
    await darkMobile.getByRole("dialog", { name: "Quick Capture" }).waitFor();
    await capture(darkMobile, "pixel-capture-dark");
    await darkMobile.context().close();
  }

  await verifyFormatting(mobile);
  await verifyMobileMotion(mobile);
  await verifyMobilePageActions(mobile);
  await verifyGlassContrast(mobile);
  await mobile.context().close();
  await verifyCheckbox(page);
  console.log("PASS AC-3 reading widths, mobile formatting and checkbox persistence");
  console.log("PASS mobile gestures, disclosure, sheets, dock, Markdown continuation and pointer focus");
  await verifyPreservedCard(page, { title: "Career & Study", label: "Database", card: "Study & Reading Tracker", id: "page-career-study" });
  await verifyPreservedCard(page, { title: "Protocols", label: "Callout", card: "Review open notes before moving them", id: "page-protocols" });
  await verifySubpageAndSearch(page);
  console.log("PASS AC-4 minimal patches, preserved cards and subpage navigation, AC-7 search");
  await verifyCaptureAndOffline(page, allowNetworkError);
  console.log("PASS AC-6 online and offline capture, deep-link reload, reconciliation and persistence");
  await verifyPageActions(page, allowNetworkError);
  console.log("PASS capture destinations, Page Actions gestures, rename replay, clipboard, archive and discard");
  await verifySignOut(page);
  console.log("PASS AC-1 sign-out clears the session and IndexedDB");
}

async function main() {
  const server = launchPreview();
  let browser;
  try {
    await server.ready();
    browser = await chromium.launch({ executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" });
    const faults = Promise.withResolvers();
    await Promise.race([verify(browser, faults.reject), faults.promise]);
  } finally {
    try {
      await browser?.close();
    } finally {
      await server.stop();
    }
  }
  console.log("PASS AC-1–AC-9 with zero uncaught page errors and zero unexpected console errors");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
