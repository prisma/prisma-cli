import { type CommandContext, positional } from "@prisma/cli-engine";
import {
  type AddressMatch,
  describeEnvironment,
  type ResolvedSubject,
  resolveBranchScopedSubject,
} from "../../lib/address/address";
import {
  type AppProvider,
  type AppRecord,
  createAppProvider,
  type DeploymentRecord,
  type DomainRecord,
} from "../../lib/app/app-provider";
import { resolveDefaultBranch } from "../../lib/branch/default-branch";
import { type BranchRecord, listProjectBranches } from "../../lib/branch/list";
import { ApiAnswerError } from "../../lib/management-api-error";
import { projectApiError } from "../../lib/project/provider";
import {
  type ProjectCandidate,
  type ProjectResolutionContext,
  projectResolutionErrorToStructured,
  resolveProjectTarget,
  sortProjects,
} from "../../lib/project/resolution";
import type { AuthWorkspace } from "../../types/auth";
import type { BranchRole } from "../../types/branch";
import type { ProjectResolution, ProjectSummary } from "../../types/project";
import {
  environmentTokenWithoutWorkspace,
  workspaceRequiredError,
} from "../resources-shared/workspace";
import {
  branchNotFoundError,
  branchValueEmptyError,
  type DomainCommand,
  defaultBranchMissingError,
  deployFailedError,
  domainCommandError,
  domainHostnameInvalidError,
  domainNotFoundError,
  projectNotFoundError,
  runCommandAction,
  serviceSelectionInvalidError,
  serviceTargetRequiredError,
  versionDetachedError,
  versionNotFoundError,
} from "./errors";
import type {
  ServiceBranch,
  ServiceDomainSummary,
  ServiceDomainTarget,
  ServiceListEntry,
  ServiceSummary,
  ServiceVersionSummary,
} from "./results";

/** A hostname's optional root dot, and one DNS label. */
const TRAILING_DOT = /\.$/;
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The subject of every command that acts on one existing service. */
export const servicePositional = positional.optionalString({
  brief:
    "Service id or name, or its address: @shop.api (production) or @pr-42:shop.api (environment pr-42)",
  placeholder: "service",
});

export type ServiceContext = Pick<
  CommandContext,
  | "api"
  | "env"
  | "cwd"
  | "signal"
  | "prompt"
  | "report"
  | "openUrl"
  | "activeCredential"
>;

export interface ResolvedServiceProjectContext {
  workspace: AuthWorkspace;
  project: ProjectSummary;
  branch: ResolvedServiceBranch;
  resolution: ProjectResolution;
}

export interface ResolvedServiceBranch {
  id: string | null;
  name: string;
  role: BranchRole;
  isDefault: boolean;
}

/** The workspace the run is acting as, from the credential the engine
 *  is authenticating with. A workspace with no name shows its id
 *  instead: the id is the only other identifier the user can act on,
 *  and every display of this name needs a non-empty string. A
 *  credential that names no workspace at all cannot scope these
 *  commands, so it is the same failure as having no credential, except
 *  for an environment token, which signing in cannot replace. */
export async function requireWorkspace(
  ctx: ServiceContext,
): Promise<AuthWorkspace> {
  const credential = await ctx.activeCredential();
  if (!credential?.workspaceId) {
    if (credential?.origin.source === "environment") {
      throw await environmentTokenWithoutWorkspace(ctx);
    }
    throw workspaceRequiredError();
  }
  return {
    id: credential.workspaceId,
    name: credential.workspaceName ?? credential.workspaceId,
  };
}

/** What project resolution reads: where the command was invoked, and
 *  the run's abort signal. */
function resolutionContext(ctx: ServiceContext): ProjectResolutionContext {
  return { runtime: { cwd: ctx.cwd, signal: ctx.signal } };
}

export function serviceBranch(branch: ResolvedServiceBranch): ServiceBranch {
  return {
    id: branch.id ?? undefined,
    name: branch.name,
    role: branch.role,
  };
}

export function toBranchRole(name: string): BranchRole {
  return name === "production" || name === "main" ? "production" : "preview";
}

