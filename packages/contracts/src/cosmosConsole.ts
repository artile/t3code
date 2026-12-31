import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * One T3 project (or a folder inside it) bound to a CosmOS Organization, or to one Project of it.
 * The T3 thread is only a view of a CosmOS Thread.
 */
export const CosmosProjectBinding = Schema.Struct({
  organization: TrimmedNonEmptyString,
  /** Set when a `[project.<slug>]` entry has its own `t3_project`. */
  project: Schema.optionalKey(TrimmedNonEmptyString),
  /** A T3 project id, or an absolute path of the T3 project or of a folder inside it. */
  t3Project: TrimmedNonEmptyString,
  /** The `[box.<id>]` that hosts the Runs: the Organization's `box`. */
  box: Schema.optionalKey(TrimmedNonEmptyString),
});
export type CosmosProjectBinding = typeof CosmosProjectBinding.Type;

/** An `[organization.<id>]` entry whose Runs show as T3 threads. */
export const CosmosOrganization = Schema.Struct({ id: TrimmedNonEmptyString });
export type CosmosOrganization = typeof CosmosOrganization.Type;

/** A `[project.<slug>]` entry whose Runs show as T3 threads. */
export const CosmosProject = Schema.Struct({
  slug: TrimmedNonEmptyString,
  organization: TrimmedNonEmptyString,
  /** The Client the Project serves, shown next to the Project; absent for an own Project. */
  client: Schema.optionalKey(TrimmedNonEmptyString),
  /** Fork: `t3_thread`, the Project's Cooperator thread on its Box. */
  t3Thread: Schema.optionalKey(TrimmedNonEmptyString),
  /** Fork: `t3_title`, that thread's title, such as `coop MR`. */
  t3Title: Schema.optionalKey(TrimmedNonEmptyString),
});
export type CosmosProject = typeof CosmosProject.Type;

/**
 * A `[box.<id>]` entry. `t3Environment` is the T3 environment id of the Box's T3 server
 * (`<origin>/.well-known/t3/environment` answers it). A client applies the console of its primary
 * host to that environment when the environment sends no console of its own (COSM-632).
 */
export const CosmosBox = Schema.Struct({
  id: TrimmedNonEmptyString,
  t3Environment: Schema.optionalKey(TrimmedNonEmptyString),
});
export type CosmosBox = typeof CosmosBox.Type;

/** The T3 user of this session and the Actor `[operator.<t3_user>]` maps it to. */
export const CosmosOperator = Schema.Struct({
  t3User: TrimmedNonEmptyString,
  actorId: TrimmedNonEmptyString,
});
export type CosmosOperator = typeof CosmosOperator.Type;

export const CosmosViewFilter = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("all") }),
  Schema.Struct({ kind: Schema.Literal("organization"), id: TrimmedNonEmptyString }),
  Schema.Struct({ kind: Schema.Literal("project"), slug: TrimmedNonEmptyString }),
]);
export type CosmosViewFilter = typeof CosmosViewFilter.Type;

/** How one T3 user views the CosmOS category. The server keeps it per T3 user. */
export const CosmosViewSettings = Schema.Struct({
  filter: CosmosViewFilter,
  grouping: Schema.Literals(["none", "organization-project"]),
});
export type CosmosViewSettings = typeof CosmosViewSettings.Type;

export const DEFAULT_COSMOS_VIEW_SETTINGS: CosmosViewSettings = {
  filter: { kind: "all" },
  grouping: "none",
};

/**
 * A `[role.<address>]` entry: a Role of a Project, such as the Cooperator `coop@myremotely`, and
 * the Roles it supervises. A Role sees the T3 threads of its own Project and of every Role it
 * supervises, directly or through another Role (COSM-670).
 */
export const CosmosRole = Schema.Struct({
  address: TrimmedNonEmptyString,
  organization: TrimmedNonEmptyString,
  project: TrimmedNonEmptyString,
  supervises: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
});
export type CosmosRole = typeof CosmosRole.Type;

