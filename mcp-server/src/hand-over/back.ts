import { z } from "zod";
import { issueLines } from "../utils/errors.js";
import { readResult, type Result } from "./forms.js";
import { HandOverRefusal } from "./make.js";
import { unmask } from "./mask.js";
import { checkFolder, listForms } from "./place.js";
import { readFrom, shownSafely, signsShown } from "./read.js";
import { readHandOverSetting, type Receiver } from "./settings.js";
import { deleteTable, readTable, tidyTables, type HandOverTable } from "./table.js";

/** The asker's side: what came back, with its stand-ins for anyone, and with the values for the person at a terminal. */

/** A table that says its request went to this receiver, in the folder the setting still names. */
function sentTo(rootDir: string, id: string, receiver: Receiver): HandOverTable | undefined {
  const table = readTable(rootDir, id);
  return table?.handedOn !== undefined && table.receiver === receiver.name && table.folder === receiver.folder ? table : undefined;
}

export interface CameBack {
  results: ({ from: string } & Result)[];
  /** Files of a results folder that are not taken, each with why. */
  bad: { from: string; file: string; fault: string }[];
  /** Tables of requests handed over long ago, which go on the person's word. */
  past: string[];
}

export function handOverBack(rootDir: string, now: number = Date.now()): CameBack {
  const back: CameBack = { results: [], bad: [], past: tidyTables(rootDir, now).past };
  for (const receiver of readHandOverSetting(rootDir).receivers) {
    const { name: from, folder } = receiver;
    try {
      checkFolder(folder);
      for (const id of listForms(folder, "results")) {
        const file = `results/${id}.json`;
        const read = readFrom(folder, "results", id, readResult);
        if (!read.ok) back.bad.push({ from, file, fault: read.fault });
        else if (sentTo(rootDir, id, receiver) === undefined) back.bad.push({ from, file, fault: "it answers no request of this install that went to this folder" });
        else back.results.push({ from, ...read.form });
      }
    } catch (error) {
      back.bad.push({ from, file: folder, fault: (error as Error).message });
    }
  }
  return shownSafely(back);
}

const openInput = z.strictObject({ id: z.string(), close: z.boolean().default(false) });

/** One result as the person reads it. The caller has made sure that a person reads: the values stand in the answer. */
export function handOverOpen(data: unknown, rootDir: string): string {
  const read = openInput.safeParse(data);
  if (!read.success) throw new HandOverRefusal(`Invalid input: ${issueLines(read.error).join("; ")}`);
  const { id, close } = read.data;
  const table = readTable(rootDir, id);
  if (table === undefined) throw new HandOverRefusal(`There is no table of a request ${id}: it was closed, or never handed over from here.`);
  const lines: string[] = [];
  const unknown = new Set<string>();
  const withValues = (text: string): string => {
    const back = unmask(signsShown(text), table);
    for (const standIn of back.unknown) unknown.add(standIn);
    return back.text;
  };
  const receiver = readHandOverSetting(rootDir).receivers.find((entry) => entry.name === table.receiver);
  let answered = false;
  if (receiver !== undefined && sentTo(rootDir, id, receiver) !== undefined) {
    checkFolder(receiver.folder);
    if (listForms(receiver.folder, "results").includes(id)) {
      const result = readFrom(receiver.folder, "results", id, readResult);
      if (!result.ok) throw new HandOverRefusal(`The result ${id} is not taken: ${result.fault}.`);
      answered = true;
      const { outcome, text, files, doneOutside } = result.form;
      lines.push(`From ${receiver.name}: ${outcome}`, "", withValues(text));
      if (files.length > 0) lines.push("", `Files: ${files.map(withValues).join(", ")}`);
      if (doneOutside !== undefined && doneOutside !== "") lines.push("", `Done outside: ${withValues(doneOutside)}`);
    }
  }
  if (!answered) lines.push(`No result of ${id} is there.`);
  if (unknown.size > 0) lines.push("", `Stand-ins the table does not know, left as they are: ${[...unknown].join(", ")}`);
  if (close) {
    deleteTable(rootDir, id);
    lines.push("", "The request is closed and its table deleted.");
  }
  return `${lines.join("\n")}\n`;
}
