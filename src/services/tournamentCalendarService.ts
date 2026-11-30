/*!
 * tournamentCalendarService.ts for ClubPoker Chrome Extension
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

import { MessageTypes } from "@/constants/messages";
import { sendMessage } from "@/services/messageService";
import { tournamentsToCalendarEvents } from "@/services/googleCalendarService";
import { applyTournamentFilters } from "@/utils/filter/filterHelpers";
import type { Tournaments } from "@types";

/* Persist the latest tournament snapshot and its filtered calendar events. */
export const refreshTournamentEvents = async (
  data: Tournaments
): Promise<void> => {
  const saved = await sendMessage(MessageTypes.SAVE_TOURNAMENTS, {
    tournamentData: data,
  });
  if (!saved.success) throw new Error("Unable to save tournament data");
  const { filters } = await sendMessage(MessageTypes.GET_FILTERS);
  const filtered = applyTournamentFilters(data, filters);
  const events = await sendMessage(MessageTypes.SAVE_CALENDAR_EVENTS, {
    calendarData: tournamentsToCalendarEvents(filtered),
  });
  if (!events.success) throw new Error("Unable to save calendar events");
};
