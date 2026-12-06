/** The companion server's default port, in a module of its own so a report can name the console's address without loading the server. */
export const DEFAULT_SERVE_PORT = 7317;

export const consoleAddress = (path: string, port: number = DEFAULT_SERVE_PORT): string => `http://localhost:${port}${path}`;
