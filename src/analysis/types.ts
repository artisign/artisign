import type { Journey, Meeting, Stage, Transition, Visit } from "../usecases/journey-schema.js";
import type { EffectiveBranch, EffectiveStep, EffectiveUseCase } from "../usecases/resolve.js";
import type {
  Constellation,
  DataObject,
  Dimension,
  Entity,
  Persona,
  UseCase,
} from "../usecases/schema.js";

export type Severity = "inconsistency" | "gap" | "hint";
export type Level = "plan" | "screens" | "flows" | "journeys";

export type Finding = {
  id: string;
  check: string;
  severity: Severity;
  /** Together with the check name, these refs in check-defined order determine the id. */
  refs: string[];
  /** Sorted, unique context refs, uncapped in the engine. */
  related: string[];
  message: string;
  on_journey?: true;
};

export type NotCheckable = { check: string; ref: string; data_needed: string };
export type Skipped = {
  level: Level;
  reason: "no_use_cases" | "no_screens" | "no_flows" | "no_journeys";
};

export type ScreenInfo = {
  name: string;
  variant_of?: string;
  variant_kind?: "state" | "overlay" | "step";
  flow_role?: "start" | "terminal";
  /** Absent when the node set has not been loaded. */
  nodes?: ReadonlySet<string>;
  html_hash?: string;
};

export type Edge = { from_screen: string; from_node: string; event: string; to_screen: string };

export type Snapshot = {
  useCases: UseCase[];
  dimensions: Dimension[];
  personas: Persona[];
  entities: Entity[];
  constellations: Constellation[];
  dataObjects: DataObject[];
  stages: Stage[];
  journeys: Journey[];
  screens: ScreenInfo[];
  edges: Edge[];
  /** Sorted project-relative paths of files that could not be loaded. */
  invalid: string[];
};

/** Each supplied list contains complete entries to upsert by id. */
export type SnapshotChanges = Partial<
  Pick<
    Snapshot,
    | "dimensions"
    | "personas"
    | "entities"
    | "constellations"
    | "dataObjects"
    | "useCases"
    | "stages"
    | "journeys"
  >
>;

export type Metrics = {
  use_cases: {
    id: string;
    user_steps: number;
    steps: number;
    branches: number;
    entry_depth: number | null;
    basis: "proxy";
    weighted_cost?: { value: number; basis: "estimate" };
  }[];
  families: { screen: string; variants: number; use_cases: string[] }[];
  journeys: {
    persona: string;
    steps_to_first_value: number | null;
    loops: { from: string; to: string; user_steps: number }[];
    stages: string[];
    basis: "proxy";
  }[];
};

export type AnalysisResult = {
  findings: Finding[];
  not_checkable: NotCheckable[];
  skipped: Skipped[];
  metrics: Metrics;
};

export type CasePath = {
  branch?: EffectiveBranch;
  steps: { step: EffectiveStep; operator: boolean; viewer?: string }[];
};

export type CaseModel = {
  useCase: EffectiveUseCase;
  variant?: string;
  main: CasePath;
  branches: CasePath[];
  userSteps: number;
};

export type Family = { members: ScreenInfo[]; useCases: Set<string> };
export type Operation = "create" | "read" | "update" | "delete";
/** Case ids per operation, except unknown which holds step refs. */
export type CrudRow = Record<Operation | "unknown", Set<string>>;
export type StateRequirement = {
  subject: string;
  property: string;
  object?: string;
  caseId: string;
  /** It asks for something not to be there, which needs no producer. */
  absent?: true;
};

export type VisitNode = {
  persona: string;
  ref: string;
  /** Position in the journey's visit list. */
  index: number;
  visit: Visit;
  stage?: Stage;
  /** The stage's case in the visit's variant, and the path of the stage's branch or `main`. */
  case?: CaseModel;
  path?: CasePath;
  /** Transitions within the journey, loops and implicit sequences included. */
  next: { to: VisitNode; kind: Transition["kind"] }[];
  /** Incoming edges of the precedence graph: no loops, no joint or contradictory meetings. */
  before: { from: VisitNode; kind: Transition["kind"] | "meeting" }[];
};

export type MeetingPoint = {
  from: VisitNode;
  /** Absent when the counterpart journey or visit does not exist. */
  to?: VisitNode;
  meeting: Meeting;
  conflict?: "missing" | "earlier";
};

export type JourneyGraph = {
  /** Sorted by persona; visits in list order. */
  journeys: { persona: string; visits: VisitNode[] }[];
  meetings: MeetingPoint[];
  /** All visits in a topological order of the precedence graph. */
  order: VisitNode[];
};

export type Model = {
  snapshot: Snapshot;
  cases: CaseModel[];
  familyOf: Map<string, string>;
  families: Map<string, Family>;
  edges: Edge[];
  crud: Map<string, CrudRow>;
  requirements: StateRequirement[];
  /** Objects that an output or a step without an earlier state clearly creates. */
  clearlyCreated: Set<string>;
  /** Authored property names per object and across all objects ("*"). */
  producers: Map<string, Set<string>>;
  journeyCases: Set<string>;
  journeys: JourneyGraph;
  /** Objects a step without data names, by the step's ref in its own effective case. */
  unknownObjects: Map<string, Set<string>>;
};

export type CheckResult = {
  findings: Omit<Finding, "id" | "on_journey">[];
  not_checkable: NotCheckable[];
};

export type Check = {
  id: string;
  level: Level;
  absence: boolean;
  run: (model: Model) => CheckResult;
};
