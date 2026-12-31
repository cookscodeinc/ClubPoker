# Makefile for ClubPoker Chrome Extension
#
# SPDX-FileCopyrightText: Copyright (c) 2025-2026, Jared W. Cook
# SPDX-License-Identifier: GPL-3.0-or-later
#
# This program is free software: you can redistribute it and/or modify
# it under the terms of the GNU General Public License as published by
# the Free Software Foundation, either version 3 of the License, or
# (at your option) any later version.
#
# This program is distributed in the hope that it will be useful,
# but WITHOUT ANY WARRANTY; without even the implied warranty of
# MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
# GNU General Public License for more details.
#
# You should have received a copy of the GNU General Public License
# along with this program.  If not, see <www.gnu.org>.
# --------------------------------------------------
# ⚙️ Environment Settings
# --------------------------------------------------
SHELL := /bin/bash
.DEFAULT_GOAL := help
V ?= 0
NPM ?= npm
ifeq ($(V),0)
    AT = @
else
    AT =
endif

.PHONY: npm-install npm-ci npm-outdated prettier-check prettier-fix \
    format-check format-fix lint-check lint-fix spellcheck tsc-check \
    typing-check npm-build npm-zip npm-build-firefox npm-zip-firefox storybook-dev storybook-build \
    typedoc-build docs-build readme npm-audit security test-auth test-release test-storybook test-browser browser-install check help

# --------------------------------------------------
# 🧬 Dependencies
# --------------------------------------------------
npm-install: ## Install or update dependencies within declared ranges.
	$(AT)$(NPM) install --legacy-peer-deps

npm-ci: ## Install exact locked dependencies.
	$(AT)$(NPM) ci --legacy-peer-deps

npm-outdated: ## Inspect outdated dependencies.
	$(AT)$(NPM) outdated

# --------------------------------------------------
# 🎨 Formatting and linting
# --------------------------------------------------
prettier-check: ## Check source formatting.
	$(AT)$(NPM) run pretty-check

prettier-fix: ## Format sources.
	$(AT)$(NPM) run pretty

format-check: prettier-check
format-fix: prettier-fix

lint-check: ## Run ESLint and Stylelint.
	$(AT)$(NPM) run lint-check

lint-fix: ## Apply ESLint and Stylelint fixes.
	$(AT)$(NPM) run lint-fix

spellcheck: ## Check source spelling.
	$(AT)$(NPM) run spellcheck

tsc-check: ## Check TypeScript types.
	$(AT)$(NPM) run compile

typing-check: tsc-check

# --------------------------------------------------
# 📦 Packaging
# --------------------------------------------------
npm-build: ## Build the Chrome extension.
	$(AT)$(NPM) run build

npm-zip: ## Package the Chrome extension locally.
	$(AT)$(NPM) run zip

npm-build-firefox: ## Build the Firefox extension.
	$(AT)$(NPM) run build:firefox

npm-zip-firefox: ## Package the Firefox extension and source archive locally.
	$(AT)$(NPM) run zip:firefox

# --------------------------------------------------
# 📚 Documentation
# --------------------------------------------------
storybook-dev: ## Start the Storybook development server.
	$(AT)$(NPM) run storybook

storybook-build: ## Build static Storybook documentation.
	$(AT)$(NPM) run build-storybook

typedoc-build: ## Generate TypeDoc API pages and Jekyll front matter.
	$(AT)$(NPM) run docs

readme: ## Regenerate the root README from the canonical docs source.
	$(AT){ printf '%s\n' '<!--' '  Auto-generated file. Do not edit directly.' \
	    '  Edit docs/README.md instead.' '  Run make readme to regenerate this file.' '-->'; \
	    cat docs/README.md; } > README.md

docs-build: typedoc-build readme

# --------------------------------------------------
# 🛡️ Security
# --------------------------------------------------
npm-audit: ## Audit all npm dependencies.
	$(AT)$(NPM) audit

security: npm-audit

test-auth: ## Run mocked authentication storage regression tests.
	$(AT)node --test tests/auth-storage.test.cjs

test-release: ## Run offline shared release and Chrome Store safety tests.
	$(AT)PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p "test_*release*.py"

browser-install: ## Install the locked Playwright Chromium browser.
	$(AT)$(NPM) exec --offline -- playwright install chromium

test-browser: npm-build ## Test the unpacked Chrome extension in an isolated browser.
	$(AT)node --test tests/browser/extension.test.cjs

test-storybook: ## Run Storybook component tests in a browser.
	$(AT)$(NPM) run test-storybook

check: ## Run static checks and authentication and release regression tests.
	$(AT)$(MAKE) format-check lint-check spellcheck typing-check test-auth test-release

help: ## Show available build targets.
	$(AT)awk 'BEGIN {FS = ":.*## "} /^[a-zA-Z0-9_-]+:.*## / {printf "%-20s %s\n", $$1, $$2}' $(MAKEFILE_LIST)
