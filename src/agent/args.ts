/*
 * Reading the arguments of a tool call: each reader checks what the agent sent and refuses it with a message the agent
 * can act on.
 */
import { AgentError } from "./mcp";

export const str = (args: Record<string, unknown>, key: string, required = true): string => {
  const v = args[key];
  if (typeof v === "string" && v.trim()) return v.trim();
  if (required) throw new AgentError(`"${key}" is required (a string).`);
  return "";
};
export const int = (args: Record<string, unknown>, key: string, def: number, max: number): number => {
  const v = args[key];
  if (v === undefined || v === null) return def;
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n < 1) throw new AgentError(`"${key}" must be a positive integer.`);
  return Math.min(n, max);
};
export const obj = (args: Record<string, unknown>, key: string): Record<string, unknown> | undefined => {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "object" || Array.isArray(v)) throw new AgentError(`"${key}" must be an object.`);
  return v as Record<string, unknown>;
};
