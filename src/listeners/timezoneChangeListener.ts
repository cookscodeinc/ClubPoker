/*!
 * timezoneChangeListener.ts for ClubPoker Chrome Extension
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

import { SYNC_STORAGE_KEYS } from "@/config/chrome";
import { DEFAULT_TIMEZONE } from "@/constants/timezone";
import { MessageTypes } from "@/constants/messages";
import { WarningCodeMap } from "@/constants/warnings";
import { clubwptDomUpdater } from "@/content/dom/TournamentDataUpdater";
import { refreshTournamentEvents } from "@/services/tournamentCalendarService";
import getTournamentsFromDom from "@/utils/scrapers/getTournamentData";
import { reportWarning } from "@/utils/messages/warnings";

/*
 * Handles DOM updates when timezone is modified within chrome.sync storage.
 */
const timezoneChangeListener = (): void => {
  const messageType = MessageTypes.TIMEZONE_CHANGE;
  const warningCode = WarningCodeMap.TIMEZONE_CHANGE;
  const update = async (): Promise<void> => {
    const tournaments = getTournamentsFromDom(DEFAULT_TIMEZONE);
    if (!tournaments.tournaments.length) {
      reportWarning(warningCode, messageType);
      return;
    }
    await refreshTournamentEvents(await clubwptDomUpdater(tournaments));
  };
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (
      areaName === "sync" &&
      (changes[SYNC_STORAGE_KEYS.timezone] ||
        changes[SYNC_STORAGE_KEYS.filters])
    ) {
      void update().catch(() => {
        reportWarning(warningCode, messageType);
      });
    }
  });
};

export default timezoneChangeListener;
