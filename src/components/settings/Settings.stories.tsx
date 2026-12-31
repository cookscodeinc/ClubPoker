/*!
 * Settings.stories.tsx for ClubPoker Chrome Extension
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

import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";
import { useState, useEffect, useRef } from "react";
import Settings from "./Settings";
import { createMockSettings } from "@/testing/mockData";
import { themeToBool } from "@/constants/settings";
import type { AppSettings } from "@types";

const meta = {
  title: "Components/Pages/Settings",
  component: Settings,
  tags: ["autodocs"],
  args: {
    settings: createMockSettings(),
    settingsSelected: true,
    setSettings: fn(),
    setSettingsSelected: fn(),
  },
  parameters: {
    backgrounds: { default: "light" },
  },
} satisfies Meta<typeof Settings>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Interactive: Story = {
  render: (args) => {
    const [localSettings, setLocalSettings] = useState<AppSettings | undefined>(
      args.settings
    );

    const isFirstRun = useRef(true);

    useEffect(() => {
      // 1. Skip the very first render to prevent auto-switching
      if (isFirstRun.current) {
        isFirstRun.current = false;
        return;
      }

      // 2. Sync the Storybook Canvas background with your theme state
      const isDark = themeToBool(localSettings?.theme);
      const channel = (window as any).__STORYBOOK_ADDONS_CHANNEL__;
      if (channel) {
        channel.emit("updateGlobals", {
          globals: { backgrounds: { value: isDark ? "#121212" : "#ffffff" } },
        });
      }
    }, [localSettings?.theme]);

    const handleUpdate = (value: any) => {
      const next = typeof value === "function" ? value(localSettings) : value;
      setLocalSettings(next);
      args.setSettings(next);
    };

    return (
      <Settings
        {...args}
        // 3. THE FIX: The key forces the component to start fresh with localSettings
        // This ensures 'checked' is false and the switch stays LEFT.
        key={localSettings?.theme}
        settings={localSettings}
        setSettings={handleUpdate as any}
      />
    );
  },
};
