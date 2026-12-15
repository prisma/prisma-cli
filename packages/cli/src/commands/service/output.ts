/**
 * What the `service` commands print under `--json`. The commands work
 * with the results in results.ts; these are the shapes a script reads,
 * named as docs/reference/output-names.md lists them, with an absent
 * value left out.
 */
import type {
  ServiceCreateResult,
  ServiceDeleteResult,
  ServiceDomainAddResult,
  ServiceDomainDeleteResult,
  ServiceDomainRetryResult,
  ServiceDomainShowResult,
  ServiceDomainSummary,
  ServiceDomainTarget,
  ServiceDomainWaitResult,
  ServiceListEntry,
  ServiceListResult,
  ServiceOpenResult,
  ServicePromoteResult,
  ServiceRollbackResult,
  ServiceShowResult,
  ServiceSummary,
  ServiceVersionDeleteResult,
  ServiceVersionListResult,
  ServiceVersionRunStateResult,
  ServiceVersionShowResult,
  ServiceVersionSummary,
} from "./results";

function present<T>(value: T | null | undefined): T | undefined {
  return value ?? undefined;
}

export interface BranchRef {
  name: string;
}

/** A branch named with its role, as `branch list` reports it. */
export interface BranchWithRole {
  name: string;
  /** `production` or `preview`. */
  role: string;
}

export interface VersionOutput {
  id: string;
  /** The Management API's status of the version, such as `running` or
   *  `stopped`. The API owns the set: a reader must expect new values. */
  status: string;
  /** The version's own address. */
  url?: string;
  createdAt: string;
  /** Whether it is the live version; left out when that is not known. */
  live?: boolean;
}

export interface ServiceListItem {
  id: string;
  name: string;
  region?: string;
  /** Left out until a version is promoted. */
  liveVersion?: { id: string };
  /** Left out until a version is promoted. */
  liveUrl?: string;
}

export interface DomainOutput {
  id: string;
  hostname: string;
  /** The service the hostname belongs to. */
  service?: { id: string };
  /** `pending` or `active`. The Management API owns the set. */
  status: string;
  /** What the hostname is doing now, such as `waiting_for_dns` or
   *  `active`. The Management API owns the set: a reader must expect new
   *  values. */
  state: string;
  /** Each condition, `met`, `unmet` or `unknown`, by name. The
   *  Management API owns both sets. */
  conditions: Record<string, string>;
  firstUnmetCondition?: string;
  /** The platform's explanation of a failure, for people. Not promised. */
  failureReason?: string;
  /** The platform's description of the DNS state, for people. Not
   *  promised. */
  dnsDetail?: string;
  certExpiresAt?: string;
  ownershipExpiresAt?: string;
  /** Who holds the hostname when another service has it. */
  heldBy?: {
    workspace?: { id: string };
    project?: { id: string };
    service?: { id: string };
    /** The platform's explanation, for people. Not promised. */
    message?: string;
  };
  setupUrl?: string;
  createdAt: string;
  updatedAt: string;
  dnsRecords: ServiceDomainSummary["dnsRecords"];
}

export function versionOutput(version: ServiceVersionSummary): VersionOutput {
  return {
    id: version.id,
    status: version.status,
    url: present(version.url),
    createdAt: version.createdAt,
    live: present(version.live),
  };
}

function serviceListItem(service: ServiceListEntry): ServiceListItem {
  return {
    id: service.id,
    name: service.name,
    region: present(service.region),
    liveVersion:
      service.liveVersionId === null
        ? undefined
        : { id: service.liveVersionId },
    liveUrl: present(service.liveUrl),
  };
}

function domainOutput(domain: ServiceDomainSummary): DomainOutput {
  return {
    id: domain.id,
    hostname: domain.hostname,
    service: domain.serviceId === null ? undefined : { id: domain.serviceId },
    status: domain.status,
    state: domain.state,
    conditions: domain.conditions,
    firstUnmetCondition: present(domain.firstUnmetCondition),
    failureReason: present(domain.failureReason),
    dnsDetail: present(domain.dnsDetail),
    certExpiresAt: present(domain.certExpiresAt),
    ownershipExpiresAt: present(domain.ownershipExpiresAt),
    heldBy:
      domain.heldBy === null
        ? undefined
        : {
            workspace: ref(domain.heldBy.workspaceId),
            project: ref(domain.heldBy.projectId),
            service: ref(domain.heldBy.serviceId),
            message: present(domain.heldBy.message),
          },
    setupUrl: present(domain.setupUrl),
    createdAt: domain.createdAt,
    updatedAt: domain.updatedAt,
    dnsRecords: domain.dnsRecords,
  };
}

