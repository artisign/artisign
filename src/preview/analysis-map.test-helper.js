// The /api/journeys response for the journey map tests. Layout and parsing are the server's own code, so the numbers are true.
import { journeyLayout } from "../analysis/layout.ts";
import { journeySchema, stageSchema } from "../usecases/journey-schema.ts";

export function journeysResponse({ stages, journeys, ...rest }) {
  const parsedStages = stages.map((s) => stageSchema.parse({ title: s.id, ...s }));
  const parsedJourneys = journeys
    .map((j) => journeySchema.parse(j))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const { titles, ...other } = rest;
  return {
    revision: "fixture",
    warnings: [],
    titles: {
      ...Object.fromEntries(parsedStages.map((s) => [`stage:${s.id}`, s.title])),
      // The server titles every use case of the project; none at all means there are no use cases.
      ...Object.fromEntries(
        parsedStages.flatMap((s) => (s.use_case ? [[`use_case:${s.use_case}`, s.title]] : [])),
      ),
      ...Object.fromEntries(parsedJourneys.map((j) => [`persona:${j.id}`, `The ${j.id}`])),
      ...titles,
    },
    groups: {},
    stages: parsedStages,
    journeys: parsedJourneys,
    layout: journeyLayout(parsedJourneys, parsedStages),
    findings: {},
    cross_cutting: [],
    validation: {},
    ...other,
  };
}

/** A journey with one visit per stage, named like it; the first one starts, the last one ends. */
export const line = (id, stageIds, start = "self") => ({
  id,
  visits: stageIds.map((stage, i) => ({
    id: stage,
    stage,
    ...(i === 0 ? { start } : {}),
    ...(i === stageIds.length - 1 ? { end: true } : {}),
  })),
});

// Journeys-Spec section 7: a library's reading circles.
const circleStages = [
  { id: "install", title: "Install the app", use_case: "install-app" },
  { id: "accept-invitation", title: "Open the invitation", use_case: "accept-invitation" },
  { id: "register", title: "Register", use_case: "register" },
  { id: "create-circle", title: "Create a reading circle", use_case: "create-circle" },
  { id: "invite-co-organiser", title: "Invite a co-organiser", use_case: "invite-co-organiser" },
  { id: "plan-sessions", title: "Plan the sessions", use_case: "plan-sessions" },
  { id: "ask-volunteers", title: "Ask volunteers to host", use_case: "ask-volunteers" },
  { id: "answer-request", title: "Say yes to a session", use_case: "answer-request" },
  { id: "no-time", title: "Say no for now", use_case: "answer-request", branch: "no-time" },
  { id: "answer-late", title: "Say yes later after all" },
  { id: "read-answer", title: "Read an answer", use_case: "read-answer" },
  { id: "session-covered", title: "Session covered", use_case: "view-session", first_value: true },
  { id: "delete-account", title: "Delete the account", use_case: "delete-account" },
];
const leave = { id: "leave", stage: "delete-account", end: true };
const register = { id: "register", stage: "register" };
const invited = { id: "invited", stage: "accept-invitation", start: "handoff" };
const asked = { ...invited, id: "asked" };
const meets = (journey, visit, kind) => ({ journey, visit, kind });

const circleJourneys = [
  {
    id: "organiser",
    visits: [
      { id: "install", stage: "install", start: "self" },
      register,
      { id: "create", stage: "create-circle" },
      {
        id: "invite",
        stage: "invite-co-organiser",
        meets: [meets("co-organiser", "invited", "invitation")],
      },
      { id: "plan", stage: "plan-sessions", meets: [meets("co-organiser", "plan", "joint")] },
      {
        id: "ask",
        stage: "ask-volunteers",
        next: [
          { to: "answer", kind: "wait", label: "first answer" },
          { to: "late-answer", kind: "wait", label: "late answer" },
        ],
        meets: [
          meets("volunteer", "asked", "request"),
          meets("late-volunteer", "asked", "request"),
        ],
      },
      {
        id: "answer",
        stage: "read-answer",
        next: [
          { to: "ask", kind: "loop", label: "no, ask someone else" },
          { to: "covered", kind: "sequence", label: "yes" },
        ],
      },
      { id: "late-answer", stage: "read-answer", next: [{ to: "covered", kind: "merge" }] },
      { id: "covered", stage: "session-covered" },
      leave,
    ],
  },
  {
    id: "co-organiser",
    visits: [
      invited,
      register,
      { id: "plan", stage: "plan-sessions" },
      { id: "covered", stage: "session-covered" },
      leave,
    ],
  },
  {
    id: "volunteer",
    visits: [
      asked,
      register,
      { id: "yes", stage: "answer-request", meets: [meets("organiser", "answer", "answer")] },
      leave,
    ],
  },
  {
    id: "late-volunteer",
    visits: [
      asked,
      register,
      { id: "no-time", stage: "no-time" },
      {
        id: "late-yes",
        stage: "answer-late",
        meets: [meets("organiser", "late-answer", "answer")],
      },
      leave,
    ],
  },
];

export const circles = (rest) =>
  journeysResponse({ stages: circleStages, journeys: circleJourneys, ...rest });

/** 20 stages and 6 personas in 9 columns; five handoff journeys branch off the first stage. */
export function large() {
  const main = Array.from({ length: 9 }, (_, i) => `s${i}`);
  const sides = [["h1", "h2", "h3"], ["h4", "h5", "h6"], ["h7", "h8"], ["h9", "h10"], ["h11"]];
  return journeysResponse({
    titles: { "use_case:spare": "Spare" },
    stages: [...main, ...sides.flat()].map((id) => ({ id })),
    journeys: [
      line("p1", main),
      ...sides.map((ids, i) => line(`p${i + 2}`, ["s0", ...ids], "handoff")),
    ],
  });
}
