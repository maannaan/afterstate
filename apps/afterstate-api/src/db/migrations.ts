export const MIGRATIONS = [
  {
    id: "001_init",
    sql: `
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS schema_migrations (
        id TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workflows (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        workflow_type TEXT NOT NULL,
        status TEXT NOT NULL,
        destination TEXT NOT NULL,
        start_date TEXT NOT NULL,
        end_date TEXT NOT NULL,
        currency TEXT NOT NULL,
        budget_minor INTEGER NOT NULL,
        confirmed_total_minor INTEGER NOT NULL,
        version INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS workflows_user_id_idx ON workflows(user_id);
      CREATE INDEX IF NOT EXISTS workflows_status_idx ON workflows(status);

      CREATE TABLE IF NOT EXISTS providers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        origin TEXT NOT NULL,
        manifest_url TEXT NOT NULL,
        network_url TEXT NOT NULL,
        capabilities TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS providers_origin_uidx ON providers(origin);

      CREATE TABLE IF NOT EXISTS commitments (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL REFERENCES workflows(id),
        provider_id TEXT NOT NULL REFERENCES providers(id),
        operation_type TEXT NOT NULL,
        terms TEXT NOT NULL,
        terms_hash TEXT NOT NULL,
        status TEXT NOT NULL,
        accepted_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS commitments_workflow_id_idx ON commitments(workflow_id);
      CREATE INDEX IF NOT EXISTS commitments_provider_id_idx ON commitments(provider_id);

      CREATE TABLE IF NOT EXISTS operations (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL REFERENCES workflows(id),
        commitment_id TEXT NOT NULL REFERENCES commitments(id),
        provider_id TEXT NOT NULL REFERENCES providers(id),
        operation_type TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        provider_operation_id TEXT,
        request_hash TEXT NOT NULL,
        status TEXT NOT NULL,
        retry_count INTEGER NOT NULL,
        version INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS operations_provider_idempotency_uidx
        ON operations(provider_id, idempotency_key);
      CREATE INDEX IF NOT EXISTS operations_workflow_id_idx ON operations(workflow_id);
      CREATE INDEX IF NOT EXISTS operations_status_idx ON operations(status);

      CREATE TABLE IF NOT EXISTS workflow_events (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL REFERENCES workflows(id),
        operation_id TEXT REFERENCES operations(id),
        sequence INTEGER NOT NULL,
        event_type TEXT NOT NULL,
        actor TEXT NOT NULL,
        correlation_id TEXT NOT NULL,
        causation_id TEXT,
        payload TEXT NOT NULL,
        previous_hash TEXT NOT NULL,
        event_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS workflow_events_workflow_sequence_uidx
        ON workflow_events(workflow_id, sequence);
      CREATE INDEX IF NOT EXISTS workflow_events_operation_id_idx ON workflow_events(operation_id);

      CREATE TRIGGER IF NOT EXISTS workflow_events_no_update
      BEFORE UPDATE ON workflow_events
      BEGIN
        SELECT RAISE(ABORT, 'workflow_events are append-only');
      END;

      CREATE TRIGGER IF NOT EXISTS workflow_events_no_delete
      BEFORE DELETE ON workflow_events
      BEGIN
        SELECT RAISE(ABORT, 'workflow_events are append-only');
      END;
    `,
  },
  {
    id: "002_commitments_keys_evidence",
    sql: `
      ALTER TABLE commitments ADD COLUMN currency TEXT;
      ALTER TABLE commitments ADD COLUMN amount_minor INTEGER;
      ALTER TABLE commitments ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

      CREATE TRIGGER IF NOT EXISTS commitments_terms_immutable
      BEFORE UPDATE OF workflow_id, provider_id, operation_type, terms, terms_hash, currency, amount_minor, created_at
      ON commitments
      BEGIN
        SELECT RAISE(ABORT, 'commitment terms are immutable');
      END;

      CREATE TRIGGER IF NOT EXISTS commitments_acceptance_final
      BEFORE UPDATE OF status, accepted_at ON commitments
      WHEN OLD.status <> 'PROPOSED' OR NEW.status <> 'ACCEPTED' OR NEW.accepted_at IS NULL
      BEGIN
        SELECT RAISE(ABORT, 'commitment acceptance is final');
      END;

      CREATE TRIGGER IF NOT EXISTS commitments_no_delete
      BEFORE DELETE ON commitments
      BEGIN
        SELECT RAISE(ABORT, 'commitments cannot be deleted');
      END;

      CREATE TABLE IF NOT EXISTS provider_keys (
        provider_id TEXT NOT NULL REFERENCES providers(id),
        key_id TEXT NOT NULL,
        algorithm TEXT NOT NULL CHECK (algorithm = 'Ed25519'),
        public_key_jwk TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'RETIRED', 'REVOKED')),
        created_at TEXT NOT NULL,
        retired_at TEXT,
        revoked_at TEXT,
        registered_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (provider_id, key_id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS provider_keys_key_id_uidx ON provider_keys(key_id);
      CREATE UNIQUE INDEX IF NOT EXISTS provider_keys_fingerprint_uidx ON provider_keys(fingerprint);

      CREATE TRIGGER IF NOT EXISTS provider_keys_material_immutable
      BEFORE UPDATE OF provider_id, key_id, algorithm, public_key_jwk, fingerprint, created_at, registered_at
      ON provider_keys
      BEGIN
        SELECT RAISE(ABORT, 'provider key material is immutable');
      END;

      CREATE TRIGGER IF NOT EXISTS provider_keys_no_delete
      BEFORE DELETE ON provider_keys
      BEGIN
        SELECT RAISE(ABORT, 'provider keys cannot be deleted; revoke them instead');
      END;

      CREATE TABLE IF NOT EXISTS evidence (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL REFERENCES workflows(id),
        operation_id TEXT NOT NULL REFERENCES operations(id),
        commitment_id TEXT NOT NULL REFERENCES commitments(id),
        provider_id TEXT NOT NULL REFERENCES providers(id),
        evidence_type TEXT NOT NULL,
        provider_reference TEXT,
        receipt_payload TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        signature TEXT,
        key_id TEXT,
        verification_status TEXT NOT NULL CHECK (verification_status IN ('VERIFIED', 'INVALID', 'UNVERIFIED')),
        verification_reasons TEXT NOT NULL,
        rejection_reason TEXT,
        observed_at TEXT,
        received_at TEXT NOT NULL,
        submitted_by TEXT NOT NULL,
        correlation_id TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS evidence_workflow_id_idx ON evidence(workflow_id);
      CREATE INDEX IF NOT EXISTS evidence_operation_id_idx ON evidence(operation_id);
      CREATE INDEX IF NOT EXISTS evidence_payload_hash_idx ON evidence(operation_id, payload_hash);
      CREATE UNIQUE INDEX IF NOT EXISTS evidence_one_verified_receipt_uidx
        ON evidence(operation_id) WHERE verification_status = 'VERIFIED';

      CREATE TRIGGER IF NOT EXISTS evidence_no_update
      BEFORE UPDATE ON evidence
      BEGIN
        SELECT RAISE(ABORT, 'evidence is append-only');
      END;

      CREATE TRIGGER IF NOT EXISTS evidence_no_delete
      BEFORE DELETE ON evidence
      BEGIN
        SELECT RAISE(ABORT, 'evidence is append-only');
      END;
    `,
  },
  {
    id: "003_recovery",
    sql: `
      DROP INDEX IF EXISTS evidence_one_verified_receipt_uidx;
      CREATE UNIQUE INDEX evidence_one_verified_receipt_uidx
        ON evidence(operation_id)
        WHERE verification_status = 'VERIFIED' AND evidence_type = 'PROVIDER_RECEIPT';

      CREATE TABLE IF NOT EXISTS recovery_proposals (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL REFERENCES workflows(id),
        operation_id TEXT NOT NULL REFERENCES operations(id),
        proposal_type TEXT NOT NULL CHECK (proposal_type IN ('RECONCILE', 'REPLACE', 'CANCEL', 'WAIT', 'MANUAL_REVIEW')),
        reason TEXT NOT NULL,
        evidence_ids TEXT NOT NULL,
        action TEXT NOT NULL,
        estimated_cost_minor INTEGER,
        estimated_refund_minor INTEGER,
        risk_level TEXT NOT NULL CHECK (risk_level IN ('LOW', 'MEDIUM', 'HIGH')),
        requires_approval INTEGER NOT NULL,
        operation_version INTEGER NOT NULL,
        proposal_hash TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('PROPOSED', 'APPROVED', 'REJECTED', 'EXECUTED', 'STALE')),
        version INTEGER NOT NULL,
        result_operation_id TEXT REFERENCES operations(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS recovery_proposals_operation_idx ON recovery_proposals(operation_id);
      CREATE UNIQUE INDEX IF NOT EXISTS recovery_proposals_hash_uidx ON recovery_proposals(operation_id, proposal_hash);

      CREATE TRIGGER IF NOT EXISTS recovery_proposals_content_immutable
      BEFORE UPDATE OF workflow_id, operation_id, proposal_type, reason, evidence_ids, action,
        estimated_cost_minor, estimated_refund_minor, risk_level, requires_approval,
        operation_version, proposal_hash, created_at
      ON recovery_proposals
      BEGIN
        SELECT RAISE(ABORT, 'recovery proposal content is immutable');
      END;

      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL REFERENCES workflows(id),
        operation_id TEXT NOT NULL REFERENCES operations(id),
        proposal_id TEXT NOT NULL REFERENCES recovery_proposals(id),
        user_id TEXT NOT NULL,
        decision TEXT NOT NULL CHECK (decision IN ('APPROVED', 'REJECTED')),
        reviewed_payload_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS approvals_proposal_uidx ON approvals(proposal_id);
      CREATE TRIGGER IF NOT EXISTS approvals_no_update BEFORE UPDATE ON approvals
      BEGIN SELECT RAISE(ABORT, 'approvals are append-only'); END;
      CREATE TRIGGER IF NOT EXISTS approvals_no_delete BEFORE DELETE ON approvals
      BEGIN SELECT RAISE(ABORT, 'approvals are append-only'); END;

      CREATE TABLE IF NOT EXISTS reconciliation_attempts (
        id TEXT PRIMARY KEY,
        operation_id TEXT NOT NULL REFERENCES operations(id),
        nonce TEXT NOT NULL UNIQUE,
        decision TEXT,
        reasons TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS reconciliation_attempts_operation_idx ON reconciliation_attempts(operation_id, started_at);
    `,
  },
  {
    id: "004_workflow_access",
    sql: `
      CREATE TABLE IF NOT EXISTS workflow_access (
        workflow_id TEXT PRIMARY KEY REFERENCES workflows(id),
        token_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `,
  },
] as const;
