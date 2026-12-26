import { loadRules, type RulesPlaces } from "../rules/load.js";
import type { Advice, Figures, FollowedRule } from "../rules/follow.js";
import type { RuleLevel } from "../rules/record.js";
import { rulesStatus, type RulesStatus, type StatusOptions } from "../rules/status.js";
import { esc, page, shown } from "./templates.js";

/**
 * The page of the rules for the companion server: whether they hold here, which are off, what each did
 * in the past weeks, what that proposes and what the figures cannot show. It only reads, and every
 * figure comes from the status module, so the page cannot disagree with the command. A rule's file may
 * be another person's writing, so all of it is escaped before it is marked up.
 */

export interface RulesView {
  status: RulesStatus;
  /** The one line of each rule, by its place and name. */
  lines: Map<string, string>;
}

const keyOf = ({ place, name }: { place: string; name: string }): string => `${place}/${name}`;

export function loadRulesView(places: RulesPlaces, options: StatusOptions = {}): RulesView {
  return { status: rulesStatus(places, options), lines: new Map(loadRules(places).rules.map((rule) => [keyOf({ place: rule.source.place, name: rule.name }), rule.rule])) };
}

const STYLE = `
.rules { overflow-wrap: anywhere; }
.rules .card > :first-child { margin-top: 0; }
.rules .card > :last-child { margin-bottom: 0; }
.rules .rule { display: grid; grid-template-columns: minmax(0, 1fr) 400px; gap: 8px 24px; padding: 14px 0; border-top: 1px solid var(--border); }
.rules .card > h3 + .rule { border-top: 0; padding-top: 4px; }
.rules .card > .rule:last-child { padding-bottom: 0; }
.rules .meaning { margin: -8px 0 12px; }
.rules .rule p { margin: 0 0 2px; }
.rules .figures { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin: 0; }
.rules .figures dt { color: var(--muted); font-size: 0.8rem; }
.rules .figures dd { margin: 0; font-variant-numeric: tabular-nums; }
.rules .figures b { font-size: 1.05rem; }
.rules .figures span { display: block; color: var(--muted); font-size: 0.78rem; line-height: 1.35; }
.rules .advice { margin: 0; padding-left: 18px; }
.rules .advice li + li { margin-top: 12px; }
@media (max-width: 760px) {
  .rules .rule { grid-template-columns: minmax(0, 1fr); }
}
`;

const LEVELS: { level: RuleLevel; heading: string; meaning: string }[] = [
  { level: "checked", heading: "Checked by code", meaning: "Looked at before each step, which is refused or put to you." },
  { level: "moment", heading: "Said when they apply", meaning: "Told to the agent at the step, the file or the words they are about." },
  { level: "always", heading: "Always present", meaning: "Given to every session at its start, and to its subagents unless the rule says it is for the main session alone." },
];

const ADVICE_HEADING: Record<Advice["kind"], string> = { stronger: "Could be held more strongly", "not-held-by-code": "Broken, and code cannot hold it", "in-the-way": "In the way", silent: "Has not spoken for long" };

const placeName = (place: string): string => (place === "engine" ? "The product" : place);
const day = (at: string): string => at.slice(0, 10);
const often = (count: number): string => (count === 1 ? "once" : `${count} times`);

function figure(label: string, count: number | null, parts: string[]): string {
  return `<div><dt>${label}</dt><dd><b>${count === null ? "n/a" : count}</b>${parts.map((part) => `<span>${part}</span>`).join("")}</dd></div>`;
}

/** The four figures, with what code saw and what a person said told apart. */
function figuresOf(level: RuleLevel, figures: Figures): string {
  const isSeen = level !== "always";
  const byWhom = (code: number, person: number): string[] => (code + person === 0 ? [] : [...(isSeen ? [`${code} by code`] : []), `${person} by you`]);
  return `<dl class="figures">
        ${figure("Applied", isSeen ? figures.applied : null, [...(figures.refused > 0 ? [`${figures.refused} refused`] : []), ...(figures.asked > 0 ? [`${figures.asked} asked`] : [])])}
        ${figure("Said", isSeen ? figures.said : null, [])}
        ${figure("Broken", figures.broken + figures.saidBroken, byWhom(figures.broken, figures.saidBroken))}
        ${figure("In the way", figures.refusedAgain + figures.saidInTheWay, byWhom(figures.refusedAgain, figures.saidInTheWay))}
      </dl>`;
}