/** The Chat Post that started a CosmOS T3 thread: Aplink routed its Chat Room to the Role. */
export const CosmosChatPost = Schema.Struct({
  /** `telegram`, `whatsapp`, `email` and so on: the Chat Room id's prefix. */
  channel: TrimmedNonEmptyString,
  chatRoom: TrimmedNonEmptyString,
  /** Absent while the Vault keeps it sealed for this reader. */
  author: Schema.optionalKey(Schema.String),
  /** Absent while the Vault keeps it sealed for this reader. */
  text: Schema.optionalKey(Schema.String),
  sealed: Schema.optionalKey(Schema.Boolean),
  /** ISO time of the Chat Post. */
  at: Schema.String,
});
export type CosmosChatPost = typeof CosmosChatPost.Type;

/** One Run of the Role in this T3 thread. */
export const CosmosThreadRun = Schema.Struct({
  id: TrimmedNonEmptyString,
  status: Schema.Literals(["running", "waiting", "done", "failed"]),
  startedAt: Schema.String,
  endedAt: Schema.optionalKey(Schema.String),
  /** One line: what the Run did. */
  summary: Schema.optionalKey(Schema.String),
});
export type CosmosThreadRun = typeof CosmosThreadRun.Type;

/** The reply the Role sent back to the Chat Room. */
export const CosmosThreadReply = Schema.Struct({
  chatRoom: TrimmedNonEmptyString,
  /** Absent while the Vault keeps it sealed for this reader. */
  text: Schema.optionalKey(Schema.String),
  at: Schema.String,
});
export type CosmosThreadReply = typeof CosmosThreadReply.Type;

/** One selectable answer option on a thread Decision prompt (OpenUI `@questions` / `@turn ?`). */
export const CosmosDecisionOption = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  why: Schema.optionalKey(Schema.String),
  recommended: Schema.optionalKey(Schema.Boolean),
});
export type CosmosDecisionOption = typeof CosmosDecisionOption.Type;

/** Key/value fact shown in a Decision card context block (e.g. Client, Budget, Ticket). */
export const CosmosDecisionFact = Schema.Struct({
  label: TrimmedNonEmptyString,
  value: TrimmedNonEmptyString,
});
export type CosmosDecisionFact = typeof CosmosDecisionFact.Type;

/** One line from an OpenUI `@status` block (`+` done, `>` active, `~` waiting, `!` blocked, `-` todo). */
export const CosmosStatusLine = Schema.Struct({
  state: Schema.Literals(["+", ">", "~", "!", "-"]),
  text: Schema.String,
  indent: Schema.optionalKey(Schema.Number),
});
export type CosmosStatusLine = typeof CosmosStatusLine.Type;

/** A live operator decision pending in a T3 thread (parsed from OpenUI `@turn ?`, `@questions`, or runtime ask). */
export const CosmosDecisionPrompt = Schema.Struct({
  id: TrimmedNonEmptyString,
  channel: Schema.optionalKey(TrimmedNonEmptyString),
  author: Schema.optionalKey(Schema.String),
  trigger: Schema.String,
  /** Additional background lines, quotes, or what the agent already did before asking. */
  details: Schema.optionalKey(Schema.Array(Schema.String)),
  /** OpenUI `@status` checklist lines from the latest turn. */
  statusLines: Schema.optionalKey(Schema.Array(CosmosStatusLine)),
  /** Compact structured facts (client, ticket, amount, deadline, link). */
  facts: Schema.optionalKey(Schema.Array(CosmosDecisionFact)),
  /** Folded OpenUI `@files` paths touched or referenced in the turn. */
  files: Schema.optionalKey(Schema.Array(Schema.String)),
  proposal: Schema.optionalKey(Schema.String),
  question: Schema.String,
  options: Schema.Array(CosmosDecisionOption),
  createdAt: Schema.String,
});
export type CosmosDecisionPrompt = typeof CosmosDecisionPrompt.Type;

