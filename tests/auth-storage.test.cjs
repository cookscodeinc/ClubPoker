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

function loadApi(getAuthToken, lastError) {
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
    console: { error() {} },
  });
}

test("Chrome identity returns the access token without syncing it", async () => {
  const api = loadApi((options, callback) => {
    assert.equal(options.interactive, true);
    callback("synthetic-test-token");
  });
  assert.equal(await api.getToken(), "synthetic-test-token");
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
