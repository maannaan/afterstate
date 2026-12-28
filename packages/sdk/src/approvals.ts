import { hashCanonical } from "./vendor/index.js";
import { AfterstateError } from "./errors.js";
import { segment, type ApiTransport } from "./http.js";
import { decideProposalSchema, executeProposalSchema, parse } from "./schemas.js";
import type { ExecutedProposal, RecoveryProposal } from "./types.js";

/** Recomputes the hash that binds an approval to exactly what was reviewed. */
export function proposalHashOf(proposal: RecoveryProposal): string {
  return hashCanonical({
    operationId: proposal.operationId,
    operationVersion: proposal.operationVersion,
    evidenceIds: proposal.evidenceIds,
    type: proposal.type,
    reason: proposal.reason,
    action: proposal.action,
    estimatedCostMinor: proposal.estimatedCostMinor,
    estimatedRefundMinor: proposal.estimatedRefundMinor,
    riskLevel: proposal.riskLevel,
    requiresApproval: proposal.requiresApproval,
  });
}

export function verifyProposalHash(proposal: RecoveryProposal): boolean {
  try {
    return proposalHashOf(proposal) === proposal.proposalHash;
  } catch {
    return false;
  }
}

export class Approvals {
  constructor(private readonly api: ApiTransport) {}

  async propose(operationId: string): Promise<RecoveryProposal[]> {
    return (await this.api.call<RecoveryProposal[]>("POST", `/operations/${segment(operationId)}/recovery-proposals`)).map(checked);
  }

  async list(operationId: string): Promise<RecoveryProposal[]> {
    return (await this.api.call<RecoveryProposal[]>("GET", `/operations/${segment(operationId)}/recovery-proposals`)).map(checked);
  }

  /** Approves the exact proposal the user reviewed. */
  approve(proposal: RecoveryProposal, userId: string): Promise<RecoveryProposal> {
    return this.decide(proposal, userId, "approve");
  }

  reject(proposal: RecoveryProposal, userId: string): Promise<RecoveryProposal> {
    return this.decide(proposal, userId, "reject");
  }

  /** Turns an approved proposal into a new AUTHORIZED operation. The provider write is still yours to send. */
  async execute(proposal: RecoveryProposal): Promise<ExecutedProposal> {
    checked(proposal);
    const body = parse(executeProposalSchema, { proposalHash: proposal.proposalHash, expectedVersion: proposal.version });
    return this.api.call("POST", `/recovery-proposals/${segment(proposal.id)}/execute`, body);
  }

  private async decide(proposal: RecoveryProposal, userId: string, verb: "approve" | "reject"): Promise<RecoveryProposal> {
    checked(proposal);
    const body = parse(decideProposalSchema, { userId, proposalHash: proposal.proposalHash, expectedVersion: proposal.version });
    return this.api.call("POST", `/recovery-proposals/${segment(proposal.id)}/${verb}`, body);
  }
}

function checked(proposal: RecoveryProposal): RecoveryProposal {
  if (!verifyProposalHash(proposal)) {
    throw new AfterstateError("PROPOSAL_HASH_MISMATCH", `Proposal ${proposal.id} does not match its hash.`);
  }
  return proposal;
}