/** A high-signal thread completion or alert (OpenUI Verdict + `@status` + `@files` + optional `Form("next")` actions). */
export const CosmosHighSignalNote = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: Schema.Literals(["result", "alert"]),
  title: TrimmedNonEmptyString,
  body: Schema.String,
  /** Additional context bullets, links, or concrete outcomes. */
  details: Schema.optionalKey(Schema.Array(Schema.String)),
  /** OpenUI `@status` checklist lines showing what was done / what remains. */
  statusLines: Schema.optionalKey(Schema.Array(CosmosStatusLine)),
  /** Structured key/value facts (commit, quota, impact, deadline). */
  facts: Schema.optionalKey(Schema.Array(CosmosDecisionFact)),
  /** Folded OpenUI `@files` paths touched or referenced in the turn. */
  files: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Selectable next-step actions from OpenUI `Form("next")` (optional: Enter with none ticked just Acks). */
  nextActions: Schema.optionalKey(Schema.Array(CosmosDecisionOption)),
  createdAt: Schema.String,
});
export type CosmosHighSignalNote = typeof CosmosHighSignalNote.Type;

export const CardTier = Schema.Literals(["client", "product", "internal", "personal"]);
export type CardTier = typeof CardTier.Type;

const HubCardId = Schema.String.check(Schema.isPattern(/^CRD-[0-9]+$/));
export const SyncCardState = Schema.Struct({
  cardId: HubCardId,
  action: Schema.Literals(["seen", "aside", "unaside", "answered", "dismissed", "reopened"]),
});
export type SyncCardState = typeof SyncCardState.Type;

export const SetCardTierOverride = Schema.Struct({
  cardId: HubCardId,
  tierOverride: Schema.NullOr(CardTier),
});
export type SetCardTierOverride = typeof SetCardTierOverride.Type;

/** A page an agent showed that still waits for the reader. A thread can have several. */
export const CosmosWaitingCard = Schema.Struct({
  /** The page's attachment. */
  id: TrimmedNonEmptyString,
  /** The page's own name: a later card of this name replaces it. Absent on unnamed pages. */
  name: Schema.optional(Schema.String),
  kind: Schema.Literals(["urgent", "blocker", "decision", "alert", "result"]),
  cardId: Schema.optional(HubCardId),
  tier: Schema.optional(CardTier),
  tierOverride: Schema.optional(CardTier),
  ticketId: Schema.optional(TrimmedNonEmptyString),
  status: Schema.optional(Schema.Literals(["open", "aside"])),
  seenAt: Schema.optional(Schema.Number),
  /** Its question, or what a page without one says first. */
  title: Schema.String,
  /** Cards with the same group may be answered together, where the client offers that. */
  batchGroup: Schema.optional(TrimmedNonEmptyString),
  /** How far a yes may reach, as the card offers it. A client ignores words it does not know. */
  allowScopes: Schema.optional(Schema.Array(Schema.String)),
  createdAt: Schema.String,
});
export type CosmosWaitingCard = typeof CosmosWaitingCard.Type;

/** A result an agent said it will come back with. */
export const CosmosPromise = Schema.Struct({
  text: Schema.String,
  createdAt: Schema.String,
  /** From then on an idle thread has gone silent. */
  dueAt: Schema.String,
});
export type CosmosPromise = typeof CosmosPromise.Type;

/** Work a thread sent to another thread and has no answer to yet. T3 keeps it, no agent writes it. */
const CosmosOpenWorkItemFields = {
  threadId: TrimmedNonEmptyString,
  /** The linked environment the other thread is in. Absent: this one. */
  environmentId: Schema.optional(TrimmedNonEmptyString),
  title: Schema.String,
  askedAt: Schema.String,
  /** The newest message to that thread; only a report after it answers. */
  lastAskedAt: Schema.String,
  lastAskId: Schema.String,
  /** Messages that asked for a turn of their own. One report may answer fewer than all of them. */
  asks: Schema.Number,
  /** When the sender expects the report, where it said so. */
  dueAt: Schema.optional(Schema.String),
  /** T3 told the sender that no report came. */
  wokenAt: Schema.optional(Schema.String),
  wokenFor: Schema.optional(Schema.Literals(["stopped", "late", "unreachable"])),
  /** The message that told it. */
  wokenBy: Schema.optional(Schema.String),
  /** How often, since the newest message. */
  wakes: Schema.optional(Schema.Number),
  /** It is stalled: nobody who sent it did anything about it. The reader sees it in the list only. */
  silentAt: Schema.optional(Schema.String),
  /** T3 last tried to hand it to the front thread, which looks after stalled work. */
  frontTriedAt: Schema.optional(Schema.String),
  /** How often the front thread took the message. */
  frontWakes: Schema.optional(Schema.Number),
  /** The newest message to the front thread. */
  frontWokenBy: Schema.optional(Schema.String),
};
export const CosmosOpenWorkItem = Schema.Struct({
  ...CosmosOpenWorkItemFields,
  /** As it was before the newest message, for one that turns out to want no report. */
  before: Schema.optional(Schema.Struct(CosmosOpenWorkItemFields)),
});
export type CosmosOpenWorkItem = typeof CosmosOpenWorkItem.Type;

