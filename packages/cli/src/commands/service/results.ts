import type { AuthWorkspace } from "../../types/auth";
import type { BranchRole } from "../../types/branch";
import type { ProjectRef, ProjectSummary } from "../../types/project";

/** The branch a service command acted on: `id` when the branch exists,
 *  and its role. */
export interface ServiceBranch {
  id?: string;
  name: string;
  role: BranchRole;
}

export interface ServiceSummary {
  id: string;
  name: string;
}

export interface ServiceVersionSummary {
  id: string;
  status: string;
  url: string | null;
  createdAt: string;
  live: boolean | null;
}

/** A service as `service list` and `service create` report it. `liveUrl`
 *  is null until a version is promoted: the endpoint domain a service
 *  carries before that does not resolve. */
export interface ServiceListEntry {
  id: string;
  name: string;
  region: string | null;
  liveVersionId: string | null;
  liveUrl: string | null;
}

export interface ServiceListResult {
  project: ProjectRef;
  branch: ServiceBranch;
  services: ServiceListEntry[];
}

export interface ServiceCreateResult {
  project: ProjectRef;
  branch: ServiceBranch;
  service: ServiceListEntry;
  /** True when a service of that name already existed on the branch and
   *  this run returned it instead of creating a second one. */
  existing: boolean;
}

export interface ServiceShowResult {
  project: ProjectRef;
  service: ServiceSummary;
  liveVersion: ServiceVersionSummary | null;
  liveUrl: string | null;
  recentVersions: ServiceVersionSummary[];
}

export interface ServiceVersionListResult {
  project: ProjectRef;
  service: ServiceSummary;
  versions: ServiceVersionSummary[];
}

export interface ServiceVersionShowResult {
  service: ServiceSummary | null;
  version: ServiceVersionSummary;
}

export interface ServiceOpenResult {
  project: ProjectRef;
  service: ServiceSummary;
  url: string;
  opened: boolean;
}

/** Targeted by version id alone, so no project is resolved. */
export interface ServicePromoteResult {
  service: ServiceSummary;
  version: ServiceVersionSummary;
  /** The address the service now serves on, when known. */
  liveUrl?: string;
  /** False when the version was already live, and nothing ran. */
  changed: boolean;
}

export interface ServiceRollbackResult {
  project: ProjectRef;
  branch: ServiceBranch;
  service: ServiceSummary;
  version: ServiceVersionSummary;
  previousLiveVersionId: string | null;
  /** The address the service now serves on, when known. */
  liveUrl?: string;
  /** False when the version was already live, and nothing ran. */
  changed: boolean;
}

/** What `service version start` and `stop` report. `alreadyInState`
 *  is true when the version already had the status the command asks
 *  for, so the run made no call. */
export interface ServiceVersionRunStateResult {
  service: ServiceSummary;
  version: ServiceVersionSummary;
  alreadyInState: boolean;
}

export interface ServiceVersionDeleteResult {
  service: ServiceSummary;
  versionId: string;
  deleted: true;
}

export interface ServiceDeleteResult {
  project: ProjectRef;
  branch: ServiceBranch;
  service: ServiceSummary;
  deleted: true;
  /** How many versions the deletion removed with the service. */
  versionsDeleted: number;
}

/** Whether the hostname has gone live. `state` says what it does now. */
export type ServiceDomainStatus = "pending" | "active";

/** What the hostname is doing now. `active` means it serves the service. */
export type ServiceDomainState =
  | "no_domain_ownership"
  | "not_verified"
  | "no_service"
  | "no_live_deployment"
  | "update_failed"
  | "in_use_elsewhere"
  | "waiting_for_dns"
  | "provisioning_certificate"
  | "certificate_failed"
  | "updating"
  | "active";

export type ServiceDomainCondition =
  | "ownershipVerified"
  | "servicePresent"
  | "liveDeployment"
  | "dnsPointsAtSwitchboard"
  | "customDomainBound"
  | "certificateActive";

/** A DNS record still to publish, and the condition it satisfies. */
export interface ServiceDomainDnsRecord {
  condition: "ownershipVerified" | "dnsPointsAtSwitchboard";
  type: "TXT" | "CNAME";
  name: string;
  value: string;
  ttl: number;
}

export interface ServiceDomainSummary {
  id: string;
  hostname: string;
  serviceId: string | null;
  status: ServiceDomainStatus;
  state: ServiceDomainState;
  conditions: Record<ServiceDomainCondition, "met" | "unmet" | "unknown">;
  firstUnmetCondition: ServiceDomainCondition | null;
  failureReason: string | null;
  dnsDetail: string | null;
  certExpiresAt: string | null;
  ownershipExpiresAt: string | null;
  heldBy: {
    workspaceId: string | null;
    projectId: string | null;
    serviceId: string | null;
    message: string | null;
  } | null;
  setupUrl: string | null;
  createdAt: string;
  updatedAt: string;
  dnsRecords: ServiceDomainDnsRecord[];
}

export interface ServiceDomainTarget {
  workspace: AuthWorkspace;
  project: ProjectSummary;
  branch: {
    name: string;
    /** Left out when the branch does not exist yet. */
    id?: string;
    role: BranchRole;
  };
  service: ServiceSummary;
}

export interface ServiceDomainAddResult extends ServiceDomainTarget {
  domain: ServiceDomainSummary;
  existing: boolean;
}

export interface ServiceDomainShowResult extends ServiceDomainTarget {
  domain: ServiceDomainSummary;
}

export interface ServiceDomainDeleteResult extends ServiceDomainTarget {
  hostname: string;
  deleted: true;
}

export interface ServiceDomainRetryResult extends ServiceDomainTarget {
  domain: ServiceDomainSummary;
}

export interface ServiceDomainWaitResult extends ServiceDomainTarget {
  domain: { id: string; hostname: string; status: ServiceDomainStatus };
  liveUrl: string;
  /** How long the command waited, in milliseconds. */
  waitedMs: number;
}