function ref(id: string | null): { id: string } | undefined {
  return id === null ? undefined : { id };
}

function domainTarget(target: ServiceDomainTarget) {
  return {
    workspace: target.workspace,
    project: { id: target.project.id, name: target.project.name },
    branch: { name: target.branch.name, role: target.branch.kind },
    service: target.service,
  };
}

export function serializeServiceList(result: ServiceListResult) {
  return {
    context: {
      project: result.project,
      branch: { name: result.branch } satisfies BranchRef,
    },
    items: result.services.map(serviceListItem),
    count: result.services.length,
  };
}

export function serializeServiceCreate(result: ServiceCreateResult) {
  return {
    project: result.project,
    branch: { name: result.branch } satisfies BranchRef,
    service: serviceListItem(result.service),
    /** False when a service of that name already existed on the branch
     *  and this run returned it. */
    changed: !result.existing,
  };
}

export function serializeServiceShow(result: ServiceShowResult) {
  return {
    project: result.project,
    service: result.service,
    liveVersion:
      result.liveVersion === null
        ? undefined
        : versionOutput(result.liveVersion),
    liveUrl: present(result.liveUrl),
    recentVersions: result.recentVersions.map(versionOutput),
  };
}

export function serializeServiceOpen(result: ServiceOpenResult) {
  return {
    project: result.project,
    service: result.service,
    liveUrl: result.url,
    opened: result.opened,
  };
}

export function serializeVersionList(result: ServiceVersionListResult) {
  return {
    context: { project: result.project, service: result.service },
    items: result.versions.map(versionOutput),
    count: result.versions.length,
  };
}

export function serializeVersionShow(result: ServiceVersionShowResult) {
  return {
    service: present<ServiceSummary>(result.service),
    version: versionOutput(result.version),
  };
}

export function serializePromote(result: ServicePromoteResult) {
  return {
    service: result.service,
    version: versionOutput(result.version),
    liveUrl: result.liveUrl,
  };
}

export function serializeRollback(result: ServiceRollbackResult) {
  return {
    project: result.project,
    branch: { name: result.branch } satisfies BranchRef,
    service: result.service,
    version: versionOutput(result.version),
    previousLiveVersion: ref(result.previousLiveVersionId),
    liveUrl: result.liveUrl,
  };
}

export function serializeRunState(result: ServiceVersionRunStateResult) {
  return {
    service: result.service,
    version: versionOutput(result.version),
    /** False when the version already had the status asked for. */
    changed: !result.alreadyInState,
  };
}

export function serializeVersionDelete(result: ServiceVersionDeleteResult) {
  return {
    service: result.service,
    version: { id: result.versionId },
    deleted: result.deleted,
  };
}

export function serializeServiceDelete(result: ServiceDeleteResult) {
  return {
    project: result.project,
    branch: { name: result.branch } satisfies BranchRef,
    service: result.service,
    deleted: result.deleted,
    versionsDeleted: result.versionsDeleted,
  };
}

export function serializeDomainAdd(result: ServiceDomainAddResult) {
  return {
    ...domainTarget(result),
    domain: domainOutput(result.domain),
    /** False when the hostname was already on the service. */
    changed: !result.existing,
  };
}

export function serializeDomainShow(
  result: ServiceDomainShowResult | ServiceDomainRetryResult,
) {
  return { ...domainTarget(result), domain: domainOutput(result.domain) };
}

export function serializeDomainDelete(result: ServiceDomainDeleteResult) {
  return {
    ...domainTarget(result),
    hostname: result.hostname,
    deleted: result.deleted,
  };
}

export function serializeDomainWait(result: ServiceDomainWaitResult) {
  return {
    ...domainTarget(result),
    domain: result.domain,
    liveUrl: result.liveUrl,
    waitedMs: result.waitedMs,
  };
}
