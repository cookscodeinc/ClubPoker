/*!
 * auth-storage.test.cjs for ClubPoker Chrome Extension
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
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

function loadModule(relativePath, globals, imports = {}) {
  const source = fs.readFileSync(
    path.join(__dirname, "..", relativePath),
    "utf8"
  );
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports,
    require(name) {
      assert.ok(Object.hasOwn(imports, name), "Unexpected import: " + name);
      return imports[name];
    },
    ...globals,
  });
  return exports;
}

function loadApi(getAuthToken, lastError, fetch) {
  const chrome = {
    identity: { getAuthToken },
    runtime: { lastError },
    storage: {
      sync: {
        set() {
          assert.fail("OAuth tokens must not be written to sync storage");
        },
      },
    },
  };
  return loadModule("src/api/googleCalendarApi.ts", {
    chrome,
    fetch,
    console: { error() {} },
  });
}

test("Chrome identity returns the access token without syncing it", async () => {
  const api = loadApi((options, callback) => {
    assert.equal(options.interactive, true);
    callback("synthetic-test-token");
  });
  assert.equal(await api.getToken(true), "synthetic-test-token");
});

test("Default token retrieval never opens an authorization prompt", async () => {
  const api = loadApi((options, callback) => {
    assert.equal(options.interactive, false);
    callback("cached-test-token");
  });
  assert.equal(await api.getToken(), "cached-test-token");
});

test("An unsupported identity API fails without invoking login", async () => {
  const api = loadApi(undefined);
  assert.equal(await api.getToken(), null);
  assert.equal(await api.getToken(true), null);
});

test("Missing identity token resolves to null", async () => {
  const api = loadApi((_, callback) => callback(undefined));
  assert.equal(await api.getToken(), null);
});

test("Chrome identity error resolves to null", async () => {
  const api = loadApi((_, callback) => callback(undefined), {
    message: "synthetic error",
  });
  assert.equal(await api.getToken(), null);
});

function loadBackground(removeSyncStorageItem) {
  const calls = { listeners: 0, warnings: 0 };
  const background = loadModule(
    "src/entrypoints/background.ts",
    {
      defineBackground: (fn) => fn,
      console: {
        log() {},
        warn() {
          calls.warnings++;
        },
      },
    },
    {
      "@/listeners": {
        registerBackgroundListeners() {
          calls.listeners++;
        },
      },
      "@/config/chrome": { SYNC_STORAGE_KEYS: { token: "gcal_token" } },
      "@/services/storageService": { removeSyncStorageItem },
    }
  );
  return { start: background.default, calls };
}

test("Background removes only the legacy token key", async () => {
  const removed = [];
  const { start, calls } = loadBackground(async (key) => {
    removed.push(key);
  });
  start();
  await new Promise(setImmediate);
  assert.deepEqual(removed, ["gcal_token"]);
  assert.equal(calls.listeners, 1);
  assert.equal(calls.warnings, 0);
});

test("Cleanup failure does not block background listeners", async () => {
  const { start, calls } = loadBackground(async () => {
    throw Error("synthetic storage failure");
  });
  start();
  await new Promise(setImmediate);
  assert.equal(calls.listeners, 1);
  assert.equal(calls.warnings, 1);
});

test("Calendar listing forwards the explicit authorization choice", async () => {
  const requests = [];
  const api = loadApi(
    (options, callback) => {
      requests.push(options.interactive);
      callback("synthetic-test-token");
    },
    undefined,
    async () => ({ ok: true, json: async () => ({ items: [] }) })
  );
  await api.listCalendars();
  await api.listCalendars(true);
  assert.deepEqual(requests, [false, true]);
});

test("Event reads and writes cannot prompt for authorization", async () => {
  const requests = [];
  const api = loadApi(
    (options, callback) => {
      requests.push(options.interactive);
      callback(undefined);
    },
    undefined,
    () => assert.fail("No network request without an access token")
  );
  assert.equal(await api.fetchCalendarEvents("synthetic-calendar"), null);
  await assert.rejects(
    api.createEvent("synthetic-calendar", {}),
    /No OAuth token/
  );
  assert.deepEqual(requests, [false, false]);
});

function loadListener(file, type, api) {
  let handler;
  let warnings = 0;
  const messages = { [type]: type, WARNING: "WARNING" };
  const listener = loadModule(
    "src/listeners/" + file,
    {},
    {
      "@/api/googleCalendarApi": api,
      "@/constants/messages": { MessageTypes: messages },
      "@/constants/warnings": {
        WarningCodeMap: { [type]: "synthetic-warning" },
      },
      "@/services/messageService": {
        onMessage(name, callback) {
          assert.equal(name, type);
          handler = callback;
        },
        async sendMessage() {
          warnings++;
        },
      },
      "@/utils/messages/warnings": { createWarning: () => ({}) },
    }
  );
  listener.default();
  return {
    invoke: (payload) => handler(payload),
    warningCount: () => warnings,
  };
}

test("Silent list failure returns a typed failure without a warning", async () => {
  const flags = [];
  const listener = loadListener("listCalendarsListener.ts", "LIST_CALENDARS", {
    async listCalendars(interactive) {
      flags.push(interactive);
      throw Error("synthetic auth error");
    },
  });
  const silent = await listener.invoke({ interactive: false });
  const explicit = await listener.invoke({ interactive: true });
  assert.equal(silent.success, false);
  assert.equal(explicit.success, false);
  assert.equal(silent.calendars.length, 0);
  assert.equal(listener.warningCount(), 1);
  assert.deepEqual(flags, [false, true]);
});

test("A failed calendar event read does not report success", async () => {
  const listener = loadListener(
    "fetchCalendarEventsListener.ts",
    "FETCH_CALENDAR_EVENTS",
    {
      async fetchCalendarEvents() {
        throw Error("synthetic network failure");
      },
    }
  );
  const response = await listener.invoke({
    calendar: { id: "synthetic-calendar" },
  });
  assert.equal(response.success, false);
  assert.equal(listener.warningCount(), 1);
});

test("Successful calendar creation reports success", async () => {
  const event = { summary: "Synthetic tournament" };
  const listener = loadListener("createEventListener.ts", "CREATE_EVENT", {
    async createEvent() {
      return event;
    },
  });
  const response = await listener.invoke({
    calendarData: {
      calendar: { id: "synthetic-calendar" },
      calendarEvents: [event],
      timestamp: new Date(0),
    },
  });
  assert.equal(response.success, true);
  assert.equal(response.calendarData.calendarEvents[0], event);
});

test("Partial creation failure waits for all outstanding writes", async () => {
  let finished = false;
  const listener = loadListener("createEventListener.ts", "CREATE_EVENT", {
    async createEvent(_, event) {
      if (event.summary === "Fail") throw Error("synthetic write failure");
      await new Promise(setImmediate);
      finished = true;
      return event;
    },
  });
  const response = await listener.invoke({
    calendarData: {
      calendar: { id: "synthetic-calendar" },
      calendarEvents: [{ summary: "Fail" }, { summary: "Succeed" }],
      timestamp: new Date(0),
    },
  });
  assert.equal(response.success, false);
  assert.equal(response.calendarData, null);
  assert.equal(finished, true);
  assert.equal(listener.warningCount(), 1);
});
