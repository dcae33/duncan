import { workflowCallsOf } from "../metrics/agent-event";

/**
 * Workflow CLI arguments in the forms the first backfill could not read: double-quoted JSON with
 * escaped inner quotes, an argument that follows flags or redirections, and one echoed on stdin. Arguments the shell
 * builds from a variable or a file stay unreadable and keep only the command name.
 */
describe("workflowCallsOf argument forms", () => {
  const claim = { command: "claim-task", project: "shop", milestone: "entry-update", task: "P2.1" };

  it("reads a double-quoted argument with escaped quotes like a single-quoted one", () => {
    const single = `node mcp-server/dist/cli.js claim-task '{"project":"shop","milestone":"entry-update","taskId":"P2.1"}'`;
    const double = `node mcp-server/dist/cli.js claim-task "{\\"project\\":\\"shop\\",\\"milestone\\":\\"entry-update\\",\\"taskId\\":\\"P2.1\\"}"`;
    expect(workflowCallsOf(single)).toEqual([claim]);
    expect(workflowCallsOf(double)).toEqual([claim]);
  });

  it("reads the status a double-quoted update-status sets", () => {
    const command = `cd /root && node mcp-server/dist/cli.js update-status "{\\"project\\":\\"ai-integrations\\",\\"milestone\\":\\"m\\",\\"taskId\\":\\"P1.1\\",\\"status\\":\\"done\\"}" | jq .`;
    expect(workflowCallsOf(command)).toEqual([
      { command: "update-status", project: "ai-integrations", milestone: "m", task: "P1.1", status: "done" },
    ]);
  });

  it("reads an argument that follows flags or redirections", () => {
    expect(
      workflowCallsOf(`node dist/cli.js claim-task --quiet 2>&1 '{"project":"shop","milestone":"entry-update","taskId":"P2.1"}'`),
    ).toEqual([claim]);
  });

  it("reads an argument echoed into the call on stdin", () => {
    expect(
      workflowCallsOf(
        `cd /root && echo '{"project":"shop","milestone":"entry-update","taskId":"P2.1"}' | node mcp-server/dist/cli.js claim-task 2>&1 | head -5`,
      ),
    ).toEqual([claim]);
    expect(
      workflowCallsOf(
        `echo '{"project":"shop","milestone":"entry-update","taskId":"P2.1"}'|node dist/cli.js claim-task; node dist/cli.js milestones`,
      ),
    ).toEqual([claim, { command: "milestones" }]);
  });

  it("keeps only the command name for an argument built from a variable, a substitution or a file", () => {
    expect(workflowCallsOf(`node mcp-server/dist/cli.js claim-task "{$M,\\"taskId\\":\\"$t\\"}" >/dev/null`)).toEqual([
      { command: "claim-task" },
    ]);
    expect(
      workflowCallsOf(`node mcp-server/dist/cli.js claim-task "{\\"project\\":\\"$P\\",\\"milestone\\":\\"m\\",\\"taskId\\":\\"P1.1\\"}"`),
    ).toEqual([{ command: "claim-task" }]);
    expect(workflowCallsOf(`node mcp-server/dist/cli.js complete "$(cat args.json)"`)).toEqual([{ command: "complete" }]);
    expect(workflowCallsOf(`node mcp-server/dist/cli.js claim-task 2>&1 | grep status`)).toEqual([{ command: "claim-task" }]);
  });

  it("reads each call of a chain whatever quoting each one uses", () => {
    const command =
      `node mcp-server/dist/cli.js update-status '{"project":"shop","milestone":"entry-update","taskId":"P2.0","status":"done"}'` +
      ` && node mcp-server/dist/cli.js claim-task "{\\"project\\":\\"shop\\",\\"milestone\\":\\"entry-update\\",\\"taskId\\":\\"P2.1\\"}"`;
    expect(workflowCallsOf(command)).toEqual([
      { command: "update-status", project: "shop", milestone: "entry-update", task: "P2.0", status: "done" },
      claim,
    ]);
  });
});

describe("workflowCallsOf handoff ids", () => {
  const resume = { command: "resume", project: "shop", milestone: "entry-update", handoff: "h-1a2b3c" };

  it("reads the handoff id of a resume call in every argument form", () => {
    const single = `node mcp-server/dist/cli.js resume '{"project":"shop","milestone":"entry-update","handoff":"h-1a2b3c"}'`;
    const double = `node mcp-server/dist/cli.js resume "{\\"project\\":\\"shop\\",\\"milestone\\":\\"entry-update\\",\\"handoff\\":\\"h-1a2b3c\\"}"`;
    const piped = `echo '{"project":"shop","milestone":"entry-update","handoff":"h-1a2b3c"}' | node mcp-server/dist/cli.js resume`;
    expect(workflowCallsOf(single)).toEqual([resume]);
    expect(workflowCallsOf(double)).toEqual([resume]);
    expect(workflowCallsOf(piped)).toEqual([resume]);
  });

  it("reads one a checkpoint call names, and none from checkpoint's own handoff:true", () => {
    expect(
      workflowCallsOf(`node dist/cli.js checkpoint '{"project":"shop","milestone":"entry-update","handoff":"h-1a2b3c"}'`),
    ).toEqual([{ ...resume, command: "checkpoint" }]);
    expect(workflowCallsOf(`node dist/cli.js checkpoint '{"project":"shop","milestone":"entry-update","handoff":true}'`)).toEqual([
      { command: "checkpoint", project: "shop", milestone: "entry-update" },
    ]);
  });

  it("has none on a call without the argument", () => {
    const [call] = workflowCallsOf(`node dist/cli.js resume '{"project":"shop","milestone":"entry-update"}'`);
    expect(call).toEqual({ command: "resume", project: "shop", milestone: "entry-update" });
    expect("handoff" in call).toBe(false);
  });
});
