import type { Migration } from "../registry.js";
import { legacyToMain } from "./001-legacy-to-main.js";

/**
 * Every migration the engine ships, in the order they apply. Append new ones at the end with the
 * next number; never reorder or renumber a shipped one, because instances record the ids.
 */
export const MIGRATIONS: readonly Migration[] = [legacyToMain];
