import type { IncomingMessage, ServerResponse } from "node:http";
import { benchmarkRoute } from "../../benchmark/console-view";
import * as core from "../../commands/core";
import * as server from "../../dashboard/server";
import { handedIn } from "../../handed-in";
import * as setup from "../../setup/status";
import * as upgrades from "../../upgrade/run";

/** The functions of the core and of the console as the command line calls them: with the answers of the higher layers handed in. */

export const claimTaskCore = (data: any, deps: core.CoreDeps = {}): Promise<any> => core.claimTaskCore(data, { ...handedIn().core, ...deps });

export const completeCore = (data: any, deps: core.CoreDeps = {}): Promise<any> => core.completeCore(data, { ...handedIn().core, ...deps });

export const setupStatus = (rootDir: string, environment: NodeJS.ProcessEnv): Promise<setup.SetupStatus> => setup.setupStatus(rootDir, environment, handedIn().sandboxStatus);

export const upgrade = (input: upgrades.UpgradeInput): Promise<upgrades.UpgradeReport> => upgrades.upgrade({ sandboxStatus: handedIn().sandboxStatus, ...input });

/** An address as the console with the handed pages takes it: the benchmark's own reading, and the console's for every other. */
export const routeForPath = (pathname: string): ReturnType<typeof server.routeForPath> | NonNullable<ReturnType<typeof benchmarkRoute>> => benchmarkRoute(pathname) ?? server.routeForPath(pathname);

export const handleRequest = (req: IncomingMessage, res: ServerResponse, ctx: server.ServeContext = {}): Promise<void> => server.handleRequest(req, res, { pages: handedIn().pages, ...ctx });

export const startServer = (port: number, options: Parameters<typeof server.startServer>[1] = {}): Promise<server.ServeHandle> => server.startServer(port, { pages: handedIn().pages, ...options });
