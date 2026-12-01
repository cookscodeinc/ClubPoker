/*!
 * tournamentCacheService.ts for ClubPoker Chrome Extension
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

import { LOCAL_STORAGE_KEYS, SYNC_STORAGE_KEYS } from "@/config/chrome";
import {
  getLocalStorageItem,
  getSyncStorageItem,
  setLocalStorageItem,
} from "@/services/storageService";
import { tournamentsToCalendarEvents } from "@/services/googleCalendarService";
import {
  applyTournamentFilters,
  buildDefaultFilters,
} from "@/utils/filter/filterHelpers";
import type {
  CalendarEvents,
  FiltersState,
  Timezone,
  Tournaments,
} from "@types";

const validSnapshot = (
  snapshot: Tournaments | null | undefined
): snapshot is Tournaments =>
  !!snapshot &&
  Number.isFinite(new Date(snapshot.timestamp).getTime()) &&
  typeof snapshot.timeZone?.value === "string" &&
  Array.isArray(snapshot.tournaments) &&
  snapshot.tournaments.length > 0 &&
  snapshot.tournaments.every(
    (tournament) =>
      !!tournament &&
      typeof tournament.id === "string" &&
      !!tournament.id &&
      typeof tournament.name === "string" &&
      typeof tournament.game === "string" &&
      typeof tournament.buyin === "string" &&
      typeof tournament.start === "string" &&
      Number.isFinite(Date.parse(tournament.start))
  );

// Serialize snapshot writes within the background worker, so a slower old
// observer cannot replace a newer successful collection.
let pending: Promise<unknown> = Promise.resolve();

export const saveTournamentSnapshot = (
  snapshot: Tournaments
): Promise<boolean> => {
  const write = pending.then(async () => {
    if (!validSnapshot(snapshot)) return false;
    const previous = await getLocalStorageItem<Tournaments>(
      LOCAL_STORAGE_KEYS.tournaments
    );
    if (
      validSnapshot(previous) &&
      new Date(previous.timestamp).getTime() >
        new Date(snapshot.timestamp).getTime()
    )
      return false;
    if (
      validSnapshot(previous) &&
      new Date(snapshot.timestamp).getTime() -
        new Date(previous.timestamp).getTime() <
        60000 &&
      JSON.stringify(previous.tournaments) ===
        JSON.stringify(snapshot.tournaments) &&
      previous.timeZone.value === snapshot.timeZone.value
    )
      return true;
    await setLocalStorageItem(LOCAL_STORAGE_KEYS.tournaments, snapshot);
    return true;
  });
  pending = write.catch(() => {});
  return write;
};

export const readTournamentCalendar = async (
  now = Date.now()
): Promise<CalendarEvents | null> => {
  const snapshot = await getLocalStorageItem<Tournaments>(
    LOCAL_STORAGE_KEYS.tournaments
  );
  if (!validSnapshot(snapshot)) return null;
  const [filters, timezone] = await Promise.all([
    getSyncStorageItem<FiltersState>(SYNC_STORAGE_KEYS.filters),
    getSyncStorageItem<Timezone>(SYNC_STORAGE_KEYS.timezone),
  ]);
  const upcoming: Tournaments = {
    ...snapshot,
    timeZone: timezone ?? snapshot.timeZone,
    tournaments: snapshot.tournaments.filter(
      (tournament) => Date.parse(tournament.start) > now
    ),
  };
  return tournamentsToCalendarEvents(
    applyTournamentFilters(upcoming, filters ?? buildDefaultFilters())
  );
};
