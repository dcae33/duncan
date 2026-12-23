import type { z } from "zod";

/**
 * Structured error responses for MCP tools.
 * Every error includes a suggestion string telling the AI how to fix the issue.
 */

export enum ErrorCode {
  VALIDATION_ERROR = "VALIDATION_ERROR",
  NOT_FOUND = "NOT_FOUND",
  ALREADY_EXISTS = "ALREADY_EXISTS",
  BLOCKED = "BLOCKED",
  STATE_CONFLICT = "STATE_CONFLICT",
  LEGACY_FORMAT = "LEGACY_FORMAT",
}

export class ToolError extends Error {
  public readonly code: ErrorCode;
  public readonly suggestion: string;
  public readonly context?: Record<string, unknown>;

  constructor(options: {
    code: ErrorCode;
    message: string;
    suggestion: string;
    context?: Record<string, unknown>;
  }) {
    super(options.message);
    this.name = "ToolError";
    this.code = options.code;
    this.suggestion = options.suggestion;
    this.context = options.context;
  }
}

/**
 * Formats a ToolError into an MCP-compatible error response.
 */
export function formatToolError(error: ToolError): {
  success: false;
  error: {
    code: ErrorCode;
    message: string;
    suggestion: string;
    context?: Record<string, unknown>;
  };
} {
  return {
    success: false,
    error: {
      code: error.code,
      message: error.message,
      suggestion: error.suggestion,
      ...(error.context ? { context: error.context } : {}),
    },
  };
}

/**
 * Formats a success response for MCP tools.
 */
export function formatToolSuccess<T extends Record<string, unknown>>(
  data: T
): { success: true } & T {
  return { success: true, ...data };
}

/** Flatten a Zod error into `path: message` lines so a refusal names the field. */
export function issueLines(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
    return `${path}${issue.message}`;
  });
}
