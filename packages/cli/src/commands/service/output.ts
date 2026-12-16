/**
 * What the `service` commands print under `--json`. The commands work
 * with the results in results.ts; these are the shapes a script reads,
 * named as docs/reference/output-names.md lists them, with an absent
 * value left out.
 */
import type { ProjectRef } from "../../types/project";
import type {
  ServiceBranch,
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
  dnsRecords: DnsRecordOutput[];
}

/** A DNS record still to publish. */
export interface DnsRecordOutput {
  /** The condition it satisfies. Known values: ownershipVerified,
   *  dnsPointsAtSwitchboard. The Management API owns the set. */
  condition: string;
  /** Known values: TXT, CNAME. The Management API owns the set. */
  type: string;
  name: string;
  value: string;
  ttl: number;
}

/** The target every `service domain` command names: where the hostname
 *  is, up to the workspace. */
export interface DomainTargetJson {
  workspace: { id: string; name: string };
  project: ProjectRef;
  branch: ServiceBranch;
  service: ServiceSummary;
}

export interface ServiceListJson {
  context: { project: ProjectRef; branch: ServiceBranch };
  items: ServiceListItem[];
  count: number;
}

export interface ServiceCreateJson {
  project: ProjectRef;
  branch: ServiceBranch;
  service: ServiceListItem;
  /** False when a service of that name already existed on the branch and
   *  this run returned it. */
  changed: boolean;
}

export interface ServiceShowJson {
  project: ProjectRef;
  service: ServiceSummary;
  /** Left out until a version is promoted. */
  liveVersion?: VersionOutput;
  /** Left out until a version is promoted. */
  liveUrl?: string;
  /** The service's newest versions. */
  recentVersions: VersionOutput[];
}

export interface ServiceOpenJson {
  project: ProjectRef;
  service: ServiceSummary;
  liveUrl: string;
  /** Whether the command opened the address in a browser. */
  opened: boolean;
}

export interface VersionListJson {
  context: { project: ProjectRef; service: ServiceSummary };
  items: VersionOutput[];
  count: number;
}

export interface VersionShowJson {
  /** Left out when the version's service was not found. */
  service?: ServiceSummary;
  version: VersionOutput;
}

export interface VersionPromoteJson {
  service: ServiceSummary;
  version: VersionOutput;
  /** The address the service now serves on, when known. */
  liveUrl?: string;
  /** False when the version was already live, and nothing ran. */
  changed: boolean;
}

export interface VersionRollbackJson {
  project: ProjectRef;
  branch: ServiceBranch;
  service: ServiceSummary;
  version: VersionOutput;
  /** The version the rollback replaced, when one was live. */
  previousLiveVersion?: { id: string };
  /** The address the service now serves on, when known. */
  liveUrl?: string;
  /** False when the version was already live, and nothing ran. */
  changed: boolean;
}

/** `service version start` and `stop`. */
export interface VersionRunStateJson {
  service: ServiceSummary;
  version: VersionOutput;
  /** False when the version already had the status asked for. */
  changed: boolean;
}

export interface VersionDeleteJson {
  service: ServiceSummary;
  version: { id: string };
}

export interface ServiceDeleteJson {
  project: ProjectRef;
  branch: ServiceBranch;
  service: ServiceSummary;
  /** How many versions the deletion removed with the service. */
  versionsDeleted: number;
}

export interface DomainAddJson extends DomainTargetJson {
  domain: DomainOutput;
  /** False when the hostname was already on the service. */
  changed: boolean;
}

/** `service domain show` and `retry`. */
export interface DomainShowJson extends DomainTargetJson {
  domain: DomainOutput;
}

export interface DomainDeleteJson extends DomainTargetJson {
  domain: { hostname: string };
}

export interface DomainWaitJson extends DomainTargetJson {
  domain: {
    id: string;
    hostname: string;
    /** `active` once waiting ends. The Management API owns the set. */
    status: string;
  };
  liveUrl: string;
  /** How long the command waited, in milliseconds. */
  waitedMs: number;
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

function domainTarget(target: ServiceDomainTarget): DomainTargetJson {
  return {
    workspace: target.workspace,
    project: { id: target.project.id, name: target.project.name },
    branch: target.branch,
    service: target.service,
  };
}

export function serializeServiceList(
  result: ServiceListResult,
): ServiceListJson {
  return {
    context: {
      project: result.project,
      branch: result.branch,
    },
    items: result.services.map(serviceListItem),
    count: result.services.length,
  };
}

export function serializeServiceCreate(
  result: ServiceCreateResult,
): ServiceCreateJson {
  return {
    project: result.project,
    branch: result.branch,
    service: serviceListItem(result.service),
    changed: !result.existing,
  };
}

export function serializeServiceShow(
  result: ServiceShowResult,
): ServiceShowJson {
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

export function serializeServiceOpen(
  result: ServiceOpenResult,
): ServiceOpenJson {
  return {
    project: result.project,
    service: result.service,
    liveUrl: result.url,
    opened: result.opened,
  };
}

export function serializeVersionList(
  result: ServiceVersionListResult,
): VersionListJson {
  return {
    context: { project: result.project, service: result.service },
    items: result.versions.map(versionOutput),
    count: result.versions.length,
  };
}

export function serializeVersionShow(
  result: ServiceVersionShowResult,
): VersionShowJson {
  return {
    service: present<ServiceSummary>(result.service),
    version: versionOutput(result.version),
  };
}

export function serializePromote(
  result: ServicePromoteResult,
): VersionPromoteJson {
  return {
    service: result.service,
    version: versionOutput(result.version),
    liveUrl: result.liveUrl,
    changed: result.changed,
  };
}

export function serializeRollback(
  result: ServiceRollbackResult,
): VersionRollbackJson {
  return {
    project: result.project,
    branch: result.branch,
    service: result.service,
    version: versionOutput(result.version),
    previousLiveVersion: ref(result.previousLiveVersionId),
    liveUrl: result.liveUrl,
    changed: result.changed,
  };
}

export function serializeRunState(
  result: ServiceVersionRunStateResult,
): VersionRunStateJson {
  return {
    service: result.service,
    version: versionOutput(result.version),
    changed: !result.alreadyInState,
  };
}

export function serializeVersionDelete(
  result: ServiceVersionDeleteResult,
): VersionDeleteJson {
  return {
    service: result.service,
    version: { id: result.versionId },
  };
}

export function serializeServiceDelete(
  result: ServiceDeleteResult,
): ServiceDeleteJson {
  return {
    project: result.project,
    branch: result.branch,
    service: result.service,
    versionsDeleted: result.versionsDeleted,
  };
}

export function serializeDomainAdd(
  result: ServiceDomainAddResult,
): DomainAddJson {
  return {
    ...domainTarget(result),
    domain: domainOutput(result.domain),
    changed: !result.existing,
  };
}

export function serializeDomainShow(
  result: ServiceDomainShowResult | ServiceDomainRetryResult,
): DomainShowJson {
  return { ...domainTarget(result), domain: domainOutput(result.domain) };
}

export function serializeDomainDelete(
  result: ServiceDomainDeleteResult,
): DomainDeleteJson {
  return {
    ...domainTarget(result),
    domain: { hostname: result.hostname },
  };
}

export function serializeDomainWait(
  result: ServiceDomainWaitResult,
): DomainWaitJson {
  return {
    ...domainTarget(result),
    domain: result.domain,
    liveUrl: result.liveUrl,
    waitedMs: result.waitedMs,
  };
}
