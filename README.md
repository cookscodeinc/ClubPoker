<!--
  Auto-generated file. Do not edit directly.
  Edit docs/README.md instead.
  Run make readme to regenerate this file.
-->
# ClubPoker Chrome Extension

[![License](https://img.shields.io/github/license/cookscodeinc/ClubPoker)](https://github.com/cookscodeinc/ClubPoker/blob/main/LICENSE.md)

## Overview

This is a Chrome extension intended to interface with clubwpt.com.  It offers the ability to modify timezone for tournaments viewed on [lobby.clubwpt.com](https://lobby.clubwpt.com/) site. And save specified tournaments to a users Google Calendar for easy reminders.

Unofficial helper tool for  ClubWPT's website. Not affiliated with WPT in any way. This Chrome extension scrapes tournament information from the ClubWPT lobby website modifies live tournament times for user specified timezone and allows the ability to add tournaments to a specified Google Calendar. No longer will you miss the large daily tournaments.

***

**CI/CD Check List:**

* ![lint-check](https://github.com/cookscodeinc/ClubPoker/actions/workflows/lint-check.yml/badge.svg)
* ![format-check](https://github.com/cookscodeinc/ClubPoker/actions/workflows/format-check.yml/badge.svg)
* ![spellcheck](https://github.com/cookscodeinc/ClubPoker/actions/workflows/spellcheck.yml/badge.svg)

***

## Chrome Store Installation

Navigate to the Chrome Web Store and [download](https://chromewebstore.google.com/detail/clubpoker/bnnhlonpnkdahlgdihflafccalglcgej) for quick installation into Google Chrome.

## Source Code Installation

1. Open Google Chrome and navigate to `chrome://extensions/`.
2. Enable "Developer mode".
3. Clone or download this repository.
4. Install locked dependencies and build the Chrome extension from source.
    ``` shell
    $ npm ci --legacy-peer-deps
    $ npm run build
    ```
5. Click "Load unpacked" and select the generated `.output/chrome-mv3/` directory.

## Usage

1. Navigate to the [ClubWPT](https://lobby.clubwpt.com/) lobby website.
2. Click on the extension icon to open the popup.
3. Click the "Scrape Tournaments" button.
4. Select **Connect to Google Calendar** if authorization is required, then choose a calendar.
5. Review the tournament events and use the calendar update button to add them.

   Opening the popup and refreshing events use silent authorization. ClubPoker
   requests interactive authorization only when you select the connect button.
   Firefox Calendar authorization remains unsupported until its OAuth client
   and redirect configuration are verified.

## Development

The shared TypeScript build conventions are adapted to the existing WXT application.
Use Node.js 24 and the committed npm lockfile.

```shell
make npm-ci
make format-check lint-check spellcheck typing-check test-auth
make npm-build npm-zip storybook-build docs-build
```

### Browser release candidates

Build and package Firefox from the same locked dependencies:

```shell
make npm-build-firefox npm-zip-firefox
```

The Firefox ZIP and source ZIP are generated in `.output/`. Firefox packaging
is supported; Google Calendar authentication and store consent requirements
still require validation before publication.

The **Browser Release Artifacts** GitHub Actions workflow can be dispatched
from `main` with the existing package version. It validates and preserves
Chrome, Firefox and source ZIP files with SHA256 checksums. It does not create
a GitHub release, change the version or submit to either browser store.

Use `make npm-audit` to inspect dependency advisories; the audit intentionally returns a failure when findings remain. Browser interaction tests still require a working Vitest/Storybook browser environment.

### Pre-commit commands

1. Auto fix linting errors and improve code quality.
    ``` shell
    $ npm run lint-fix
    ```
2. Auto fix code formatting to improve readability and my sanity.
    ``` shell
    $ npm run pretty
    ```

### Documentation
API documentation is generated with TypeDoc and `scripts/inject-front-matter.cjs`. Run `make docs-build` from the project root to regenerate the API pages and root README.
1. Run the following command to update documentation.
    ``` shell
    $ npm run docs
    ```
2. Next Move to the ```./docs``` directory
3. First, run the clean command.
    ``` shell
    $ bundle exec jekyll clean
    ```
4. Second, run the build command.
    ``` shell
    $ bundle exec jekyll build
    ```
5. Finally, run the serve command and preview docs locally on ```http://127.0.0.1:4000/```
    ``` shell
    $ bundle exec jekyll serve
    ```

**Note:** Update documentation after updating ```excludes``` within on of the following index.   files:

* [api, services, types]
* or create a new index.ts file and update the following files:
  1. typedoc.json -> Entry points for typedoc
  2. tsconfig.json -> Allows includes with '@' for example '@types'
  3. wxt.config.ts -> Configures the WXT extension build.

[Documentation](https://cookscodeinc.github.io/ClubPoker/) is built from index.ts files at head of the following folders: [api, services, types]

### Storybook

**Note:** The current Storybook dependency set requires `npm ci --legacy-peer-deps`. Use the committed lockfile for reproducible installation.

1. Build package components for use in storybook.
    ``` shell
    $ npm run build-storybook
    ```
2. Host storybook webpage
    ``` shell
    $ npm run storybook
    ```

### Permissions

* **`identity`**: Required for OAuth2 authentication with Google Calendar.
* **`storage`**: Stores extension settings and state.

The WXT-generated content script is registered for ClubWPT website URLs.

## Design

* **`wxt.config.ts`**: Configures the generated Manifest V3 extension.
* **`src/entrypoints/content.ts`**: Content script for tournament data.
* **`src/entrypoints/background.ts`**: Background service worker.
* **`src/entrypoints/popup/`**: Popup UI entry point.
* **`src/components/`**: Reusable UI components.

### Helpful Links

* [Icons](https://mui.com/material-ui/material-icons/?query=ques)
* [Poker Icons](https://www.freepik.com/icons/poker)

## License

Copyright (c) 2025-2026, Jared Cook

This project is licensed under the **GPL-3.0-or-later License**.
See the [LICENSE](https://github.com/cookscodeinc/ClubPoker/blob/main/LICENSE.md) file for the full license text.

SPDX-License-Identifier: GPL-3.0-or-later