export const CosmosOpenWork = Schema.Struct({
  items: Schema.Array(CosmosOpenWorkItem),
  /** Every thread this one sent work to, newest last: what they write here is a report. */
  workers: Schema.Array(Schema.String),
  /** Turns that a report started and that still bring the reader a result, newest last. */
  resultRuns: Schema.optional(Schema.Array(Schema.String)),
  /** When the last open item closed. */
  clearedAt: Schema.optional(Schema.String),
});
export type CosmosOpenWork = typeof CosmosOpenWork.Type;

/** What a CosmOS T3 thread is a view of: the Role, its Project, the Chat Post and the Runs. */
export const CosmosThreadFacts = Schema.Struct({
  role: TrimmedNonEmptyString,
  organization: TrimmedNonEmptyString,
  project: TrimmedNonEmptyString,
  /** The Client the Project serves; absent for an own Project. */
  client: Schema.optionalKey(TrimmedNonEmptyString),
  /** HQ's state of the session; absent: the T3 thread's own status tells it. */
  state: Schema.optionalKey(Schema.Literals(["running", "waiting", "done"])),
  chatPost: Schema.optionalKey(CosmosChatPost),
  runs: Schema.Array(CosmosThreadRun),
  reply: Schema.optionalKey(CosmosThreadReply),
  /** Set while the latest Run waits: what it waits for, such as a Decision card or a reply. */
  waitingFor: Schema.optionalKey(Schema.String),
  /** Active operator decision prompt awaiting Tao's reply in this T3 thread. */
  decision: Schema.optionalKey(CosmosDecisionPrompt),
  /** Latest high-signal note (result or critical alert) awaiting 1-click Acknowledge. */
  note: Schema.optionalKey(CosmosHighSignalNote),
});
export type CosmosThreadFacts = typeof CosmosThreadFacts.Type;

/** One CosmOS session as HQ serves it: a T3 thread and what it is a view of (COSM-674). */
export const CosmosSession = Schema.Struct({
  t3ThreadId: TrimmedNonEmptyString,
  ...CosmosThreadFacts.fields,
});
export type CosmosSession = typeof CosmosSession.Type;

/** HQ's `GET /api/cosmos/sessions`: the sessions the signing Actor may see, and the tree. */
export const CosmosSessionsSnapshot = Schema.Struct({
  roles: Schema.Array(CosmosRole),
  projects: Schema.Array(CosmosProject),
  sessions: Schema.Array(CosmosSession),
});
export type CosmosSessionsSnapshot = typeof CosmosSessionsSnapshot.Type;

/** The context string of a signed HQ read (CosmOS `@cosmos/spark/hq-read`). */
export const HQ_READ_CONTEXT = "cosmos.hq-read.v1";

/** The context string of a device's Spark key binding request (CosmOS `@cosmos/spark/key-bind`). */
export const SPARK_KEY_BIND_CONTEXT = "cosmos.spark-key-bind.v1";
/** The HQ page that shows the device and asks the operator to bind its key. */
export const SPARK_KEY_BIND_PATH = "/hq/spark-key";

