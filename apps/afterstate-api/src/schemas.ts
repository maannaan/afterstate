import { z } from "zod";

export {
  acceptCommitmentSchema,
  createCommitmentSchema,
  createOperationSchema,
  createProviderSchema,
  createWorkflowSchema,
  decideProposalSchema,
  executeProposalSchema,
  expireStaleSchema,
  idParamSchema,
  outcomeSchema,
  providerKeyParamSchema,
  reconcileSchema,
  registerProviderKeySchema,
  submitEvidenceSchema,
  transitionOperationSchema,
  updateProviderKeyStatusSchema,
} from "@afterstate/sdk";

export const demoFaultSchema = z
  .object({
    fault: z.enum(["DROP_REQUEST", "DROP_RESPONSE", "REJECT_NEXT", "STATUS_UNAVAILABLE", "CONTRADICTORY_STATUS", "INVALID_SIGNATURE", "MISMATCHED_AMOUNT", "CLEAR"]),
  })
  .strict();
