import { resolve } from "node:path";
import type { EditorTarget } from "./page.js";

export interface EditorLinks {
  link: (target: EditorTarget) => string | null;
  /** Set when the setting holds a value that is neither vscode nor off; the links then stay on. */
  problem: string | null;
}

const encodePath = (path: string): string => path.split("/").map(encodeURIComponent).join("/");

/** The links to VS Code, from the install's whatChangedEditor setting and the environment (WSL gives the distribution's name). */
export function editorLinks(setting: unknown, environment: NodeJS.ProcessEnv = process.env): EditorLinks {
  const known = setting === undefined || setting === null || setting === "vscode" || setting === "off";
  const problem = known ? null : `whatChangedEditor is ${JSON.stringify(setting)}, which is neither "vscode" nor "off"; the links to the editor stay on`;
  if (setting === "off") return { link: () => null, problem };
  const distribution = environment.WSL_DISTRO_NAME;
  const prefix = distribution ? `vscode://vscode-remote/wsl+${encodeURIComponent(distribution)}` : "vscode://file";
  return {
    problem,
    link: (target) => {
      if (target.removed) return null;
      const address = `${prefix}${encodePath(resolve(target.folder, target.path))}`;
      return target.line === null ? address : `${address}:${target.line}`;
    },
  };
}
