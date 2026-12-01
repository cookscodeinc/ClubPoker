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
      "@/services/tournamentCacheService": {
        readTournamentCalendar: async () => null,
      },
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

test("Time zone changes update the lobby display without requiring a new collection", async () => {
  let changed;
  let updates = 0;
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
  assert.equal(updates, 1);
});

test("Successful lobby collection persists the raw tournament snapshot", async () => {
  const data = { tournaments: [{ id: "synthetic" }] };
  const calls = [];
  const service = loadModule(
    "src/services/tournamentCalendarService.ts",
    {},
    {
      "@/constants/messages": {
        MessageTypes: { SAVE_TOURNAMENTS: "SAVE_TOURNAMENTS" },
      },
      "@/services/messageService": {
        sendMessage: async (type, payload) => {
          calls.push([type, payload]);
          return { success: true };
        },
      },
    }
  );
  await service.refreshTournamentEvents(data);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "SAVE_TOURNAMENTS");
  assert.equal(calls[0][1].tournamentData, data);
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

function cacheHarness() {
  const config = {
    FILTER_KEYS: { gameFilter: "game_filter", buyInFilter: "buy_in_filter" },
    LOCAL_STORAGE_KEYS: { tournaments: "tournament_snapshot_v2" },
    SYNC_STORAGE_KEYS: { timezone: "timezone", filters: "filters" },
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
  let cached = null;
  let writes = 0;
  let failWrite = false;
  const preferences = {
    filters: filters.buildDefaultFilters(),
    timezone: { value: "America/Los_Angeles" },
  };
  const imports = {
    "@/config/chrome": config,
    "@/services/storageService": {
      getLocalStorageItem: async (key) => {
        assert.equal(key, config.LOCAL_STORAGE_KEYS.tournaments);
        return cached;
      },
      getSyncStorageItem: async (key) => preferences[key] ?? null,
      setLocalStorageItem: async (key, value) => {
        assert.equal(key, config.LOCAL_STORAGE_KEYS.tournaments);
        if (failWrite) throw new Error("Synthetic storage failure");
        cached = JSON.parse(JSON.stringify(value));
        writes++;
      },
    },
    "@/services/googleCalendarService": converter,
    "@/utils/filter/filterHelpers": filters,
  };
  const load = () =>
    loadModule("src/services/tournamentCacheService.ts", {}, imports);
  const start = "2026-11-30T23:00:00.000Z";
  const data = {
    timeZone: { value: "America/New_York" },
    timestamp: "2026-11-30T22:00:00.000Z",
    tournaments: [
      {
        id: "1",
        name: "Matching tournament",
        start,
        game: "NL HOLDEM",
        buyin: "500 TP",
      },
      {
        id: "2",
        name: "Excluded tournament",
        start,
        game: "PL OMAHA",
        buyin: "500 TP",
      },
      {
        id: "3",
        name: "Past tournament",
        start: "2026-11-30T20:00:00.000Z",
        game: "NL HOLDEM",
        buyin: "500 TP",
      },
    ],
  };
  return {
    load,
    data,
    preferences,
    get cached() {
      return cached;
    },
    get writes() {
      return writes;
    },
    set failWrite(value) {
      failWrite = value;
    },
  };
}

test("Persistent cache rebuilds calendar events with filters and timezone after worker restart", async () => {
  const h = cacheHarness();
  const now = Date.parse("2026-11-30T22:30:00.000Z");
  assert.equal(await h.load().readTournamentCalendar(now), null);
  assert.equal(await h.load().saveTournamentSnapshot(h.data), true);
  const restarted = h.load();
  let result = await restarted.readTournamentCalendar(now);
  assert.equal(result.calendarEvents.length, 1);
  assert.equal(result.calendarEvents[0].summary, "Matching tournament");
  assert.equal(
    result.calendarEvents[0].start.dateTime,
    h.data.tournaments[0].start
  );
  assert.equal(result.calendarEvents[0].start.timeZone, "America/Los_Angeles");
  assert.equal(
    result.calendarEvents[0].end.dateTime,
    "2026-12-01T00:00:00.000Z"
  );
  assert.equal(result.timestamp, h.data.timestamp);
  h.preferences.filters.game_filter["PL OMAHA"] = true;
  h.preferences.timezone = { value: "America/New_York" };
  result = await restarted.readTournamentCalendar(now);
  assert.equal(result.calendarEvents.length, 2);
  assert.equal(result.calendarEvents[0].start.timeZone, "America/New_York");
  assert.equal(
    result.calendarEvents[0].start.dateTime,
    h.data.tournaments[0].start
  );
  h.preferences.filters.buy_in_filter["500 TP"] = false;
  assert.equal(
    (await restarted.readTournamentCalendar(now)).calendarEvents.length,
    0
  );
  assert.equal(h.writes, 1);
});

test("Empty invalid and older collections cannot overwrite last good cache", async () => {
  const h = cacheHarness();
  const cache = h.load();
  assert.equal(await cache.saveTournamentSnapshot(h.data), true);
  const expected = h.cached;
  for (const invalid of [
    null,
    { ...h.data, tournaments: [] },
    { ...h.data, timestamp: "invalid" },
    { ...h.data, tournaments: [null] },
    {
      ...h.data,
      tournaments: [{ ...h.data.tournaments[0], start: "invalid" }],
    },
    { ...h.data, timestamp: "2026-11-30T21:00:00.000Z" },
  ])
    assert.equal(await cache.saveTournamentSnapshot(invalid), false);
  assert.equal(h.cached, expected);
  assert.equal(h.writes, 1);
});

test("Failed cache write retains previous collection and allows later successful refresh", async () => {
  const h = cacheHarness();
  const cache = h.load();
  await cache.saveTournamentSnapshot(h.data);
  h.failWrite = true;
  const newer = { ...h.data, timestamp: "2026-11-30T22:05:00.000Z" };
  await assert.rejects(
    cache.saveTournamentSnapshot(newer),
    /Synthetic storage failure/
  );
  assert.equal(h.cached.timestamp, h.data.timestamp);
  h.failWrite = false;
  assert.equal(await cache.saveTournamentSnapshot(newer), true);
  assert.equal(h.cached.timestamp, newer.timestamp);
});

test("Identical collection does not rewrite cache within a minute", async () => {
  const h = cacheHarness();
  const cache = h.load();
  await cache.saveTournamentSnapshot(h.data);
  await cache.saveTournamentSnapshot({
    ...h.data,
    timestamp: "2026-11-30T22:00:30.000Z",
  });
  assert.equal(h.writes, 1);
  await cache.saveTournamentSnapshot({
    ...h.data,
    timestamp: "2026-11-30T22:01:01.000Z",
  });
  assert.equal(h.writes, 2);
});

test("Concurrent older snapshot cannot replace newer successful collection", async () => {
  const h = cacheHarness();
  const cache = h.load();
  const newest = { ...h.data, timestamp: "2026-11-30T22:05:00.000Z" };
  const results = await Promise.all([
    cache.saveTournamentSnapshot(newest),
    cache.saveTournamentSnapshot(h.data),
  ]);
  assert.deepEqual(results, [true, false]);
  assert.equal(h.cached.timestamp, newest.timestamp);
});

test("Page reload acknowledges without deleting last good collection", async () => {
  let handler;
  const listener = loadModule(
    "src/listeners/pageReloadListener.ts",
    {},
    {
      "@/constants/messages": {
        MessageTypes: { PAGE_RELOADED: "PAGE_RELOADED" },
      },
      "@/services/messageService": {
        onMessage: (_, fn) => {
          handler = fn;
        },
      },
    }
  );
  listener.default();
  assert.equal((await handler()).success, true);
});

test("Refresh opens only the configured lobby in an inactive tab and reports failure", async () => {
  let handler;
  const calls = [];
  let fail = false;
  const listener = loadModule(
    "src/listeners/refreshTournamentsListener.ts",
    {
      chrome: {
        tabs: {
          create: async (options) => {
            calls.push(options);
            if (fail) throw Error("Synthetic failure");
          },
        },
      },
    },
    {
      "@/config/chrome": { CLUB_WPT_URL: "https://lobby.clubwpt.com/" },
      "@/constants/messages": {
        MessageTypes: { REFRESH_TOURNAMENTS: "REFRESH_TOURNAMENTS" },
      },
      "@/services/messageService": {
        onMessage: (_, fn) => {
          handler = fn;
        },
      },
    }
  );
  listener.default();
  assert.equal(calls.length, 0);
  assert.equal((await handler()).success, true);
  assert.equal(calls[0].url, "https://lobby.clubwpt.com/");
  assert.equal(calls[0].active, false);
  fail = true;
  assert.equal((await handler()).success, false);
});

test("Only calendar-relevant schedule changes trigger a calendar refresh", () => {
  const { tournamentScheduleKey } = loadModule(
    "src/utils/tournamentUtils.ts",
    {}
  );
  const { data } = cacheHarness();
  const changed = {
    ...data,
    timestamp: "2026-11-30T22:10:00.000Z",
    tournaments: data.tournaments
      .map((t) => ({ ...t, enrolled: 42, status: "Updated" }))
      .reverse(),
  };
  assert.equal(tournamentScheduleKey(data), tournamentScheduleKey(changed));
  changed.tournaments[0].start = "2026-12-01T00:00:00.000Z";
  assert.notEqual(tournamentScheduleKey(data), tournamentScheduleKey(changed));
});