/** The addresses of the Roles whose T3 threads `address` sees: itself and every Role below it. */
export function cosmosRoleReach(
  roles: ReadonlyArray<CosmosRole>,
  address: string,
): ReadonlyArray<string> {
  const byAddress = new Map(roles.map((role) => [role.address, role]));
  const reach: string[] = [];
  const visit = (next: string) => {
    if (reach.includes(next)) return;
    reach.push(next);
    for (const child of byAddress.get(next)?.supervises ?? []) visit(child);
  };
  visit(address);
  return reach;
}

/** The host's CosmOS console file (`org/t3-console.toml`), read by the server. */
export const CosmosConsoleConfig = Schema.Struct({
  /** HQ control-room base URL. */
  hqUrl: TrimmedNonEmptyString,
  /** The HQ Decision deck. Decision cards are signed there only. */
  decisionsUrl: TrimmedNonEmptyString,
  /** Optional JSON endpoint that answers `{ "open": <number> }`. */
  decisionsCountUrl: Schema.optionalKey(TrimmedNonEmptyString),
  /** The sidebar category label. */
  category: Schema.optionalKey(TrimmedNonEmptyString),
  /** `off`: no idle compaction for any CosmOS thread. */
  autoCompact: Schema.optionalKey(Schema.Literals(["off", "on"])),
  organizations: Schema.optionalKey(Schema.Array(CosmosOrganization)),
  projects: Schema.optionalKey(Schema.Array(CosmosProject)),
  bindings: Schema.Array(CosmosProjectBinding),
  boxes: Schema.optionalKey(Schema.Array(CosmosBox)),
  /** `[role.<address>]` entries: the Roles of the Projects and who supervises whom. */
  roles: Schema.optionalKey(Schema.Array(CosmosRole)),
  /** Per session: absent when the session's T3 user has no `[operator.<t3_user>]` entry. */
  operator: Schema.optionalKey(CosmosOperator),
  /** Per session: the T3 user's saved view of the category. */
  view: Schema.optionalKey(CosmosViewSettings),
});
export type CosmosConsoleConfig = typeof CosmosConsoleConfig.Type;

const trimTrailingSlash = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path);

const isAbsolutePath = (value: string) => value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value);

/** True when `path` is `root` or a folder inside it. */
export function isPathWithin(root: string, path: string): boolean {
  const base = trimTrailingSlash(root);
  const target = trimTrailingSlash(path);
  return target === base || target.startsWith(base === "/" ? "/" : `${base}/`);
}

function bindingClaimsProject(
  binding: CosmosProjectBinding,
  project: { readonly id: string; readonly workspaceRoot: string },
): boolean {
  if (!isAbsolutePath(binding.t3Project)) return binding.t3Project === project.id;
  // The bound folder sits in the T3 project, or the T3 project sits in the bound folder, as a Box
  // makes one T3 project per Project inside the Organization's folder (COSM-674).
  return (
    isPathWithin(project.workspaceRoot, binding.t3Project) ||
    isPathWithin(binding.t3Project, project.workspaceRoot)
  );
}

/** The first binding that claims a T3 project: by project id, or a path in its workspace root. */
export function findCosmosBinding(
  config: Pick<CosmosConsoleConfig, "bindings"> | undefined,
  project: { readonly id: string; readonly workspaceRoot: string },
): CosmosProjectBinding | null {
  if (config === undefined) return null;
  return config.bindings.find((binding) => bindingClaimsProject(binding, project)) ?? null;
}

/**
 * The console a client applies to a T3 environment that sends none, such as a stock T3 server
 * on another Box: the primary host's console, with only the bindings of the Boxes whose
 * `t3Environment` is this environment. The per-session operator and view stay with the primary
 * host. Null when no Box names the environment.
 */
export function borrowCosmosConsole(
  primary: CosmosConsoleConfig,
  environmentId: string,
): CosmosConsoleConfig | null {
  const boxes = new Set(
    (primary.boxes ?? []).filter((box) => box.t3Environment === environmentId).map((box) => box.id),
  );
  if (boxes.size === 0) return null;
  const { operator: _operator, view: _view, ...shared } = primary;
  return {
    ...shared,
    bindings: primary.bindings.filter(
      (binding) => binding.box !== undefined && boxes.has(binding.box),
    ),
  };
}

