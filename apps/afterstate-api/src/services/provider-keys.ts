import type Database from "better-sqlite3";
import {
  keyIdFor,
  publicKeyFingerprint,
  publicKeyFromJwk,
  type PublicKeyJwk,
  type ResolvedKey,
} from "@afterstate/evidence";
import { AppError, conflict, notFound } from "../errors.js";
import { nowIso } from "../hash.js";

export type ProviderKeyStatus = "ACTIVE" | "RETIRED" | "REVOKED";

export type ProviderKeyRecord = {
  providerId: string;
  keyId: string;
  algorithm: "Ed25519";
  publicKeyJwk: PublicKeyJwk;
  fingerprint: string;
  status: ProviderKeyStatus;
  createdAt: string;
  retiredAt: string | null;
  revokedAt: string | null;
  registeredAt: string;
  updatedAt: string;
};

export type RegisterProviderKeyInput = {
  providerId: string;
  keyId: string;
  algorithm: "Ed25519";
  publicKeyJwk: Record<string, unknown>;
  status?: "ACTIVE" | "RETIRED";
  createdAt?: string;
  retiredAt?: string | null;
};

type ProviderKeyRow = {
  provider_id: string;
  key_id: string;
  algorithm: "Ed25519";
  public_key_jwk: string;
  fingerprint: string;
  status: ProviderKeyStatus;
  created_at: string;
  retired_at: string | null;
  revoked_at: string | null;
  registered_at: string;
  updated_at: string;
};

/**
 * Public-key registry. Only Ed25519 public keys are stored; anything carrying
 * private material is refused. Each key id is derived from the key's
 * fingerprint and bound to exactly one provider, so a key id cannot be
 * re-pointed at different key material.
 */