/**
 * The same listing `controllers/project.ts#listRealWorkspaceProjects`
 * performs, on ctx.api — duplicated here so this CLI does not drag
 * the legacy controller import graph (child-process git adapters).
 *
 * No workspace filter, and no workspace parameter that could invite one
 * back: the credential is issued for one workspace and the API answers
 * within it. The filter this function used to carry compared the
 * credential's bare workspace id against the API's `wksp_`-prefixed one
 * and so discarded every project, every time — which made every service
 * command report the pinned project as missing. #144 removed it from
 * the legacy listing this mirrors; the copy here was written from the
 * version that still had it.
 *
 * A refused request is raised, not read as an empty workspace. Without
 * that, a 401, 403 or 500 becomes "no projects", the caller finds the
 * pinned project missing, and the user is told their local binding is
 * stale — sent to re-link a project that was never the problem. That is
 * the same wrong recovery path the missing filter produced.
 */
async function listWorkspaceProjects(
  ctx: ServiceContext,
): Promise<ProjectCandidate[]> {
  const { data, error, response } = await ctx.api.GET("/v1/projects", {
    signal: ctx.signal,
  });
  if (error || !data) {
    throw projectApiError("Failed to list projects", response, error);
  }
  return sortProjects(
    (data.data ?? []).map((project) => ({
      id: project.id,
      name: project.name,
      ...("url" in project && typeof project.url === "string"
        ? { url: project.url }
        : {}),
      ...("defaultRegion" in project &&
      typeof project.defaultRegion === "string"
        ? { defaultRegion: project.defaultRegion }
        : {}),
      slug:
        "slug" in project && typeof project.slug === "string"
          ? project.slug
          : null,
      workspace: {
        id: project.workspace.id,
        name: project.workspace.name,
      },
    })),
  );
}

/** A blank `--branch` names no branch and must never fall through to
 *  the default-branch behavior of omitting the flag. */
function requireBranchFlagValue(branchName: string | undefined): void {
  if (branchName !== undefined && branchName.trim() === "") {
    throw branchValueEmptyError();
  }
}

/** `service create` on a project with no branches makes its first one under this name. */
const FIRST_BRANCH_NAME = "main";

function listedBranch(branch: BranchRecord): ResolvedServiceBranch {
  return {
    id: branch.id,
    name: branch.gitName,
    role: branch.role,
    isDefault: branch.isDefault,
  };
}

function namedBranch(name: string): ResolvedServiceBranch {
  return { id: null, name, role: toBranchRole(name), isDefault: false };
}

/** A Branch named with `--branch`, as the Project lists it. Only
 *  `service create` may name a Branch the Project does not have yet,
 *  because creating the service creates the Branch. */
async function namedBranchOf(
  ctx: ServiceContext,
  project: ProjectSummary,
  name: string,
  acceptsUnlistedBranch: boolean,
): Promise<ResolvedServiceBranch> {
  const branches = await listProjectBranches(ctx.api, {
    projectId: project.id,
    gitName: name,
    signal: ctx.signal,
  });
  const listed = branches.find((branch) => branch.gitName === name);
  if (listed) {
    return listedBranch(listed);
  }
  if (acceptsUnlistedBranch) {
    return namedBranch(name);
  }
  throw branchNotFoundError(project, name);
}

async function defaultBranchOf(
  ctx: ServiceContext,
  project: ProjectSummary,
): Promise<ResolvedServiceBranch> {
  const lookup = await resolveDefaultBranch(ctx.api, {
    projectId: project.id,
    signal: ctx.signal,
  });
  switch (lookup.kind) {
    case "found":
      return { ...lookup.branch, isDefault: true };
    case "no-branches":
      return namedBranch(FIRST_BRANCH_NAME);
    case "no-default":
      throw defaultBranchMissingError(project);
  }
}

/** The Branch a command was pointed at: a `--branch` name to look up, or
 *  one an address already resolved. Neither means the default Branch. */
type BranchTarget =
  | {
      readonly branchName?: string;
      readonly branch?: undefined;
      /** Use a `--branch` the Project does not list as typed, for
       *  `service create`, which creates it. */
      readonly acceptsUnlistedBranch?: boolean;
    }
  | {
      readonly branch: ResolvedServiceBranch;
      readonly branchName?: undefined;
      readonly acceptsUnlistedBranch?: undefined;
    };