export interface CosmosThreadGroup {
  readonly organization: string;
  /** Null when the thread's folder names no Project of the file. */
  readonly project: string | null;
}

/**
 * The Organization and Project of a thread in a bound T3 project. A Project with its own
 * `t3_project` claims the threads that work in that folder; else a thread whose folder sits
 * in `<organization t3_project>/<slug>` belongs to the Project `<slug>` of that Organization.
 */
export function resolveCosmosThreadGroup(
  config: Pick<CosmosConsoleConfig, "bindings" | "projects"> | undefined,
  project: { readonly id: string; readonly workspaceRoot: string },
  thread: { readonly worktreePath: string | null },
): CosmosThreadGroup | null {
  if (config === undefined) return null;
  const claiming = config.bindings.filter((binding) => bindingClaimsProject(binding, project));
  if (claiming.length === 0) return null;
  const folder = thread.worktreePath ?? project.workspaceRoot;
  const ownProject = claiming.find(
    (binding) =>
      binding.project !== undefined &&
      (isAbsolutePath(binding.t3Project) ? isPathWithin(binding.t3Project, folder) : true),
  );
  if (ownProject?.project !== undefined) {
    return { organization: ownProject.organization, project: ownProject.project };
  }
  const organizationBinding =
    claiming.find((binding) => binding.project === undefined) ?? claiming[0]!;
  const organization = organizationBinding.organization;
  const root = isAbsolutePath(organizationBinding.t3Project)
    ? organizationBinding.t3Project
    : project.workspaceRoot;
  if (folder !== root && isPathWithin(root, folder)) {
    const slug = trimTrailingSlash(folder)
      .slice(trimTrailingSlash(root).length + 1)
      .split("/")[0];
    const match = config.projects?.find(
      (entry) => entry.slug === slug && entry.organization === organization,
    );
    if (match !== undefined) return { organization, project: match.slug };
  }
  return { organization, project: null };
}

/** True when the view filter keeps a thread of this group. */
export function cosmosViewKeeps(filter: CosmosViewFilter, group: CosmosThreadGroup): boolean {
  switch (filter.kind) {
    case "all":
      return true;
    case "organization":
      return group.organization === filter.id;
    case "project":
      return group.project === filter.slug;
  }
}

/** An operator input in a CosmOS T3 thread, signed in the browser (COSM-562). */
export const CosmosOperatorInput = Schema.Struct({
  kind: Schema.Literals(["note", "interrupt"]),
  actorId: TrimmedNonEmptyString,
  t3ThreadId: TrimmedNonEmptyString,
  /** Stable for one input: a retry uses the same id. */
  itemId: Schema.String.check(Schema.isPattern(/^[\w:.-]{1,200}$/)),
  /** Epoch ms when the operator sent it. */
  at: Schema.Int,
  /** A note's text, as signed (before trim). */
  text: Schema.optionalKey(Schema.String),
  /** Canonical base64 Ed25519 signature of `operatorInputMessage`. */
  signature: TrimmedNonEmptyString,
});
export type CosmosOperatorInput = typeof CosmosOperatorInput.Type;

/** Boxer's answer, or why the input never reached it. */
export const CosmosOperatorInputResult = Schema.Union([
  Schema.TaggedStruct("noted", {
    projectSlug: Schema.String,
    runId: Schema.String,
    delivered: Schema.Boolean,
  }),
  Schema.TaggedStruct("cancelled", {
    projectSlug: Schema.String,
    runId: Schema.String,
    leaseHeld: Schema.Boolean,
  }),
  /** `status` 0: refused here, before any post to Boxer. */
  Schema.TaggedStruct("refused", {
    status: Schema.Int,
    refusal: Schema.String,
    reason: Schema.String,
  }),
  /** Boxer gave no answer. The input is not delivered; never send it to the Harness. */
  Schema.TaggedStruct("unreachable", { reason: Schema.String }),
]);
export type CosmosOperatorInputResult = typeof CosmosOperatorInputResult.Type;

/** The context string of the signed bytes; separates this use of the Spark key from others. */
export const T3_OPERATOR_INPUT_CONTEXT = "cosmos.t3-operator-input.v1";
