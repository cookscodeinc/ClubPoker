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
      "@/utils/messages/warnings": {
        reportWarning: () => {
          warnings++;
        },
      },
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

function loadMessages(runtime, timers = {}) {
  const MessageTypes = {
    GET_CALENDAR: "GET_CALENDAR",
    LIST_CALENDARS: "LIST_CALENDARS",
    FETCH_CALENDAR_EVENTS: "FETCH_CALENDAR_EVENTS",
    GET_CALENDAR_EVENTS: "GET_CALENDAR_EVENTS",
    CREATE_EVENT: "CREATE_EVENT",
  };
  return loadModule(
    "src/services/messageService.ts",
    {
      chrome: { runtime },
      Promise,
      setTimeout,
      clearTimeout,
      console: { error() {} },
      ...timers,
    },
    { "@/constants/messages": { MessageTypes } }
  );
}

test("Rejected async message handler closes the response channel", async () => {
  let listener;
  const service = loadMessages({
    onMessage: {
      addListener(fn) {
        listener = fn;
      },
    },
  });
  service.onMessage("GET_CALENDAR", async () => {
    throw Error("synthetic storage failure");
  });
  let replies = 0;
  assert.equal(
    listener({ type: "GET_CALENDAR" }, {}, (response) => {
      replies++;
      assert.equal(response, undefined);
    }),
    true
  );
  await new Promise(setImmediate);
  assert.equal(replies, 1);
});

test("Unrelated messages do not hold the response channel open", () => {
  let listener;
  const service = loadMessages({
    onMessage: {
      addListener(fn) {
        listener = fn;
      },
    },
  });
  service.onMessage("GET_CALENDAR", () => {
    assert.fail("Unexpected handler");
  });
  assert.equal(
    listener({ type: "OTHER" }, {}, () => assert.fail("Unexpected reply")),
    false
  );
});

test("Missing calendar response rejects instead of returning undefined", async () => {
  const service = loadMessages({ sendMessage: async () => undefined });
  await assert.rejects(service.sendMessage("GET_CALENDAR"), /No response/);
});

test("Stalled calendar read times out", async () => {
  let expire;
  const service = loadMessages(
    { sendMessage: () => new Promise(() => {}) },
    {
      setTimeout(fn, delay) {
        assert.equal(delay, 30000);
        expire = fn;
        return 1;
      },
      clearTimeout() {},
    }
  );
  const request = service.sendMessage("GET_CALENDAR_EVENTS");
  expire();
  await assert.rejects(request, /Timed out waiting/);
});

test("Interactive calendar authorization allows time for user consent", async () => {
  let expire;
  const service = loadMessages(
    { sendMessage: () => new Promise(() => {}) },
    {
      setTimeout(fn, delay) {
        assert.equal(delay, 120000);
        expire = fn;
        return 1;
      },
      clearTimeout() {},
    }
  );
  const request = service.sendMessage("LIST_CALENDARS", { interactive: true });
  expire();
  await assert.rejects(request, /Timed out waiting/);
});

test("Event creation does not time out and encourage duplicate writes", async () => {
  const result = { success: true };
  const service = loadMessages(
    { sendMessage: async () => result },
    { setTimeout: () => assert.fail("Unexpected write timeout") }
  );
  assert.equal(await service.sendMessage("CREATE_EVENT", {}), result);
});

test("Missing cached calendar events return a response without self messaging", async () => {
  let handler;
  let warnings = 0;
  const listener = loadModule(
    "src/listeners/getCalendarEventsListener.ts",
    {},
    {
      "@/constants/chromeStorage": {
        StorageMap: { GET_CALENDAR_EVENTS: "calendar_events" },
      },
      "@/constants/messages": {
        MessageTypes: { GET_CALENDAR_EVENTS: "GET_CALENDAR_EVENTS" },
      },
      "@/constants/warnings": {
        WarningCodeMap: { GET_CALENDAR_EVENTS: "empty" },
      },
      "@/services/messageService": {
        onMessage: (_, fn) => {
          handler = fn;
        },
      },
      "@/services/storageService": { getLocalStorageItem: async () => null },
      "@/utils/messages/warnings": {
        reportWarning: () => {
          warnings++;
        },
      },
    }
  );
  listener.default();
  const response = await handler();
  assert.equal(response.success, true);
  assert.equal(response.calendarData, null);
  assert.equal(warnings, 1);
});

