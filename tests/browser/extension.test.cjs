/*!
 * extension.test.cjs for ClubPoker Chrome Extension
 *
 * SPDX-FileCopyrightText: Copyright (c) 2025-2026, Jared Cook
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <www.gnu.org>.
 */

const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { chromium } = require("playwright");

const EXTENSION = path.resolve(__dirname, "../../.output/chrome-mv3");
const ID = "bnnhlonpnkdahlgdihflafccalglcgej";
const LOBBY = "https://lobby.clubwpt.com/";
const POPUP = `chrome-extension://${ID}/popup.html`;
const CACHE = "tournament_snapshot_v2";
const TIMEOUT = 15000;

// Synthetic fixture uses the current lobby DOM selectors. The actual
// extension content script, storage, popup and worker run unchanged.
function fixture() {
  const start = new Date(Date.now() + 48 * 60 * 60 * 1000);
  // Keep the fixture in the current calendar year because the lobby omits it.
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(start);
  const part = (type) => parts.find((p) => p.type === type).value;
  const stamp = `${part("month")} ${part("day")} ${part("hour")}:${part("minute")} ${part("dayPeriod")}`;
  const row = (name, game, id) =>
    `<ion-row class="grid-rows row">${["", stamp, game, "500 TP", name, id, "Scheduled", "0"].map((value) => `<ion-col class="col">${value}</ion-col>`).join("")}</ion-row>`;
  return `<!doctype html><html><body><toggle-view><ion-icon name="list" class="toggle-hover"></ion-icon><ion-icon name="grid"></ion-icon></toggle-view><tournaments-grid>${row("Synthetic Holdem", "NL HOLDEM", "1")}${row("Synthetic Omaha", "PL OMAHA", "2")}</tournaments-grid></body></html>`;
}

async function eventually(fn, label) {
  const deadline = Date.now() + TIMEOUT;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert.fail(label);
}

async function launch(profile, lobbyHtml) {
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    args: [
      `--disable-extensions-except=${EXTENSION}`,
      `--load-extension=${EXTENSION}`,
      "--disable-background-networking",
      "--no-first-run",
    ],
    // Fail closed if an extension-created tab starts navigating before Playwright attaches.
    proxy: { server: "http://127.0.0.1:9" },
    viewport: { width: 320, height: 435 },
    locale: "en-US",
    timezoneId: "UTC",
    timeout: TIMEOUT,
  });
  // All page requests to public sites are intercepted, not sent to ClubWPT.
  await context.route(/^https?:\/\//, async (route) => {
    if (route.request().url() === LOBBY) {
      await route.fulfill({ contentType: "text/html", body: lobbyHtml() });
    } else {
      await route.abort();
    }
  });
  return context;
}

