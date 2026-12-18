/*
 * Timezone catalog — the list and order shown in the chart-controls-bar
 * timezone menu (`[data-name="time-zone-menu"]`).
 *
 * Each entry pairs the visible label (what the popup row prints, verbatim)
 * with an IANA timezone name so the bottom-bar wall clock can format the time
 * via `Intl.DateTimeFormat(...).format()`.  The UTC-offset prefix is the zone's
 * offset when the app starts (Berlin reads UTC+1 in winter, UTC+2 in summer),
 * and the zones are listed by that offset, west to east.  A label stored under
 * another season's offset still finds its zone by the city (findTimezone).
 *
 * Special rows:
 *   "UTC"      → IANA "UTC"
 *   "Exchange" → each chart uses its symbol's exchange zone (from the
 *                symbol session, see data/session); the IANA name here is
 *                only the fallback until that session resolves.
 */
import { zoneOffsetFinder } from './session/zone';

export type TimezoneEntry = {
  /** The literal label shown in the popup row.  Treat as opaque. */
  label: string;
  /** IANA name passed to `Intl.DateTimeFormat({ timeZone: ... })`. */
  iana: string;
};

/** The zones after the two special rows: city shown and its IANA zone. */
const ZONES: readonly { city: string; iana: string }[] = [
  { city: 'Honolulu',        iana: 'Pacific/Honolulu' },
  { city: 'Anchorage',       iana: 'America/Anchorage' },
  { city: 'Juneau',          iana: 'America/Juneau' },
  { city: 'Los Angeles',     iana: 'America/Los_Angeles' },
  { city: 'Phoenix',         iana: 'America/Phoenix' },
  { city: 'Vancouver',       iana: 'America/Vancouver' },
  { city: 'Denver',          iana: 'America/Denver' },
  { city: 'Mexico City',     iana: 'America/Mexico_City' },
  { city: 'San Salvador',    iana: 'America/El_Salvador' },
  { city: 'Bogota',          iana: 'America/Bogota' },
  { city: 'Chicago',         iana: 'America/Chicago' },
  { city: 'Lima',            iana: 'America/Lima' },
  { city: 'Caracas',         iana: 'America/Caracas' },
  { city: 'New York',        iana: 'America/New_York' },
  { city: 'Santiago',        iana: 'America/Santiago' },
  { city: 'Toronto',         iana: 'America/Toronto' },
  { city: 'Buenos Aires',    iana: 'America/Argentina/Buenos_Aires' },
  { city: 'Halifax',         iana: 'America/Halifax' },
  { city: 'Sao Paulo',       iana: 'America/Sao_Paulo' },
  { city: 'Azores',          iana: 'Atlantic/Azores' },
  { city: 'Reykjavik',       iana: 'Atlantic/Reykjavik' },
  { city: 'Casablanca',      iana: 'Africa/Casablanca' },
  { city: 'Dublin',          iana: 'Europe/Dublin' },
  { city: 'Lagos',           iana: 'Africa/Lagos' },
  { city: 'Lisbon',          iana: 'Europe/Lisbon' },
  { city: 'London',          iana: 'Europe/London' },
  { city: 'Tunis',           iana: 'Africa/Tunis' },
  { city: 'Amsterdam',       iana: 'Europe/Amsterdam' },
  { city: 'Belgrade',        iana: 'Europe/Belgrade' },
  { city: 'Berlin',          iana: 'Europe/Berlin' },
  { city: 'Bratislava',      iana: 'Europe/Bratislava' },
  { city: 'Brussels',        iana: 'Europe/Brussels' },
  { city: 'Budapest',        iana: 'Europe/Budapest' },
  { city: 'Copenhagen',      iana: 'Europe/Copenhagen' },
  { city: 'Johannesburg',    iana: 'Africa/Johannesburg' },
  { city: 'Ljubljana',       iana: 'Europe/Ljubljana' },
  { city: 'Luxembourg',      iana: 'Europe/Luxembourg' },
  { city: 'Madrid',          iana: 'Europe/Madrid' },
  { city: 'Malta',           iana: 'Europe/Malta' },
  { city: 'Oslo',            iana: 'Europe/Oslo' },
  { city: 'Paris',           iana: 'Europe/Paris' },
  { city: 'Prague',          iana: 'Europe/Prague' },
  { city: 'Rome',            iana: 'Europe/Rome' },
  { city: 'Stockholm',       iana: 'Europe/Stockholm' },
  { city: 'Vienna',          iana: 'Europe/Vienna' },
  { city: 'Warsaw',          iana: 'Europe/Warsaw' },
  { city: 'Zagreb',          iana: 'Europe/Zagreb' },
  { city: 'Zurich',          iana: 'Europe/Zurich' },
  { city: 'Athens',          iana: 'Europe/Athens' },
  { city: 'Bahrain',         iana: 'Asia/Bahrain' },
  { city: 'Bucharest',       iana: 'Europe/Bucharest' },
  { city: 'Cairo',           iana: 'Africa/Cairo' },
  { city: 'Helsinki',        iana: 'Europe/Helsinki' },
  { city: 'Istanbul',        iana: 'Europe/Istanbul' },
  { city: 'Jerusalem',       iana: 'Asia/Jerusalem' },
  { city: 'Kuwait',          iana: 'Asia/Kuwait' },
  { city: 'Moscow',          iana: 'Europe/Moscow' },
  { city: 'Nairobi',         iana: 'Africa/Nairobi' },
  { city: 'Nicosia',         iana: 'Asia/Nicosia' },
  { city: 'Qatar',           iana: 'Asia/Qatar' },
  { city: 'Riga',            iana: 'Europe/Riga' },
  { city: 'Riyadh',          iana: 'Asia/Riyadh' },
  { city: 'Sofia',           iana: 'Europe/Sofia' },
  { city: 'Tallinn',         iana: 'Europe/Tallinn' },
  { city: 'Vilnius',         iana: 'Europe/Vilnius' },
  { city: 'Tehran',          iana: 'Asia/Tehran' },
  { city: 'Dubai',           iana: 'Asia/Dubai' },
  { city: 'Muscat',          iana: 'Asia/Muscat' },
  { city: 'Kabul',           iana: 'Asia/Kabul' },
  { city: 'Ashgabat',        iana: 'Asia/Ashgabat' },
  { city: 'Astana',          iana: 'Asia/Almaty' },
  { city: 'Karachi',         iana: 'Asia/Karachi' },
  { city: 'Colombo',         iana: 'Asia/Colombo' },
  { city: 'Kolkata',         iana: 'Asia/Kolkata' },
  { city: 'Kathmandu',       iana: 'Asia/Kathmandu' },
  { city: 'Dhaka',           iana: 'Asia/Dhaka' },
  { city: 'Yangon',          iana: 'Asia/Yangon' },
  { city: 'Bangkok',         iana: 'Asia/Bangkok' },
  { city: 'Ho Chi Minh',     iana: 'Asia/Ho_Chi_Minh' },
  { city: 'Jakarta',         iana: 'Asia/Jakarta' },
  { city: 'Chongqing',       iana: 'Asia/Shanghai' },
  { city: 'Hong Kong',       iana: 'Asia/Hong_Kong' },
  { city: 'Kuala Lumpur',    iana: 'Asia/Kuala_Lumpur' },
  { city: 'Manila',          iana: 'Asia/Manila' },
  { city: 'Perth',           iana: 'Australia/Perth' },
  { city: 'Shanghai',        iana: 'Asia/Shanghai' },
  { city: 'Singapore',       iana: 'Asia/Singapore' },
  { city: 'Taipei',          iana: 'Asia/Taipei' },
  { city: 'Seoul',           iana: 'Asia/Seoul' },
  { city: 'Tokyo',           iana: 'Asia/Tokyo' },
  { city: 'Adelaide',        iana: 'Australia/Adelaide' },
  { city: 'Brisbane',        iana: 'Australia/Brisbane' },
  { city: 'Sydney',          iana: 'Australia/Sydney' },
  { city: 'Norfolk Island',  iana: 'Pacific/Norfolk' },
  { city: 'New Zealand',     iana: 'Pacific/Auckland' },
  { city: 'Chatham Islands', iana: 'Pacific/Chatham' },
  { city: 'Tokelau',         iana: 'Pacific/Fakaofo' },
];

