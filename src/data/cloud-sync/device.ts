/*
 * The computers (and browsers) of an account sync: this one's id and name, and the account's registry of them
 * (keys.ts DEVICES_KEY), which gives the name of the computer an alert runs on.
 */
import { createSignal } from "solid-js";
import * as kv from "../kv";
import { DEVICES_KEY } from "./keys";

const DEVICE_KEY = "ot:sync:device";
export type Device = { id: string; name: string };
export type DeviceEntry = { name: string; seen: number };

/** A first name for this computer (the user can change it): its system, and the browser for the web version. */
function defaultDeviceName(): string {
  if (typeof window === "undefined" || typeof navigator === "undefined") return "Computer";
  const ua = navigator.userAgent;
  const system = /Windows/i.test(ua) ? "Windows" : /Android/i.test(ua) ? "Android" : /iPhone|iPad/i.test(ua) ? "iOS" : /Mac OS/i.test(ua) ? "Mac" : "Linux";
  if ("__TAURI_INTERNALS__" in window) return system === "Mac" ? "Mac" : `${system} computer`;
  const browser = ua.includes("Edg/") ? "Edge" : ua.includes("Firefox/") ? "Firefox" : ua.includes("Chrome/") ? "Chrome" : ua.includes("Safari/") ? "Safari" : "Browser";
  return `${browser}, ${system}`;
}

function readDevice(): Device | null {
  try {
    const d = JSON.parse(kv.getItem(DEVICE_KEY) ?? "null");
    return d && typeof d.id === "string" && typeof d.name === "string" ? d : null;
  } catch {
    return null;
  }
}

/** This computer (or browser): its id and name, made on first use. */
export function thisDevice(): Device {
  let d = readDevice();
  if (!d) {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
    d = { id, name: defaultDeviceName() };
    kv.setItem(DEVICE_KEY, JSON.stringify(d));
  }
  return d;
}

function readDevices(): Record<string, DeviceEntry> {
  try {
    const v = JSON.parse(kv.getItem(DEVICES_KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}
const [devices, setDevices] = createSignal(readDevices());
kv.onExternalChange(DEVICES_KEY, () => setDevices(readDevices()));
/** The account's computers by id (as far as this one knows). */
export { devices as syncDevices };

/** Names this computer, here and in the account's registry. */
export function renameThisDevice(name: string): void {
  const clean = name.trim().slice(0, 60);
  if (!clean) return;
  const d = { ...thisDevice(), name: clean };
  kv.setItem(DEVICE_KEY, JSON.stringify(d));
  registerDevice(true);
}

/** Puts this computer in the account's registry (again once a day, so the list shows when each last synced). */
export function registerDevice(force = false): void {
  const d = thisDevice();
  const all = readDevices();
  const mine = all[d.id];
  if (!force && mine && mine.name === d.name && Date.now() - mine.seen < 86_400_000) return;
  const next = { ...all, [d.id]: { name: d.name, seen: Date.now() } };
  kv.setItem(DEVICES_KEY, JSON.stringify(next));
  setDevices(next);
}

/** The name of the computer `id`, when known. */
export function deviceName(id: string): string | null {
  if (id === thisDevice().id) return thisDevice().name;
  return devices()[id]?.name ?? null;
}

let readAccount: (() => Promise<unknown>) | null = null;
let reading: Promise<void> | null = null;
/** While this computer syncs: reads the account's latest changes (index.ts). */
export function setAccountReader(read: (() => Promise<unknown>) | null): void {
  readAccount = read;
}

/** Before an alert fires here: the account's latest changes are read (2 s at most), so an alert another computer
 *  took over since the last read is seen as moved and does not fire on both. Nothing to read without sync. */
export function readAccountBeforeFire(): Promise<void> {
  const read = readAccount;
  if (!read) return Promise.resolve();
  reading ??= Promise.race([read().catch(() => undefined), new Promise((r) => setTimeout(r, 2000))]).then(() => {
    reading = null;
  });
  return reading;
}