test("Time zone and filter storage changes rebuild calendar candidates", async () => {
  let changed;
  let updates = 0;
  let refreshed = 0;
  const data = { tournaments: [{ id: "synthetic" }] };
  const listener = loadModule(
    "src/listeners/timezoneChangeListener.ts",
    {
      chrome: {
        storage: {
          onChanged: {
            addListener(fn) {
              changed = fn;
            },
          },
        },
      },
    },
    {
      "@/config/chrome": {
        SYNC_STORAGE_KEYS: { timezone: "timezone", filters: "filters" },
      },
      "@/constants/timezone": { DEFAULT_TIMEZONE: {} },
      "@/constants/messages": {
        MessageTypes: { TIMEZONE_CHANGE: "TIMEZONE_CHANGE" },
      },
      "@/constants/warnings": { WarningCodeMap: { TIMEZONE_CHANGE: "empty" } },
      "@/content/dom/TournamentDataUpdater": {
        clubwptDomUpdater: async (value) => {
          updates++;
          return value;
        },
      },
      "@/services/tournamentCalendarService": {
        refreshTournamentEvents: async (value) => {
          assert.equal(value, data);
          refreshed++;
        },
      },
      "@/utils/scrapers/getTournamentData": { default: () => data },
      "@/utils/messages/warnings": {
        reportWarning: () => assert.fail("Unexpected warning"),
      },
    }
  );
  listener.default();
  changed({ timezone: { newValue: {} } }, "local");
  changed({ settings: { newValue: {} } }, "sync");
  await new Promise(setImmediate);
  assert.equal(updates, 0);
  changed({ timezone: { newValue: {} } }, "sync");
  await new Promise(setImmediate);
  changed({ filters: { newValue: {} } }, "sync");
  await new Promise(setImmediate);
  assert.equal(updates, 2);
  assert.equal(refreshed, 2);
});

test("Calendar candidates are saved even when no time zone conversion is needed", async () => {
  const data = { tournaments: [{ id: "synthetic" }] };
  const filtered = { tournaments: [] };
  const calls = [];
  const messages = {
    SAVE_TOURNAMENTS: "SAVE_TOURNAMENTS",
    GET_FILTERS: "GET_FILTERS",
    SAVE_CALENDAR_EVENTS: "SAVE_CALENDAR_EVENTS",
  };
  const service = loadModule(
    "src/services/tournamentCalendarService.ts",
    {},
    {
      "@/constants/messages": { MessageTypes: messages },
      "@/services/messageService": {
        sendMessage: async (type, payload) => {
          calls.push([type, payload]);
          return { success: true, filters: {} };
        },
      },
      "@/utils/filter/filterHelpers": {
        applyTournamentFilters: (value) => {
          assert.equal(value, data);
          return filtered;
        },
      },
      "@/services/googleCalendarService": {
        tournamentsToCalendarEvents: (value) => {
          assert.equal(value, filtered);
          return { calendarEvents: [] };
        },
      },
    }
  );
  await service.refreshTournamentEvents(data);
  assert.deepEqual(
    calls.map(([type]) => type),
    Object.values(messages)
  );
  assert.equal(calls[2][1].calendarData.calendarEvents.length, 0);
});

test("Changing display zone preserves the absolute tournament instant", () => {
  const helper = loadModule(
    "src/utils/time/timeHelpers.ts",
    {},
    {
      "date-fns": require("date-fns"),
      "date-fns-tz": require("date-fns-tz"),
      luxon: require("luxon"),
    }
  );
  const start = "2026-11-30T23:00:00.000Z";
  const data = {
    timeZone: { value: "America/New_York" },
    tournaments: [{ start }],
  };
  const converted = helper.convertTournamentTimes(data, {
    value: "America/Los_Angeles",
  });
  assert.equal(converted.tournaments[0].start, start);
  assert.equal(
    helper.formatTournamentTime(start, "America/Los_Angeles"),
    "Nov 30 3:00 PM"
  );
  assert.equal(
    helper.formatTournamentTime(start, "America/New_York"),
    "Nov 30 6:00 PM"
  );
});

test("Rendered tournament cells retain UTC times across observer refreshes", () => {
  const helper = loadModule(
    "src/utils/time/timeHelpers.ts",
    {},
    {
      "date-fns": require("date-fns"),
      "date-fns-tz": require("date-fns-tz"),
      luxon: require("luxon"),
    }
  );
  const scraper = loadModule(
    "src/utils/scrapers/getTournamentData.ts",
    {},
    {
      "@/constants/tournaments": {},
      "@/utils/time/timeHelpers": helper,
      "@/utils/scrapers/getViewMode": { default: () => ({ isRow: true }) },
    }
  );
  const source = { value: "America/New_York" };
  const cell = { textContent: "Nov 30 6:00 PM" };
  const start = scraper.readTournamentStart(cell, "1", source);
  scraper.renderTournamentStart(
    cell,
    { id: "1", start },
    { value: "America/Los_Angeles" }
  );
  assert.equal(cell.textContent, "Nov 30 3:00 PM");
  assert.equal(scraper.readTournamentStart(cell, "1", source), start);
  cell.textContent = "Nov 30 7:00 PM";
  assert.equal(
    scraper.readTournamentStart(cell, "1", source),
    helper.toUtcIso(source, cell.textContent)
  );
  cell.textContent = "Nov 30 3:00 PM";
  assert.equal(
    scraper.readTournamentStart(cell, "2", source),
    helper.toUtcIso(source, cell.textContent)
  );
});

