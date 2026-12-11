import { editorLinks } from "../what-changed/editor-link";

const target = { folder: "/home/me/work/app", path: "src/a.ts", line: 12, removed: false };

describe("editorLinks", () => {
  it("links to the plain address outside WSL", () => {
    expect(editorLinks(undefined, {}).link(target)).toBe("vscode://file/home/me/work/app/src/a.ts:12");
    expect(editorLinks("vscode", {}).link({ ...target, line: null })).toBe("vscode://file/home/me/work/app/src/a.ts");
  });

  it("links to the remote address with the distribution's name inside WSL", () => {
    const links = editorLinks(undefined, { WSL_DISTRO_NAME: "Ubuntu-22.04" });
    expect(links.link(target)).toBe("vscode://vscode-remote/wsl+Ubuntu-22.04/home/me/work/app/src/a.ts:12");
    expect(editorLinks(undefined, { WSL_DISTRO_NAME: "My Distro" }).link(target)).toContain("wsl+My%20Distro/home");
  });

  it("gives no link when the setting is off", () => {
    const links = editorLinks("off", { WSL_DISTRO_NAME: "Ubuntu" });
    expect(links.link(target)).toBeNull();
    expect(links.problem).toBeNull();
  });

  it("reports an unknown setting and keeps the links on", () => {
    const links = editorLinks("emacs", {});
    expect(links.problem).toContain('"emacs"');
    expect(links.link(target)).toBe("vscode://file/home/me/work/app/src/a.ts:12");
  });

  it("encodes a path with a space and an accent", () => {
    const link = editorLinks(undefined, {}).link({ ...target, folder: "/home/me/my work", path: "café/a b.ts" });
    expect(link).toBe("vscode://file/home/me/my%20work/caf%C3%A9/a%20b.ts:12");
  });

  it("gives no link to a removed file", () => {
    expect(editorLinks(undefined, {}).link({ ...target, removed: true })).toBeNull();
  });
});
