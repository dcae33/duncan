import { scopeOf, GLOBAL_SCOPE, parseMemoryPointers, selectPointers } from "../recall";

const SLUGS = [
  "ai-integrations", "billing", "crm", "data-pipeline", "ops",
  "orders-api", "orders-web", "payments", "reporting", "web-app",
];

describe("scopeOf (FR-001)", () => {
  test("scopes a name containing a project slug — including project-specific feedback", () => {
    expect(scopeOf("feedback_billing_late_fees.md", SLUGS)).toBe("billing");
    expect(scopeOf("project_crm_contact_merge_refactor.md", SLUGS)).toBe("crm");
  });

  test("matches across separator variants (underscores vs hyphens)", () => {
    expect(scopeOf("project_ai_integrations_dev_model.md", SLUGS)).toBe("ai-integrations");
    expect(scopeOf("project_data_pipeline_backfill.md", SLUGS)).toBe("data-pipeline");
  });

  test("prefers the longest slug when one is a token-subsequence of another", () => {
    expect(scopeOf("project_orders_api_v2.md", SLUGS)).toBe("orders-api"); // not orders-web
    expect(scopeOf("note_orders_api.md", ["orders", "orders-api"])).toBe("orders-api"); // longest wins
  });

  test("a name with no project slug is global", () => {
    expect(scopeOf("feedback_concise_code_comments.md", SLUGS)).toBe(GLOBAL_SCOPE);
    expect(scopeOf("user_first_time_e2e_ownership.md", SLUGS)).toBe(GLOBAL_SCOPE);
  });

  test("a name matching two distinct slugs is global (over-include, never hidden)", () => {
    expect(scopeOf("project_billing_and_crm_shared_thing.md", SLUGS)).toBe(GLOBAL_SCOPE);
  });

  test("does not match a slug buried inside an unrelated token", () => {
    // "ops" must not match inside "devops"; token boundaries are enforced.
    expect(scopeOf("feedback_devops_workflow_note.md", SLUGS)).toBe(GLOBAL_SCOPE);
  });
});

const SAMPLE_INDEX = `- [Billing delivery](feedback_billing_late_fees.md) — dunning copy stays plain
- [Concise comments](feedback_concise_code_comments.md) — terse comments, readability first
- [CRM portal](project_crm_contact_merge_refactor.md) — portal split into pages
this line is not a pointer and must be ignored
`;

describe("parseMemoryPointers + selectPointers (FR-002)", () => {
  test("parses pointer lines, capturing the target filename, ignoring non-pointers", () => {
    const pointers = parseMemoryPointers(SAMPLE_INDEX);
    expect(pointers).toHaveLength(3);
    expect(pointers.map((pointer) => pointer.name)).toContain("feedback_billing_late_fees.md");
    expect(pointers.some((pointer) => /not a pointer/.test(pointer.line))).toBe(false);
  });

  test("with no project, only global pointers are selected", () => {
    const selected = selectPointers(parseMemoryPointers(SAMPLE_INDEX), SLUGS);
    expect(selected.map((pointer) => pointer.name)).toEqual(["feedback_concise_code_comments.md"]);
  });

  test("with a project, global plus that project's pointers — excluding other projects'", () => {
    const selected = selectPointers(parseMemoryPointers(SAMPLE_INDEX), SLUGS, "billing");
    const names = selected.map((pointer) => pointer.name);
    expect(names).toContain("feedback_billing_late_fees.md"); // billing-scoped
    expect(names).toContain("feedback_concise_code_comments.md"); // global
    expect(names).not.toContain("project_crm_contact_merge_refactor.md"); // other project
  });

  test("an empty index yields no pointers", () => {
    expect(parseMemoryPointers("")).toEqual([]);
  });
});
