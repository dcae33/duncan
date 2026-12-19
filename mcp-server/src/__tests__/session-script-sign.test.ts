import { countedTime, drawSign, lostSign, onStream, SESSION_SCRIPT, signAfterAnswer, signAtSend, signNews } from "../dashboard/session-script";

/** What the page's script decides about the sign, as the functions it is served with. */

const wordsOf = (html: string): string => html.replace(/<[^>]*>/g, "").trim();

describe("at the click on Send", () => {
  it("shows the sign at once, saying that the message is being sent, and moving", () => {
    const sign = signAtSend(null);
    expect(sign).toBe(drawSign({ doing: { kind: "sending" } }));
    expect(wordsOf(sign ?? "")).toBe("Sending your message");
    expect(sign).toContain("data-moving");
  });

  it("keeps the sign of the run that goes, since the message waits for it", () => {
    for (const kind of ["thinking", "step", "retrying", "waiting-for-person", "waiting-turn"]) expect(signAtSend(kind)).toBeUndefined();
  });

  it("takes the sign it showed away after a refusal, and leaves the host's sign as it is", () => {
    expect(signAfterAnswer("sending", true)).toBe("remove");
    expect(signAfterAnswer("thinking", true)).toBe("keep");
    expect(signAfterAnswer("sending", false)).toBe("keep");
  });
});

describe("the time that counts on between two events", () => {
  const since = "2026-12-16T02:22:41.200Z";
  const hostNow = "2026-12-16T02:23:24.200Z";

  it("counts from the moment handed and the host's clock, by the browser's own clock since the drawing came", () => {
    const receivedAt = Date.parse("2026-12-16T02:23:24.500Z");
    expect(countedTime("thinking", since, hostNow, receivedAt, receivedAt)).toBe("last sign of life 43 s ago");
    expect(countedTime("thinking", since, hostNow, receivedAt, receivedAt + 21_000)).toBe("last sign of life 1 min 4 s ago");
    expect(countedTime("waiting-for-person", since, hostNow, receivedAt, receivedAt + 21_000)).toBe("for 1 min 4 s");
  });

  it("counts rightly when the browser's clock is far from the host's", () => {
    const behind = Date.parse("2026-12-16T01:10:00.000Z");
    const ahead = Date.parse("2026-12-16T09:00:00.000Z");
    expect(countedTime("retrying", since, hostNow, behind, behind + 5_000)).toBe("last sign of life 48 s ago");
    expect(countedTime("retrying", since, hostNow, ahead, ahead + 5_000)).toBe("last sign of life 48 s ago");
  });
});

describe("the stream to the host", () => {
  it("broken, stops the sign and says since when the page no longer hears from the host, once", () => {
    expect(onStream("error", false)).toBe("lose");
    expect(onStream("error", true)).toBe("nothing");
    const sign = lostSign(new Date(2026, 11, 16, 14, 3, 5));
    expect(wordsOf(sign)).toBe("This page no longer hears from the host, since 14:03:05");
    expect(sign).not.toContain("data-moving");
    expect(sign).not.toContain("data-since");
  });

  it("restored, asks for the page's part anew, and nothing while it holds", () => {
    expect(onStream("open", true)).toBe("ask-anew");
    expect(onStream("open", false)).toBe("nothing");
  });
});

describe("the status line", () => {
  it("is told a change of what is going on once, and nothing for a second with no change or for the time", () => {
    expect(signNews("Thinking", "Running a step: Bash: ls")).toBe("Running a step: Bash: ls");
    expect(signNews("Running a step: Bash: ls", "Running a step: Bash: ls")).toBeUndefined();
    expect(signNews("Thinking", "")).toBeUndefined();
  });
});

describe("the served script", () => {
  it("holds these functions as they are, and they run without the module around them", () => {
    for (const name of ["signAtSend", "signAfterAnswer", "countedTime", "lostSign", "onStream", "signNews", "drawSign"]) expect(SESSION_SCRIPT).toContain(`function ${name}(`);
    const served = new Function("document", "window", `${SESSION_SCRIPT}\nreturn { countedTime, lostSign, signAtSend };`) as (document: unknown, window: unknown) => { countedTime: typeof countedTime; lostSign: typeof lostSign; signAtSend: typeof signAtSend };
    const functions = served({ getElementById: () => null }, {});
    expect(functions.countedTime("thinking", "2026-12-16T02:22:41.200Z", "2026-12-16T02:23:24.200Z", 0, 1_000)).toBe("last sign of life 44 s ago");
    expect(wordsOf(functions.signAtSend(null) ?? "")).toBe("Sending your message");
  });

  it("counts each second, follows the stream's break and return, and tells the status line through these functions", () => {
    expect(SESSION_SCRIPT).toContain("setInterval(count, 1000)");
    expect(SESSION_SCRIPT).toContain('stream.addEventListener("error"');
    expect(SESSION_SCRIPT).toContain('stream.addEventListener("open"');
    expect(SESSION_SCRIPT).toContain("signNews(before, wordsShown())");
    expect(SESSION_SCRIPT).toContain("signAtSend(shownKind())");
  });
});