test("Actual filter and calendar conversion pipeline retains matching tournament times", async () => {
  const config = {
    FILTER_KEYS: { gameFilter: "game_filter", buyInFilter: "buy_in_filter" },
  };
  const { WptFilterMap } = loadModule(
    "src/constants/filters.ts",
    {},
    {
      "@/config/chrome": config,
      "@/components/filters/Filters.module.scss": { default: {} },
    }
  );
  const filters = loadModule(
    "src/utils/filter/filterHelpers.ts",
    {},
    {
      "@/constants/filters": { WptFilterMap },
    }
  );
  const converter = loadModule("src/services/googleCalendarService.ts", {});
  const start = "2026-11-30T23:00:00.000Z";
  const data = {
    timeZone: { value: "America/Los_Angeles" },
    timestamp: new Date(0),
    tournaments: [
      {
        id: "1",
        name: "Synthetic matching tournament",
        start,
        game: "NL HOLDEM",
        buyin: "500 TP",
      },
      {
        id: "2",
        name: "Synthetic excluded tournament",
        start,
        game: "PL OMAHA",
        buyin: "500 TP",
      },
    ],
  };
  let cached;
  let filterState = filters.buildDefaultFilters();
  const service = loadModule(
    "src/services/tournamentCalendarService.ts",
    {},
    {
      "@/constants/messages": {
        MessageTypes: {
          SAVE_TOURNAMENTS: "SAVE_TOURNAMENTS",
          GET_FILTERS: "GET_FILTERS",
          SAVE_CALENDAR_EVENTS: "SAVE_CALENDAR_EVENTS",
        },
      },
      "@/services/messageService": {
        sendMessage: async (type, payload) => {
          if (type === "SAVE_CALENDAR_EVENTS") cached = payload.calendarData;
          return { success: true, filters: filterState };
        },
      },
      "@/utils/filter/filterHelpers": filters,
      "@/services/googleCalendarService": converter,
    }
  );
  await service.refreshTournamentEvents(data);
  assert.equal(cached.calendarEvents.length, 1);
  assert.equal(cached.calendarEvents[0].summary, data.tournaments[0].name);
  assert.equal(cached.calendarEvents[0].start.dateTime, start);
  assert.equal(cached.calendarEvents[0].start.timeZone, "America/Los_Angeles");
  assert.equal(
    cached.calendarEvents[0].end.dateTime,
    "2026-12-01T00:00:00.000Z"
  );
  filterState.game_filter["PL OMAHA"] = true;
  await service.refreshTournamentEvents(data);
  assert.equal(cached.calendarEvents.length, 2);
  filterState.buy_in_filter["500 TP"] = false;
  await service.refreshTournamentEvents(data);
  assert.equal(cached.calendarEvents.length, 0);
});

test("Identical calendar candidates do not trigger a cache write for timestamp changes", async () => {
  let handler;
  let writes = 0;
  let cached = { calendarEvents: [{ summary: "Synthetic" }], timestamp: "old" };
  const listener = loadModule(
    "src/listeners/saveCalendarEventsListener.ts",
    {},
    {
      "@/constants/chromeStorage": {
        StorageMap: { SAVE_CALENDAR_EVENTS: "calendar_events" },
      },
      "@/constants/messages": {
        MessageTypes: { SAVE_CALENDAR_EVENTS: "SAVE_CALENDAR_EVENTS" },
      },
      "@/constants/warnings": {
        WarningCodeMap: { SAVE_CALENDAR_EVENTS: "empty" },
      },
      "@/services/messageService": {
        onMessage: (_, fn) => {
          handler = fn;
        },
      },
      "@/services/storageService": {
        getLocalStorageItem: async () => cached,
        setLocalStorageItem: async (_, value) => {
          cached = value;
          writes++;
        },
      },
      "@/utils/messages/warnings": {
        reportWarning: () => assert.fail("Unexpected warning"),
      },
    }
  );
  listener.default();
  assert.equal(
    (await handler({ calendarData: { ...cached, timestamp: "new" } })).success,
    true
  );
  assert.equal(writes, 0);
  assert.equal(
    (await handler({ calendarData: { calendarEvents: [], timestamp: "new" } }))
      .success,
    true
  );
  assert.equal(writes, 1);
  assert.equal(cached.calendarEvents.length, 0);
});