export class ProviderKeyService {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly lookups: { requireProvider(id: string): { id: string } },
  ) {}

  register(input: RegisterProviderKeyInput): { key: ProviderKeyRecord; duplicate: boolean } {
    return this.sqlite.transaction(() => {
      this.lookups.requireProvider(input.providerId);
      if (Object.prototype.hasOwnProperty.call(input.publicKeyJwk, "d")) {
        throw new AppError(400, "PRIVATE_KEY_REJECTED", "Private key material must never be sent to AFTERSTATE.");
      }
      try {
        publicKeyFromJwk(input.publicKeyJwk);
      } catch (error) {
        throw new AppError(400, "INVALID_PUBLIC_KEY", error instanceof Error ? error.message : "Invalid public key.");
      }
      const jwk: PublicKeyJwk = { kty: "OKP", crv: "Ed25519", x: String(input.publicKeyJwk.x) };
      const expectedKeyId = keyIdFor(input.providerId, jwk);
      if (input.keyId !== expectedKeyId) {
        throw new AppError(400, "KEY_ID_MISMATCH", "keyId must be derived from the provider id and key fingerprint.", {
          expectedKeyId,
        });
      }
      const fingerprint = publicKeyFingerprint(jwk);
      const existing = this.get(input.providerId, input.keyId);
      if (existing) {
        if (existing.fingerprint !== fingerprint) {
          throw conflict("KEY_ID_CONFLICT", "This key id is already registered with different key material.");
        }
        return { key: existing, duplicate: true };
      }
      const other = this.sqlite
        .prepare("SELECT provider_id, key_id FROM provider_keys WHERE fingerprint = ? OR key_id = ?")
        .get(fingerprint, input.keyId) as { provider_id: string; key_id: string } | undefined;
      if (other) {
        throw conflict("KEY_ALREADY_REGISTERED", "This public key is already registered to another provider.");
      }
      const timestamp = nowIso();
      const status = input.status ?? "ACTIVE";
      const record: ProviderKeyRecord = {
        providerId: input.providerId,
        keyId: input.keyId,
        algorithm: "Ed25519",
        publicKeyJwk: jwk,
        fingerprint,
        status,
        createdAt: input.createdAt ?? timestamp,
        retiredAt: status === "RETIRED" ? (input.retiredAt ?? timestamp) : null,
        revokedAt: null,
        registeredAt: timestamp,
        updatedAt: timestamp,
      };
      this.sqlite
        .prepare(
          `INSERT INTO provider_keys (
            provider_id, key_id, algorithm, public_key_jwk, fingerprint, status,
            created_at, retired_at, revoked_at, registered_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          record.providerId,
          record.keyId,
          record.algorithm,
          JSON.stringify(record.publicKeyJwk),
          record.fingerprint,
          record.status,
          record.createdAt,
          record.retiredAt,
          record.revokedAt,
          record.registeredAt,
          record.updatedAt,
        );
      return { key: record, duplicate: false };
    }).immediate();
  }

  /** ACTIVE -> RETIRED -> REVOKED only; keys are never deleted. */
  updateStatus(providerId: string, keyId: string, input: { status: "RETIRED" | "REVOKED"; at?: string }): ProviderKeyRecord {
    return this.sqlite.transaction(() => {
      const key = this.require(providerId, keyId);
      if (key.status === input.status) {
        return key;
      }
      if (key.status === "REVOKED" || (key.status === "RETIRED" && input.status !== "REVOKED")) {
        throw conflict("INVALID_KEY_TRANSITION", `A ${key.status} key cannot become ${input.status}.`);
      }
      const timestamp = nowIso();
      const at = input.at ?? timestamp;
      const retiredAt = input.status === "RETIRED" ? at : key.retiredAt;
      const revokedAt = input.status === "REVOKED" ? at : null;
      this.sqlite
        .prepare(
          `UPDATE provider_keys SET status = ?, retired_at = ?, revoked_at = ?, updated_at = ?
           WHERE provider_id = ? AND key_id = ?`,
        )
        .run(input.status, retiredAt, revokedAt, timestamp, providerId, keyId);
      return { ...key, status: input.status, retiredAt, revokedAt, updatedAt: timestamp };
    }).immediate();
  }

  list(providerId: string): ProviderKeyRecord[] {
    this.lookups.requireProvider(providerId);
    return (
      this.sqlite
        .prepare("SELECT * FROM provider_keys WHERE provider_id = ? ORDER BY created_at ASC, key_id ASC")
        .all(providerId) as ProviderKeyRow[]
    ).map(mapKey);
  }

  get(providerId: string, keyId: string): ProviderKeyRecord | null {
    const row = this.sqlite
      .prepare("SELECT * FROM provider_keys WHERE provider_id = ? AND key_id = ?")
      .get(providerId, keyId) as ProviderKeyRow | undefined;
    return row ? mapKey(row) : null;
  }

  require(providerId: string, keyId: string): ProviderKeyRecord {
    const key = this.get(providerId, keyId);
    if (!key) {
      throw notFound(`Key ${keyId} was not found for provider ${providerId}.`);
    }
    return key;
  }

  /** Lookup by key id alone, so a key registered to another provider is reported as such. */
  resolve(keyId: string): ResolvedKey | null {
    const row = this.sqlite.prepare("SELECT * FROM provider_keys WHERE key_id = ?").get(keyId) as
      | ProviderKeyRow
      | undefined;
    if (!row) {
      return null;
    }
    const key = mapKey(row);
    return { providerId: key.providerId, publicKeyJwk: key.publicKeyJwk, status: key.status, retiredAt: key.retiredAt };
  }
}

function mapKey(row: ProviderKeyRow): ProviderKeyRecord {
  return {
    providerId: row.provider_id,
    keyId: row.key_id,
    algorithm: row.algorithm,
    publicKeyJwk: JSON.parse(row.public_key_jwk) as PublicKeyJwk,
    fingerprint: row.fingerprint,
    status: row.status,
    createdAt: row.created_at,
    retiredAt: row.retired_at,
    revokedAt: row.revoked_at,
    registeredAt: row.registered_at,
    updatedAt: row.updated_at,
  };
}