async function workerFor(context) {
  const worker =
    context
      .serviceWorkers()
      .find((w) => w.url().startsWith(`chrome-extension://${ID}/`)) ??
    (await context.waitForEvent("serviceworker", {
      predicate: (w) => w.url().startsWith(`chrome-extension://${ID}/`),
      timeout: TIMEOUT,
    }));
  assert.equal(new URL(worker.url()).hostname, ID);
  // Patch only external boundaries inside this disposable worker. Never use
  // a real OAuth credential or send a Google Calendar request.
  await worker.evaluate(() => {
    globalThis.testAuthorized = false;
    globalThis.testEvents = [];
    globalThis.testRequests = [];
    globalThis.testOpenedTabs = [];
    // Reproduce a slow asynchronous preference load, as seen on CI runners.
    const getSync = chrome.storage.sync.get.bind(chrome.storage.sync);
    chrome.storage.sync.get = (keys, callback) => {
      if (
        typeof callback === "function" &&
        (keys === "timezone" || keys === "filters")
      ) {
        return getSync(keys, (result) =>
          setTimeout(() => callback(result), 250)
        );
      }
      return typeof callback === "function"
        ? getSync(keys, callback)
        : getSync(keys);
    };
    const createTab = chrome.tabs.create.bind(chrome.tabs);
    chrome.tabs.create = async (options) => {
      globalThis.testOpenedTabs.push(options);
      return createTab(options);
    };
    chrome.identity.getAuthToken = (options, callback) => {
      if (options.interactive) globalThis.testAuthorized = true;
      callback(globalThis.testAuthorized ? "synthetic-test-token" : undefined);
    };
    globalThis.fetch = async (input, options = {}) => {
      const url = new URL(String(input));
      if (url.origin !== "https://www.googleapis.com") {
        throw new Error("Unexpected network request in browser test");
      }
      if (options.headers?.Authorization !== "Bearer synthetic-test-token") {
        throw new Error("Unexpected authorization in browser test");
      }
      globalThis.testRequests.push({
        path: url.pathname,
        method: options.method ?? "GET",
      });
      if (url.pathname === "/calendar/v3/users/me/calendarList") {
        return Response.json({
          items: [{ id: "test", summary: "Test Calendar" }],
        });
      }
      if (url.pathname === "/calendar/v3/calendars/test/events") {
        if (options.method === "POST") {
          const event = {
            ...JSON.parse(options.body),
            id: `test-event-${globalThis.testEvents.length + 1}`,
          };
          globalThis.testEvents.push(event);
          return Response.json(event);
        }
        return Response.json({ items: globalThis.testEvents });
      }
      throw new Error("Unexpected Google API path in browser test");
    };
  });
  return worker;
}

async function openCalendar(context) {
  const page = await context.newPage();
  await page.goto(POPUP);
  await page.getByRole("button", { name: "calendar", exact: true }).click();
  return page;
}

async function authorize(page) {
  await page
    .getByRole("button", { name: "Connect to Google Calendar" })
    .click({ timeout: TIMEOUT });
  await page
    .getByText("Google Calendar Updater:", { exact: true })
    .waitFor({ timeout: TIMEOUT });
}

