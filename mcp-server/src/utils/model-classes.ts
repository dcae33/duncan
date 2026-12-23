/** The classes of model an install names, read by the configuration of every command, so it imports nothing. */
export const MODEL_CLASSES = ["light", "standard", "frontier"] as const;
export type ModelClass = (typeof MODEL_CLASSES)[number];

/** The class a session runs on when nothing else decides. */
export const DEFAULT_MODEL_CLASS: ModelClass = "standard";

export const isModelClass = (value: unknown): value is ModelClass => typeof value === "string" && (MODEL_CLASSES as readonly string[]).includes(value);