export async function resolveServiceProjectContext(
  ctx: ServiceContext,
  explicitProject: string | undefined,
  options: { commandName: string } & BranchTarget,
): Promise<ResolvedServiceProjectContext> {
  requireBranchFlagValue(options.branchName);
  const workspace = await requireWorkspace(ctx);
  // Listed here rather than from inside `resolveProjectTarget`, which
  // runs its body in a Result generator: a throw in the callback comes
  // back as an opaque "generator body threw" instead of the API's own
  // refusal. Fetching first lets that error settle as itself.
  const projects = await listWorkspaceProjects(ctx);
  const resolvedResult = await resolveProjectTarget({
    context: resolutionContext(ctx),
    workspace,
    ...(explicitProject !== undefined ? { explicitProject } : {}),
    listProjects: () => Promise.resolve(projects),
    commandName: options.commandName,
  });
  if (resolvedResult.isErr()) {
    throw projectResolutionErrorToStructured(resolvedResult.error);
  }
  const resolved = resolvedResult.value;
  const branch =
    options.branch ??
    (options.branchName !== undefined
      ? await namedBranchOf(
          ctx,
          resolved.project,
          options.branchName,
          options.acceptsUnlistedBranch === true,
        )
      : await defaultBranchOf(ctx, resolved.project));

  return {
    workspace: resolved.workspace,
    project: resolved.project,
    resolution: resolved.resolution,
    branch,
  };
}

export function serviceProvider(ctx: ServiceContext): AppProvider {
  return createAppProvider(ctx.api);
}

function sortServices(services: AppRecord[]): AppRecord[] {
  return services
    .slice()
    .sort(
      (left, right) =>
        left.name.localeCompare(right.name) || left.id.localeCompare(right.id),
    );
}

function isMissingProjectError(error: unknown): boolean {
  return error instanceof ApiAnswerError && error.status === 404;
}

export async function listServices(
  ctx: ServiceContext,
  provider: AppProvider,
  projectId: string,
  branchName?: string,
): Promise<AppRecord[]> {
  return provider
    .listApps(projectId, {
      ...(branchName !== undefined ? { branchName } : {}),
      signal: ctx.signal,
    })
    .then(sortServices)
    .catch((error) => {
      if (isMissingProjectError(error)) {
        throw projectNotFoundError(projectId);
      }
      throw deployFailedError("Failed to list services", error, [
        runCommandAction("Inspect the project", "project show"),
      ]);
    });
}

/** The service argument, required: service commands never infer,
 *  remember, or prompt for a target. */
export function requireServiceArgument(
  serviceRef: string | undefined,
  commandName: string,
): string {
  const trimmed = serviceRef?.trim();
  if (!trimmed) {
    throw serviceTargetRequiredError(commandName);
  }
  return trimmed;
}

/** Matches the service argument against the branch's services: the
 *  stable platform id is primary, the name is the fallback. An id
 *  match always wins, so a service named like another service's id
 *  cannot shadow it. */
export function matchRequestedService(
  serviceRef: string,
  services: AppRecord[],
  projectId: string,
): AppRecord {
  const matched =
    services.find((service) => service.id === serviceRef) ??
    services.find((service) => service.name === serviceRef);
  if (!matched) {
    throw serviceSelectionInvalidError(serviceRef, projectId);
  }
  return matched;
}

export interface VersionSubject {
  provider: AppProvider;
  service: AppRecord;
  version: DeploymentRecord;
}

/** Resolve a service version by its globally-unique id. The id alone names
 *  the subject — no service, project, or branch parameter is consulted,
 *  the same way `service version show` resolves it. */
export async function resolveVersionSubject(
  ctx: ServiceContext,
  deploymentId: string,
): Promise<VersionSubject> {
  const provider = serviceProvider(ctx);
  const shown = await provider
    .showDeployment(deploymentId, { signal: ctx.signal })
    .catch((error) => {
      throw deployFailedError("Failed to show version", error, []);
    });
  if (!shown) {
    throw versionNotFoundError(deploymentId);
  }
  if (!shown.app) {
    throw versionDetachedError(deploymentId);
  }
  return { provider, service: shown.app, version: shown.deployment };
}

/** The live deployment is the one the service record names as its latest
 *  deployment. Nothing else decides it — local CLI state never does. */
export function resolveCurrentLiveVersionId(
  service: Pick<AppRecord, "liveDeploymentId">,
  deployments: ServiceVersionSummary[],
): string | null {
  if (
    service.liveDeploymentId &&
    deployments.some((deployment) => deployment.id === service.liveDeploymentId)
  ) {
    return service.liveDeploymentId;
  }
  return null;
}

