/*
 * Notices of the open-source work the app ships, shown in Settings > About. The website's legal page
 * (docs/legal.html), the README and the embeds' credit line (public/embed.js) carry the charting library's notice
 * too: a test keeps them the same. Names, licences and copyright lines are their owners' words, shown as written
 * (`data-no-translate`).
 */

/** The charting library's attribution notice, as its NOTICE file writes it (the "с" of "(с)" included). Its licence
 *  asks for the notice and a link to its owner's site where the users of the product see them. */
export const CHART_LIBRARY_NOTICE = {
  name: "TradingView Lightweight Charts™",
  copyright: "Copyright (с) 2025 TradingView, Inc.",
  url: "https://www.tradingview.com/",
  licence: "Apache License 2.0",
} as const;

export type OpenSourceCredit = { name: string; url: string; licence?: string; copyright: string[] };

/** What else asks for a credit: a group's `label` is interface text, the rest is not. */
export const OPEN_SOURCE_CREDITS: { label: string; credits: OpenSourceCredit[] }[] = [
  {
    label: "Icons",
    credits: [{ name: "Phosphor Icons", url: "https://phosphoricons.com", licence: "MIT License", copyright: ["Copyright (c) 2023 Phosphor Icons"] }],
  },
  {
    label: "Emoji",
    credits: [
      {
        name: "Twemoji",
        url: "https://github.com/jdecked/twemoji",
        licence: "Graphics licensed under CC-BY 4.0: https://creativecommons.org/licenses/by/4.0/",
        copyright: ["Copyright (c) 2022–present Jason Sofonia & Justine De Caires", "Copyright (c) 2014–2021 Twitter"],
      },
      // The package the images are copied from (scripts/emoji-assets.mjs): the same graphics, as optimized files.
      { name: "@twemoji/svg", url: "https://github.com/boywithkeyboard/twemoji_svg", licence: "MIT License", copyright: ["Copyright (c) 2023 Samuel Kopp"] },
    ],
  },
  {
    label: "Flags",
    credits: [{ name: "flag-icons", url: "https://github.com/lipis/flag-icons", licence: "MIT License", copyright: ["Copyright (c) 2013 Panayiotis Lipiridis"] }],
  },
  {
    label: "Fonts",
    credits: [
      { name: "Inter", url: "https://github.com/rsms/inter", licence: "SIL Open Font License 1.1", copyright: ["Copyright (c) 2016 The Inter Project Authors (https://github.com/rsms/inter)"] },
      {
        name: "JetBrains Mono",
        url: "https://github.com/JetBrains/JetBrainsMono",
        licence: "SIL Open Font License 1.1",
        copyright: ["Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono)"],
      },
    ],
  },
];

/** The community indicators' authors and licences, listed by the indicator library. */
export const COMMUNITY_INDICATOR_LICENCES_URL = "https://github.com/deepentropy/lightweight-charts-indicators/blob/main/THIRD_PARTY_LICENSES.txt";
