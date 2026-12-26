import { OWN_RECEIVER_UNMASKED, ASKER_NAME_MASKED, TABLE_OLD_AFTER_DAYS } from "../hand-over/choices";
import { LIMITS, newId, readRequest, readResult, writeRequest, writeResult, type Request, type Result } from "../hand-over/forms";

const request: Request = {
  version: 1,
  id: "0a1b2c3d4e5f60718293a4b5c6d7e8f9",
  asker: "Ada Example",
  at: "2026-03-04T10:11:12.000Z",
  wanted: "Look at the failing import.\r\nSay why it fails.\r\n",
  done: "A reason,\nwith the line\n\nand a blank one before this.",
  pieces: [
    { text: "  tab\there, a quote \" and a backslash \\ and ümlaut\r\n", source: "src/import.ts", writtenBy: "asker" },
    { text: "", source: "a mail from a customer", writtenBy: "other" },
  ],
  allowed: "answer-only",
};

const result: Result = {
  version: 1,
  id: request.id,
  outcome: "needs-an-answer",
  text: "Which of the two?\r\nSay.\n",
  files: ["report.txt", "notes of monday.md"],
  doneOutside: "",
};

/** The written file with one thing changed, as somebody else's program could write it. */
function changed(text: string, change: (form: Record<string, any>) => void): string {
  const form = JSON.parse(text);
  change(form);
  return JSON.stringify(form);
}

const faultOf = (read: { ok: boolean; fault?: string }): string => {
  expect(read.ok).toBe(false);
  return read.fault!;
};

describe("a form written and read back", () => {
  it("is the same to the byte, line ends of Windows included", () => {
    expect(readRequest(writeRequest(request))).toEqual({ ok: true, form: request });
    expect(readResult(writeResult(result))).toEqual({ ok: true, form: result });
  });

  it("holds a text as the list of its lines, so that the file reads as text", () => {
    const written = JSON.parse(writeRequest(request));
    expect(written.done).toEqual(["A reason,", "with the line", "", "and a blank one before this."]);
    expect(writeRequest(request).split("\n")).toContain('    "with the line",');
    expect(JSON.parse(writeResult(result)).text).toEqual(["Which of the two?\r", "Say.", ""]);
  });
});

describe("a form that is refused, with its reason", () => {
  const written = writeRequest(request);
  const answered = writeResult(result);

  it("names a newer version, also where the form has fields unknown here", () => {
    const newer = changed(written, (form) => Object.assign(form, { version: 2, urgency: "high" }));
    const fault = faultOf(readRequest(newer));
    expect(fault).toMatch(/version 2, newer than version 1/);
    expect(fault).not.toContain("urgency");
    expect(faultOf(readResult(changed(answered, (form) => Object.assign(form, { version: 3, more: 1 }))))).toMatch(/version 3, newer/);
  });

  it.each([
    ["a missing version", (form: any) => delete form.version, /version/],
    ["an unknown field", (form: any) => (form.urgency = "high"), /unknown field "urgency"/],
    ["an unknown field in a piece", (form: any) => (form.pieces[0].path = "a"), /unknown field "path" in pieces\.0/],
    ["a missing field", (form: any) => delete form.wanted, /wanted/],
    ["a text that is no list of lines", (form: any) => (form.done = "one"), /done/],
    ["a line that holds a line end", (form: any) => (form.done = ["a\nb"]), /done/],
    ["another writer", (form: any) => (form.pieces[1].writtenBy = "nobody"), /pieces\.1\.writtenBy/],
    ["another permission", (form: any) => (form.allowed = "anything"), /allowed/],
    ["a time that is none", (form: any) => (form.at = "yesterday"), /\bat\b/],
    ["an id with a path in it", (form: any) => (form.id = "../x"), /\bid\b/],
    ["an id with capitals", (form: any) => (form.id = "ABCDEF0123456789"), /\bid\b/],
    ["too many pieces", (form: any) => (form.pieces = Array(LIMITS.pieces + 1).fill(form.pieces[0])), /pieces.*50/],
    ["a piece too long", (form: any) => (form.pieces[0].text = ["x".repeat(LIMITS.piece + 1)]), /pieces\.0\.text.*200000/],
  ])("%s", (_case, change, reason) => {
    expect(faultOf(readRequest(changed(written, change)))).toMatch(reason);
  });

  it("takes a piece and a number of pieces at their limits", () => {
    const full = { ...request, pieces: Array(LIMITS.pieces).fill({ text: "", source: "s", writtenBy: "other" }) };
    expect(readRequest(writeRequest(full)).ok).toBe(true);
    const long = { ...request, pieces: [{ text: "x".repeat(LIMITS.piece), source: "s", writtenBy: "other" as const }] };
    expect(readRequest(writeRequest(long)).ok).toBe(true);
  });

  it("measures a file in bytes and before it is read as JSON", () => {
    const wide = "ü".repeat(LIMITS.file / 2 + 1);
    expect(wide.length).toBeLessThan(LIMITS.file);
    for (const read of [readRequest, readResult]) expect(faultOf(read(wide))).toMatch(/bytes/);
  });

  it("says that a file is no JSON or no object, without repeating it", () => {
    const fault = faultOf(readRequest("{ Ada Example"));
    expect(fault).toMatch(/not JSON/);
    expect(fault).not.toContain("Ada");
    expect(faultOf(readRequest("[1]"))).toMatch(/object/);
    expect(faultOf(readRequest("null"))).toMatch(/object/);
  });

  it.each(["a/b", "..\\b", "..", "a..b", ".", ""])("refuses the file name %j in a result", (name) => {
    expect(faultOf(readResult(changed(answered, (form) => (form.files = ["fine.txt", name]))))).toMatch(/files\.1/);
  });

  it("refuses another outcome and takes a result without anything done outside", () => {
    expect(faultOf(readResult(changed(answered, (form) => (form.outcome = "perhaps"))))).toMatch(/outcome/);
    const without = changed(answered, (form) => delete form.doneOutside);
    const read = readResult(without);
    expect(read.ok && "doneOutside" in read.form).toBe(false);
  });
});

describe("an id", () => {
  it("is new each time, holds small letters and digits only, and the reader takes it", () => {
    const ids = Array.from({ length: 100 }, newId);
    expect(new Set(ids).size).toBe(100);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]{32}$/);
    expect(readRequest(writeRequest({ ...request, id: ids[0] })).ok).toBe(true);
  });
});

describe("what the operator has not confirmed", () => {
  it("stands as one value each", () => {
    expect([OWN_RECEIVER_UNMASKED, ASKER_NAME_MASKED, TABLE_OLD_AFTER_DAYS]).toEqual([true, false, 30]);
  });
});
