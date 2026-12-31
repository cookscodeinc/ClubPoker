/*!
 * messageService.ts for ClubPoker Chrome Extension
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

import {
  MessageTypes,
  type Message,
  type MessageMap,
} from "@/constants/messages";
import type { ResponseMap } from "@/constants/responses";

/*
 * Strongly-typed chrome.runtime.sendMessage wrapper
 */
export const sendMessage = <T extends keyof MessageMap>(
  type: T,
  payload?: MessageMap[T]
): Promise<ResponseMap[T]> => {
  const request: Promise<ResponseMap[T]> = chrome.runtime
    .sendMessage({ type, payload } as Message<T>)
    .then((response) => {
      if (response == null) {
        throw new Error(`No response for message ${type}`);
      }
      return response;
    });

  // Bound read-only calendar requests so a stalled worker or API cannot
  // leave the popup loading forever. Do not time out event creation here:
  // a write may still complete and must not be retried blindly.
  const calendarReads: readonly (keyof MessageMap)[] = [
    MessageTypes.GET_CALENDAR,
    MessageTypes.LIST_CALENDARS,
    MessageTypes.FETCH_CALENDAR_EVENTS,
    MessageTypes.GET_CALENDAR_EVENTS,
    MessageTypes.REFRESH_TOURNAMENTS,
  ];
  if (!calendarReads.includes(type)) return request;

  const interactive =
    type === MessageTypes.LIST_CALENDARS &&
    (payload as MessageMap[typeof MessageTypes.LIST_CALENDARS])?.interactive;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timed out waiting for ${type}`)),
      interactive ? 120000 : 30000
    );
    request.then(
      (response) => {
        clearTimeout(timer);
        resolve(response);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
};

/*
 * Strongly-typed chrome.tab.sendMessage wrapper
 */
export const sendTabMessage = <T extends keyof MessageMap>(
  tabId: number,
  type: T,
  payload: MessageMap[T]
): Promise<ResponseMap[T]> => {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(
      tabId,
      { type, payload } as Message<T>,
      (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else {
          resolve(response);
        }
      }
    );
  });
};

/*
 * Strongly-typed onMessage wrapper
 */
export const onMessage = <T extends keyof MessageMap>(
  type: T,
  handler: (
    payload: MessageMap[T],
    sender: chrome.runtime.MessageSender
  ) => ResponseMap[T] | Promise<ResponseMap[T]> | void
): (() => void) => {
  const listener = (
    message: Message,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response?: ResponseMap[T]) => void
  ) => {
    if (message?.type !== type) return false;

    const failed = () => {
      // Return control to the sender even when an async handler rejects.
      // Avoid logging payloads or credentials.
      console.error(`Error handling message ${type}`);
      sendResponse(undefined);
    };
    try {
      const result = handler(message.payload as MessageMap[T], sender);
      if (result instanceof Promise) {
        result.then(sendResponse, failed);
        return true;
      }
      sendResponse(result === undefined ? undefined : result);
    } catch {
      failed();
    }
    return false;
  };

  chrome.runtime.onMessage.addListener(listener);

  // Return unsubscribe so you can remove listener later if needed
  return () => chrome.runtime.onMessage.removeListener(listener);
};

const messageService = {
  sendMessage,
  sendTabMessage,
  onMessage,
};

export default messageService;
