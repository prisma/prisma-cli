import { defineCommand } from "@prisma/cli-engine";
import { ok } from "@prisma/cli-engine/protocol";
import { outputSchemaFor } from "../../result-schemas";
import { domainTargetArgs } from "./domain-shared";
import { domainCommandError } from "./errors";
import { domainShowPresentations } from "./presentation";
import type { ServiceDomainShowResult } from "./results";
import {
  normalizeDomainHostname,
  resolveDomainByHostname,
  resolveServiceDomainTarget,
  toServiceDomainSummary,
} from "./target";

export const serviceDomainShowCommand = defineCommand({
  maturity: "preview",
  outputSchema: outputSchemaFor("service domain show"),
  help: {
    summary: "Show custom domain status and certificate details",
    description:
      "Reports what the hostname does now: its state, what it still waits on, and the DNS records still to publish. The state 'active' means it serves the service. Check here first when a domain is not serving.",
    examples: ["service domain show shop.acme.com --service my-service"],
  },
  args: domainTargetArgs(),
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const hostname = normalizeDomainHostname(
      args.positionals.hostname,
      args.flags.branch,
    );
    const target = await resolveServiceDomainTarget(ctx, {
      serviceName: args.flags.service,
      projectRef: args.flags.project,
      branchName: args.flags.branch,
      commandName: `service domain show ${hostname}`,
    });
    const domain = await resolveDomainByHostname(
      target.provider,
      target.resultTarget,
      hostname,
      "show",
      ctx.signal,
    );
    const detail = await target.provider
      .showDomain(domain.id, { signal: ctx.signal })
      .catch((error) => {
        throw domainCommandError("show", error, hostname, target.resultTarget);
      });

    const result: ServiceDomainShowResult = {
      ...target.resultTarget,
      domain: toServiceDomainSummary(detail),
    };
    return ok(ctx.present({ data: result }, domainShowPresentations(result)));
  },
});