export function applyLiveVersionHint(
  deployments: ServiceVersionSummary[],
  currentLiveDeploymentId: string | null,
): ServiceVersionSummary[] {
  if (!currentLiveDeploymentId) {
    return deployments.map((deployment) => ({
      ...deployment,
      live: deployment.live ?? null,
    }));
  }
  return deployments.map((deployment) => ({
    ...deployment,
    live: deployment.id === currentLiveDeploymentId,
  }));
}

export function sortVersionsNewestFirst(
  deployments: ServiceVersionSummary[],
): ServiceVersionSummary[] {
  return deployments
    .slice()
    .sort(
      (left, right) =>
        right.createdAt.localeCompare(left.createdAt) ||
        right.id.localeCompare(left.id),
    );
}

export function toServiceSummary(
  service: Pick<AppRecord, "id" | "name">,
): ServiceSummary {
  return { id: service.id, name: service.name };
}

/** A service record as the listing and create presenters report it. A
 *  service that names no live deployment has no URL to show: the
 *  endpoint domain it already carries does not resolve until the first
 *  promote. */
export function toServiceListEntry(service: AppRecord): ServiceListEntry {
  return {
    id: service.id,
    name: service.name,
    region: service.region,
    liveVersionId: service.liveDeploymentId,
    liveUrl: service.liveDeploymentId ? service.liveUrl : null,
  };
}

export function toServiceDomainSummary(
  domain: DomainRecord,
): ServiceDomainSummary {
  return {
    id: domain.id,
    hostname: domain.hostname,
    serviceId: domain.appId,
    status: domain.status,
    state: domain.state,
    conditions: domain.conditions,
    firstUnmetCondition: domain.firstUnmetCondition,
    failureReason: domain.failureReason,
    dnsDetail: domain.dnsDetail,
    certExpiresAt: domain.certExpiresAt,
    ownershipExpiresAt: domain.ownershipExpiresAt,
    heldBy: domain.heldBy,
    setupUrl: domain.setupUrl,
    createdAt: domain.createdAt,
    updatedAt: domain.updatedAt,
    dnsRecords: domain.dnsRecords,
  };
}

export function normalizeDomainHostname(
  hostname: string,
  branchName?: string,
): string {
  const normalized = hostname.trim().replace(TRAILING_DOT, "").toLowerCase();
  if (!isValidDomainHostname(normalized)) {
    throw domainHostnameInvalidError(hostname, branchName);
  }
  return normalized;
}

function isValidDomainHostname(hostname: string): boolean {
  if (hostname.length < 1 || hostname.length > 253) {
    return false;
  }
  if (
    hostname.includes("://") ||
    hostname.includes("/") ||
    hostname.includes(":") ||
    hostname.startsWith("*.")
  ) {
    return false;
  }
  const labels = hostname.split(".");
  if (labels.length < 2) {
    return false;
  }
  return labels.every((label) => DNS_LABEL.test(label));
}

export function sameDomainHostname(left: string, right: string): boolean {
  return (
    left.trim().replace(TRAILING_DOT, "").toLowerCase() ===
    right.trim().replace(TRAILING_DOT, "").toLowerCase()
  );
}

/**
 * Every entry the service lists for the hostname. The API accepts one
 * hostname on a service more than once, and the CLI treats those
 * entries as one hostname: this is the only place that finds them.
 */
export async function listDomainEntries(
  provider: AppProvider,
  target: ServiceDomainTarget,
  hostname: string,
  command: DomainCommand,
  signal: AbortSignal,
): Promise<DomainRecord[]> {
  const domains = await provider
    .listDomains(target.service.id, { signal })
    .catch((error) => {
      throw domainCommandError(command, error, hostname, target);
    });
  return domains.filter((domain) =>
    sameDomainHostname(domain.hostname, hostname),
  );
}

/**
 * The entry that says what the hostname does: the one that holds the
 * hostname, which serves it or will, or the oldest while none holds it.
 */
export function representativeDomain(
  entries: readonly DomainRecord[],
): DomainRecord | undefined {
  const oldestFirst = [...entries].sort((left, right) =>
    left.createdAt.localeCompare(right.createdAt),
  );
  return oldestFirst.find((entry) => entry.holdsHostname) ?? oldestFirst[0];
}

