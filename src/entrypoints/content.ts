/*!
 * content.ts for ClubPoker Chrome Extension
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

import observeTournamentData from "@/utils/observers/observeTournamentData";
import { registerContentListeners } from "@/listeners";
import { sendMessage } from "@/services/messageService";
import { MessageTypes } from "@/constants/messages";
import { clubwptDomUpdater } from "@/content/dom/TournamentDataUpdater";
import { refreshTournamentEvents } from "@/services/tournamentCalendarService";

export default defineContentScript({
  // This replaces your old manifest.json content_scripts entry
  matches: ["https://clubwpt.com/*", "https://*.clubwpt.com/*"],

  main() {
    console.log("lobby.clubwpt.com Content Script Started:");
    const initialize = async () => {
      await sendMessage(MessageTypes.PAGE_RELOADED);
      observeTournamentData(async (data) => {
        const adjusted = await clubwptDomUpdater(data);
        await refreshTournamentEvents(adjusted);
      });
    };
    void initialize().catch(() => {
      console.warn("Unable to initialize tournament data.");
    });

    registerContentListeners();
  },
});