function ruleRow(rule: FollowedRule, line: string, isForMainSession: boolean): string {
  const { span, level, lastAt, off } = rule;
  const unjudged = [...(span.cannotJudge > 0 ? [`could not judge ${span.cannotJudge} ${span.cannotJudge === 1 ? "step" : "steps"}`] : []), ...(span.failed > 0 ? [`failed ${often(span.failed)}`] : [])];
  return `<div class="rule" data-rule="${esc(keyOf(rule))}">
      <div>
        <p>${shown(line)}${off ? ' <span class="pill pend">off</span>' : ""}</p>
        <p class="muted">${shown(rule.name)}${isForMainSession ? " · for the main session alone" : ""}${level === "always" ? "" : lastAt === undefined ? " · has not spoken yet" : ` · last spoke ${shown(day(lastAt))}`}${unjudged.length === 0 ? "" : ` · ${unjudged.join(", ")}`}</p>
      </div>
      ${figuresOf(level, span)}
    </div>`;
}

function levelSection({ level, heading, meaning }: (typeof LEVELS)[number], view: RulesView): string {
  const rules = view.status.follow.rules.filter((rule) => rule.level === level);
  const places = [...new Set(rules.map((rule) => rule.place))];
  const forMainSession = new Set(view.status.rules.filter((rule) => rule.for === "main-session").map(keyOf));
  const cards = places.map((place) => `<div class="card"><h3>${shown(placeName(place))}</h3>${rules.filter((rule) => rule.place === place).map((rule) => ruleRow(rule, view.lines.get(keyOf(rule)) ?? "", forMainSession.has(keyOf(rule)))).join("")}</div>`);
  return `<h2>${heading}</h2>
    <p class="muted meaning">${meaning}</p>
    ${cards.length === 0 ? '<p class="muted">No rule of this level.</p>' : cards.join("")}`;
}

function adviceItem(advice: Advice): string {
  return `<li><b>${shown(advice.name)}</b> <span class="muted">${shown(placeName(advice.place))} · ${ADVICE_HEADING[advice.kind]}</span><br>${shown(advice.why)}</li>`;
}

/** The page. Pure. */
export function renderRulesPage(view: RulesView): string {
  const { hosts, off, unreadable, settingsFaults, follow, unseen } = view.status;
  const [here] = hosts;
  const unread = [...unreadable.map(({ file, faults }) => `<li><code>${shown(file)}</code>: ${shown(faults.join("; "))}</li>`), ...settingsFaults.map((fault) => `<li>${shown(fault)}</li>`)];
  const skipped = follow.brokenLines + follow.brokenNotes;
  const body = `<div class="rules">
    <p class="muted"><a href="/">← console</a></p>
    <h1>Rules</h1>
    <p class="muted">What each rule did in the past ${follow.weeks} weeks, since ${shown(day(follow.from))}. Read only.</p>
    <div class="card">
      <p><span class="pill ${here.holds ? "done" : "block"}">${here.holds ? "Holding" : "Not holding"}</span> ${here.holds ? "The checked rules hold on this install: its hook refused the step it was tried with." : `${shown(here.why)}.`}</p>
      ${off.length === 0 ? '<p class="muted">No rule is off.</p>' : `<p><span class="pill pend">Off</span> ${off.map((name) => `<b>${shown(name)}</b>`).join(", ")}. ${off.length === 1 ? "It holds" : "They hold"} nothing here, by the owner's settings.</p>`}
      ${follow.advice.length === 0 ? "" : `<p><a href="#look">${follow.advice.length === 1 ? "One thing to look at" : `${follow.advice.length} things to look at`}</a></p>`}
    </div>
    ${unread.length === 0 ? "" : `<div class="card"><p><b>Could not be read</b>, so what they say does not hold:</p><ul class="plain">${unread.join("")}</ul></div>`}
    ${follow.recordFrom === undefined ? '<p class="card">No rule has spoken on this install yet. The figures begin with the first step a rule applies to.</p>' : ""}
    ${LEVELS.map((level) => levelSection(level, view)).join("\n    ")}
    <h2 id="look">What the figures propose</h2>
    ${follow.advice.length === 0 ? '<p class="muted">Nothing.</p>' : `<div class="card"><ul class="advice">${follow.advice.map(adviceItem).join("")}</ul></div>
    <p class="muted">Nothing here changes a rule. Tell the agent in a session what you want changed, or that you have looked at one; a change is shown to you first and needs your yes.</p>`}
    <h2>What the figures cannot show</h2>
    <ul class="plain">${unseen.map((sentence) => `<li>${shown(sentence)}</li>`).join("")}${skipped === 0 ? "" : `<li>${skipped} ${skipped === 1 ? "line" : "lines"} of the record could not be read and ${skipped === 1 ? "is" : "are"} not counted.</li>`}</ul>
  </div>`;
  return page("Rules", body, STYLE);
}
