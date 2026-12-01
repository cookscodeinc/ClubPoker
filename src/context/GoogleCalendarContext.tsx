/*!
 * GoogleCalendarContext.tsx for ClubPoker Chrome Extension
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

import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
} from "react";
import type { ReactNode } from "react";
import type { Calendar, CalendarEvent, CalendarEvents } from "@types";
import { sendMessage } from "@/services/messageService";
import { LOCAL_STORAGE_KEYS, SYNC_STORAGE_KEYS } from "@/config/chrome";
import { MessageTypes } from "@/constants/messages";
import { tournamentScheduleKey } from "@/utils/tournamentUtils";
import { normalizeDateTime } from "@/utils/time/timeHelpers";

interface CalendarContextValue {
  calendars: Calendar[];
  selectedCalendar: Calendar | null;
  setSelectedCalendar: (calendar: Calendar | null) => void;
  calendarLoading: boolean;
  calendarError: string | null;
  connectCalendar: () => void;
  events: CalendarEvent[];
  lastCollected: string | null;
  refreshTournaments: () => void;
  refreshNotice: string | null;
  refreshLoading: boolean;
  setEvents: (events: CalendarEvent[]) => void;
  setEventsRefresh: (refresh: boolean) => void;
  eventsLoading: boolean;
  eventsError: string | null;
  handleCreateEvents: () => void;
}

const CalendarContext = createContext<CalendarContextValue | undefined>(
  undefined
);

export const CalendarProvider: React.FC<{ children: ReactNode }> = ({
  children,
}) => {
  const [calendars, setCalendars] = useState<Calendar[]>([]);
  const [selectedCalendar, setSelectedCalendar] = useState<Calendar | null>(
    null
  );
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [calendarError, setCalendarError] = useState<string | null>(null);

  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [eventsRefresh, setEventsRefresh] = useState(false);
  const [cacheRevision, setCacheRevision] = useState(0);
  const [lastCollected, setLastCollected] = useState<string | null>(null);
  const [refreshNotice, setRefreshNotice] = useState<string | null>(null);
  const [refreshLoading, setRefreshLoading] = useState(false);
  const [eventsLoading, setEventLoading] = useState(false);
  const [eventsWriting, setEventsWriting] = useState(false);
  const [eventsError, setEventError] = useState<string | null>(null);

  const loadCalendars = useCallback(async (interactive: boolean) => {
    setCalendarLoading(true);
    setCalendarError(null);
    try {
      const saved = await sendMessage(MessageTypes.GET_CALENDAR);
      const response = await sendMessage(MessageTypes.LIST_CALENDARS, {
        interactive,
      });
      if (!response?.success) {
        setCalendars([]);
        setSelectedCalendar(null);
        setEvents([]);
        setCalendarError(
          interactive
            ? "Unable to connect to Google Calendar. Try again or check browser support."
            : "Connect to Google Calendar to view and update events."
        );
        return;
      }
      const cals = response.calendars;
      setCalendars(cals);
      setSelectedCalendar(
        cals.find((calendar) => calendar.id === saved?.calendar?.id) ??
          cals[0] ??
          null
      );
      if (cals.length === 0) setEvents([]);
    } catch {
      setCalendars([]);
      setSelectedCalendar(null);
      setEvents([]);
      setCalendarError(
        "Unable to load calendars. Connect to Google Calendar and try again."
      );
    } finally {
      setCalendarLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCalendars(false);
  }, [loadCalendars]);

  const connectCalendar = () => {
    setEventError(null);
    void loadCalendars(true);
  };

  useEffect(() => {
    if (typeof chrome === "undefined" || !chrome.storage?.onChanged) return;
    const onChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string
    ) => {
      const snapshot = changes[LOCAL_STORAGE_KEYS.tournaments];
      if (area === "local" && snapshot) {
        const date = new Date(snapshot.newValue?.timestamp);
        setLastCollected(
          Number.isFinite(date.getTime()) ? date.toISOString() : null
        );
        setRefreshNotice(null);
        if (
          tournamentScheduleKey(snapshot.oldValue) !==
          tournamentScheduleKey(snapshot.newValue)
        ) {
          setCacheRevision((revision) => revision + 1);
        }
      } else if (
        area === "sync" &&
        (changes[SYNC_STORAGE_KEYS.filters] ||
          changes[SYNC_STORAGE_KEYS.timezone])
      ) {
        setCacheRevision((revision) => revision + 1);
      }
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void sendMessage(MessageTypes.GET_CALENDAR_EVENTS)
      .then((response) => {
        const timestamp = response.calendarData?.timestamp;
        const date = timestamp ? new Date(timestamp) : null;
        if (!cancelled)
          setLastCollected(
            date && Number.isFinite(date.getTime()) ? date.toISOString() : null
          );
      })
      .catch(() => {
        if (!cancelled) setLastCollected(null);
      });
    return () => {
      cancelled = true;
    };
  }, [cacheRevision]);

  const refreshTournaments = async () => {
    if (refreshLoading) return;
    setRefreshLoading(true);
    setRefreshNotice("Opening the lobby in a background tab…");
    try {
      const result = await sendMessage(MessageTypes.REFRESH_TOURNAMENTS);
      setRefreshNotice(
        result.success
          ? "Lobby opened in a background tab. Sign in there if required. The cached list updates when tournaments load."
          : "Unable to open the lobby. Your last collection is retained."
      );
    } catch {
      setRefreshNotice(
        "Unable to open the lobby. Your last collection is retained."
      );
    } finally {
      setRefreshLoading(false);
    }
  };

  // Fetch events whenever selected calendar or tournament cache changes
  useEffect(() => {
    if (!selectedCalendar || eventsWriting) return;
    let cancelled = false;

    const loadSelectedCalendarEvents = async () => {
      setEventLoading(true);
      setEventError(null);
      setEvents([]);
      try {
        const googleCalendarEventsResponse = await sendMessage(
          MessageTypes.FETCH_CALENDAR_EVENTS,
          {
            calendar: selectedCalendar,
          }
        );
        if (!googleCalendarEventsResponse?.success) {
          throw new Error(
            "Unable to fetch calendar events. Reconnect and try again."
          );
        }
        const googleCalendarEvents =
          googleCalendarEventsResponse.calendarData.calendarEvents;
        const tournamentEventsResponse = await sendMessage(
          MessageTypes.GET_CALENDAR_EVENTS
        );
        const tournamentEvents =
          tournamentEventsResponse?.calendarData?.calendarEvents ?? [];

        // Create a stable key for duplicate detection
        const eventKey = (e: CalendarEvent): string =>
          `${e.summary}-${normalizeDateTime(
            e.start?.dateTime
          )}-${normalizeDateTime(e.end?.dateTime)}`;

        const existingKeys = new Set(googleCalendarEvents.map(eventKey));

        // Filter out tournament events that already exist
        const newTournamentEvents = tournamentEvents.filter(
          (t) => !existingKeys.has(eventKey(t))
        );
        if (!cancelled) setEvents([...newTournamentEvents]);
      } catch (err: unknown) {
        if (cancelled) return;
        console.error(err);
        if (err instanceof Error) setEventError(err.message);
        else setEventError(String(err));
      } finally {
        if (!cancelled) {
          setEventLoading(false);
          setEventsRefresh(false);
        }
      }
    };

    void loadSelectedCalendarEvents();
    return () => {
      cancelled = true;
    };
  }, [selectedCalendar, eventsRefresh, cacheRevision, eventsWriting]);

  const handleCreateEvents = async () => {
    if (!selectedCalendar || eventsWriting || eventsLoading) return;

    const newEvents: CalendarEvents = {
      calendar: selectedCalendar,
      calendarEvents: events.filter(
        (event) => Date.parse(event.start.dateTime ?? "") > Date.now()
      ),
      timestamp: new Date(),
    };

    try {
      setEventsWriting(true);
      if (newEvents?.calendar) {
        await sendMessage(MessageTypes.SAVE_CALENDAR, {
          calendar: newEvents.calendar,
        });
        if (newEvents.calendarEvents.length > 0) {
          const response = await sendMessage(MessageTypes.CREATE_EVENT, {
            calendarData: newEvents,
          });
          if (!response?.success) {
            setEvents([]);
            throw new Error(
              "Calendar update failed. Reconnect to refresh events before retrying."
            );
          }
        }
        setEventsRefresh(true);
      }
    } catch (err: unknown) {
      console.error(err);
      if (err instanceof Error) setEventError(err.message);
      else setEventError(String(err));
    } finally {
      setEventsWriting(false);
    }
  };

  return (
    <CalendarContext.Provider
      value={{
        calendars,
        selectedCalendar,
        setSelectedCalendar,
        calendarLoading,
        calendarError,
        connectCalendar,
        events,
        lastCollected,
        refreshTournaments,
        refreshNotice,
        refreshLoading,
        setEvents,
        setEventsRefresh,
        eventsLoading: eventsLoading || eventsWriting,
        eventsError,
        handleCreateEvents,
      }}
    >
      {children}
    </CalendarContext.Provider>
  );
};

export const useGoogleCalendar = (): CalendarContextValue => {
  const context = useContext(CalendarContext);
  if (!context)
    throw new Error("useCalendar must be used within a CalendarProvider");
  return context;
};