export async function resolveDomainByHostname(
  provider: AppProvider,
  target: ServiceDomainTarget,
  hostname: string,
  command: DomainCommand,
  signal: AbortSignal,
): Promise<DomainRecord> {
  const domain = representativeDomain(
    await listDomainEntries(provider, target, hostname, command, signal),
  );
  if (domain === undefined) {
    throw domainNotFoundError(hostname, target);
  }
  return domain;
}

interface ServiceProjectState {
  provider: AppProvider;
  target: ResolvedServiceProjectContext;
  projectId: string;
}

export interface ServiceReadState extends ServiceProjectState {
  service: AppRecord;
  /** Set when the service was named by an address. */
  address: AddressMatch | undefined;
}

/** Project + branch resolution, before the service match. */
async function resolveServiceProjectState(
  ctx: ServiceContext,
  options: {
    projectRef?: string;
    commandName: string;
  } & BranchTarget,
): Promise<ServiceProjectState> {
  const provider = serviceProvider(ctx);
  const { projectRef, ...context } = options;
  const target = await resolveServiceProjectContext(ctx, projectRef, context);
  return { provider, target, projectId: target.project.id };
}

function subjectBranchTarget(subject: ResolvedSubject): BranchTarget {
  if (subject.match !== undefined) {
    return { branch: listedBranch(subject.match.branch) };
  }
  return subject.branch !== undefined ? { branchName: subject.branch } : {};
}

/** The shared read flow for every command that acts on an existing
 *  service: project + branch resolution, service listing, and the
 *  parameter-only service match. A service address stands in for the
 *  service id, `--project` and `--branch` together. */
export async function resolveServiceReadState(
  ctx: ServiceContext,
  options: {
    serviceName?: string;
    projectRef?: string;
    branchName?: string;
    commandName: string;
  },
): Promise<ServiceReadState> {
  const requested = requireServiceArgument(
    options.serviceName,
    options.commandName,
  );
  const subject = await resolveBranchScopedSubject(
    ctx.api,
    "service",
    requested,
    ctx.signal,
    { project: options.projectRef, branch: options.branchName },
  );
  const state = await resolveServiceProjectState(ctx, {
    commandName: options.commandName,
    ...(subject.project !== undefined ? { projectRef: subject.project } : {}),
    ...subjectBranchTarget(subject),
  });
  const services = await listServices(
    ctx,
    state.provider,
    state.projectId,
    state.target.branch.name,
  );
  const service = matchRequestedService(subject.ref, services, state.projectId);
  return { ...state, service, address: subject.match };
}

export function describeServiceBranch(
  branch: Pick<ResolvedServiceBranch, "name" | "isDefault">,
): string {
  return branch.isDefault
    ? `in production (branch ${branch.name})`
    : `on branch ${branch.name}`;
}

export function describeServiceLocation(state: ServiceReadState): string {
  return state.address
    ? describeEnvironment(state.address)
    : describeServiceBranch(state.target.branch);
}

export interface ResolvedServiceDomainTarget {
  provider: AppProvider;
  service: AppRecord;
  branch: ResolvedServiceBranch;
  resultTarget: ServiceDomainTarget;
}

export async function resolveServiceDomainTarget(
  ctx: ServiceContext,
  options: {
    serviceName?: string;
    projectRef?: string;
    branchName?: string;
    commandName: string;
  },
): Promise<ResolvedServiceDomainTarget> {
  const requested = requireServiceArgument(
    options.serviceName,
    options.commandName,
  );

  const { provider, target, projectId } = await resolveServiceProjectState(
    ctx,
    {
      commandName: options.commandName,
      ...(options.projectRef !== undefined
        ? { projectRef: options.projectRef }
        : {}),
      ...(options.branchName !== undefined
        ? { branchName: options.branchName }
        : {}),
    },
  );
  const services = await listServices(
    ctx,
    provider,
    projectId,
    target.branch.name,
  );
  const service = matchRequestedService(requested, services, projectId);

  return {
    provider,
    service,
    branch: target.branch,
    resultTarget: {
      workspace: target.workspace,
      project: target.project,
      branch: {
        ...serviceBranch(target.branch),
      },
      service: toServiceSummary(service),
    },
  };
}
