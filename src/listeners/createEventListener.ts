/*!
 * createEventListener.ts for ClubPoker Chrome Extension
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

import { createEvent } from "@/api/googleCalendarApi";
import { MessageTypes } from "@/constants/messages";
import type { ResponseMap } from "@/constants/responses";
import { WarningCodeMap } from "@/constants/warnings";
import { onMessage, sendMessage } from "@/services/messageService";
import type { CalendarEvent, CalendarEvents } from "@types";
import { createWarning } from "@/utils/messages/warnings";

/*
 * Creates Google Calendar Event using the Google Calendar API
 * Returns CalendarEvents
 */
const createEventsListener = (): void => {
  const messageType = MessageTypes.CREATE_EVENT;
  const warningCode = WarningCodeMap.CREATE_EVENT;
  onMessage(messageType, async (payload) => {
    const calendar = payload.calendarData.calendar;
    const events = payload.calendarData.calendarEvents;
    const timestamp = payload.calendarData.timestamp;
    if (calendar) {
      try {
        // Wait for every write before returning a partial failure.
        const results = await Promise.allSettled(
          events.map((event) => createEvent(calendar.id, event))
        );
        const savedEvents: CalendarEvent[] = [];
        for (const result of results) {
          if (result.status === "rejected") {
            throw new Error(
              "One or more calendar events could not be created."
            );
          }
          savedEvents.push(result.value);
        }
        const resolvedEvents: CalendarEvents = {
          calendar,
          calendarEvents: savedEvents,
          timestamp,
        };
        const response: ResponseMap[typeof messageType] = {
          success: true,
          calendarData: resolvedEvents,
        };
        return response;
      } catch {
        // A partial failure requires refreshing the calendar before retrying.
      }
    }
    void sendMessage(MessageTypes.WARNING, {
      warning: createWarning(warningCode, messageType),
    }).catch(() => {});
    return { success: false, calendarData: null };
  });
};

export default createEventsListener;