/** "(UTC+5:30)", "(UTC-5)", "(UTC)" for an offset in seconds. */
function utcOffset(sec: number): string {
  if (sec === 0) return '(UTC)';
  const min = Math.round(Math.abs(sec) / 60);
  const h = Math.floor(min / 60), m = min % 60;
  return `(UTC${sec < 0 ? '-' : '+'}${h}${m ? `:${String(m).padStart(2, '0')}` : ''})`;
}

/** The rows at UNIX-seconds `at`: UTC, Exchange, then the zones by their offset at that time (west to east), by city
 *  within one offset. */
export function timezonesAt(at: number): TimezoneEntry[] {
  const zones = ZONES.map((z) => ({ ...z, offset: zoneOffsetFinder(z.iana)(at) }))
    .sort((a, b) => a.offset - b.offset || a.city.localeCompare(b.city, 'en'));
  return [
    { label: 'UTC', iana: 'UTC' },
    { label: 'Exchange', iana: 'America/New_York' },
    ...zones.map((z) => ({ label: `${utcOffset(z.offset)} ${z.city}`, iana: z.iana })),
  ];
}

export const TIMEZONES: readonly TimezoneEntry[] = timezonesAt(Date.now() / 1000);

/** The row of a label: the same label, or one with the city under another offset (a label saved in another season). */
export function findTimezone(label: string): TimezoneEntry | undefined {
  const exact = TIMEZONES.find((t) => t.label === label);
  if (exact) return exact;
  const city = /^\(UTC[^)]*\) (.+)$/.exec(label)?.[1];
  return city ? TIMEZONES.find((t) => t.label.endsWith(`) ${city}`)) : undefined;
}
