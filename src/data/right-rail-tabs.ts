/*
 * Right-rail tab inventory.
 *
 * The component that consumes it (window/right-rail/RightRailTabs.tsx) is
 * hand-maintained.
 */
import type { IconName } from '../components/Icon';

export type Tab = {
  id: string;
  label: string;
  iconName: IconName | null;
};

export const TOP_TABS: Tab[] = [
  {
    "id": "base",
    "label": "Watchlist and details",
    "iconName": "rr-base"
  },
  {
    "id": "alerts",
    "label": "Alerts",
    "iconName": "rr-alerts"
  },
  {
    "id": "object_tree",
    "label": "Chart objects and data window",
    "iconName": "rr-object_tree"
  },
  {
    // Discussion communities per ticker and per theme (deploy/community).
    "id": "community",
    "label": "Community",
    "iconName": "rr-community"
  },
  {
    // Stock screener: opens as a right split-view panel (App.tsx toggles it
    // instead of making it the active rail tab).
    "id": "screener-dialog-button",
    "label": "Screeners",
    "iconName": "rr-screener-dialog-button"
  },
  {
    // Trade journal: toggles its tab in the footer panel (App.tsx intercepts
    // this id instead of making it the active rail tab).
    "id": "trade-journal-button",
    "label": "Trade journal",
    "iconName": "rr-trade-journal"
  },
  {
    // AI assistant: toggles its panel at the window's right (App.tsx intercepts this id).
    "id": "assistant-button",
    "label": "AI assistant",
    "iconName": "rr-assistant-button"
  },
  {
    // Script editor button — runs oakscriptjs (App.tsx intercepts this id to
    // toggle the bottom editor drawer instead of a rail panel).
    "id": "script-editor-button",
    "label": "OakScript Editor",
    "iconName": "rr-script-editor-button"
  }
];

export const INITIAL_RIGHT_RAIL_ACTIVE = "base";