test(
  "Unpacked extension collects, filters, creates events and persists across restart",
  { timeout: 120000 },
  async (t) => {
    const profile = await mkdtemp(path.join(tmpdir(), "clubpoker-browser-"));
    let context;
    let html = fixture();
    const errors = [];
    const attach = (ctx) => {
      const watch = (page) =>
        page.on("pageerror", (error) => errors.push(error.message));
      ctx.pages().forEach(watch);
      ctx.on("page", watch);
    };
    t.after(async () => {
      if (context) await context.close();
      await rm(profile, { recursive: true, force: true });
    });
    context = await launch(profile, () => html);
    attach(context);
    let worker = await workerFor(context);
    let popup = await openCalendar(context);
    await authorize(popup);
    await popup
      .getByText("No tournament collection yet.", { exact: true })
      .waitFor();
    const lobbyPromise = context.waitForEvent("page", { timeout: TIMEOUT });
    await popup.getByRole("button", { name: "Refresh Tournaments" }).click();
    const lobby = await lobbyPromise;
    // The initial chrome.tabs.create navigation may precede route attachment.
    // Verify the requested URL, then load the intercepted fixture explicitly.
    assert.deepEqual(await worker.evaluate(() => globalThis.testOpenedTabs), [
      { url: LOBBY, active: false },
    ]);
    await lobby.goto(LOBBY);
    await lobby.getByText("Synthetic Holdem", { exact: true }).waitFor();
    await eventually(
      async () =>
        (await worker.evaluate(
          async (key) =>
            (await chrome.storage.local.get(key))[key]?.tournaments?.length,
          CACHE
        )) === 2,
      "Lobby did not populate cache"
    );
    await popup
      .getByText("Synthetic Holdem", { exact: true })
      .waitFor({ timeout: TIMEOUT });
    assert.equal(
      await popup.getByText("Synthetic Omaha", { exact: true }).count(),
      0
    );
    await lobby.close();
    await popup.close();
    popup = await openCalendar(context);
    await popup
      .getByText("Synthetic Holdem", { exact: true })
      .waitFor({ timeout: TIMEOUT });

    // Change timezone through the popup while the lobby is closed.
    const before = await worker.evaluate(
      async (key) => (await chrome.storage.local.get(key))[key],
      CACHE
    );
    await popup.getByRole("button", { name: "timezone", exact: true }).click();
    const timezone = popup.getByRole("combobox", { name: "Timezone" });
    await eventually(
      async () => (await timezone.inputValue()) === "America/New York",
      "Saved timezone did not initialize"
    );
    await timezone.fill("America/Los Angeles");
    await popup
      .getByRole("option", { name: "America/Los Angeles", exact: true })
      .click();
    await popup.getByRole("button", { name: "Save", exact: true }).click();
    await eventually(
      async () =>
        (await worker.evaluate(
          async () =>
            (await chrome.storage.sync.get("timezone")).timezone?.value
        )) === "America/Los_Angeles",
      "Timezone preference was not saved"
    );
    await popup.getByRole("button", { name: "calendar", exact: true }).click();
    await popup
      .getByText("Synthetic Holdem", { exact: true })
      .waitFor({ timeout: TIMEOUT });
    assert.deepEqual(
      await worker.evaluate(
        async (key) => (await chrome.storage.local.get(key))[key],
        CACHE
      ),
      before
    );

    // Change filters through the real UI with the lobby closed.
    await popup.getByRole("button", { name: "Filter", exact: true }).click();
    await popup
      .getByRole("checkbox", { name: "PL Omaha", exact: true })
      .check();
    await popup.getByRole("button", { name: "Save", exact: true }).click();
    await popup.getByRole("button", { name: "calendar", exact: true }).click();
    await popup
      .getByText("Synthetic Omaha", { exact: true })
      .waitFor({ timeout: TIMEOUT });

    // Real worker handles the write against the synthetic Google boundary.
    await popup.getByRole("button", { name: "Update", exact: true }).click();
    await eventually(
      async () =>
        (await worker.evaluate(() => globalThis.testEvents.length)) === 2,
      "Calendar event creation did not complete"
    );
    await popup
      .getByText("No new matching upcoming tournaments.", { exact: false })
      .waitFor({ timeout: TIMEOUT });
    const created = await worker.evaluate(() => globalThis.testEvents);
    const snapshot = await worker.evaluate(
      async (key) => (await chrome.storage.local.get(key))[key],
      CACHE
    );
    assert.equal(created[0].start.dateTime, snapshot.tournaments[0].start);
    assert.equal(created[0].start.timeZone, "America/Los_Angeles");
    assert.equal(
      Date.parse(created[0].end.dateTime) -
        Date.parse(created[0].start.dateTime),
      3600000
    );
    assert.equal(created.length, 2);

    // A refresh with no tournament grid must retain the last good snapshot.
    html = "<html><body>Sign in required</body></html>";
    const failedLobbyPromise = context.waitForEvent("page", {
      timeout: TIMEOUT,
    });
    await popup.getByRole("button", { name: "Refresh Tournaments" }).click();
    const failedLobby = await failedLobbyPromise;
    await failedLobby.goto(LOBBY);
    await failedLobby.getByText("Sign in required").waitFor();
    await failedLobby.close();
    assert.deepEqual(
      await worker.evaluate(
        async (key) => (await chrome.storage.local.get(key))[key],
        CACHE
      ),
      snapshot
    );
    await context.close();
    context = await launch(profile, () => html);
    attach(context);
    worker = await workerFor(context);
    popup = await openCalendar(context);
    await authorize(popup);
    await popup
      .getByText("Synthetic Holdem", { exact: true })
      .waitFor({ timeout: TIMEOUT });
    await popup
      .getByText("Synthetic Omaha", { exact: true })
      .waitFor({ timeout: TIMEOUT });
    assert.deepEqual(
      await worker.evaluate(
        async (key) => (await chrome.storage.local.get(key))[key],
        CACHE
      ),
      snapshot
    );
    assert.deepEqual(errors, []);
  }
);
