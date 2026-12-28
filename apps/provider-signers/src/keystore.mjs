import { createPrivateKey, generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { keyIdFor, publicKeyToJwk } from "@afterstate/evidence";

/**
 * Server-side Ed25519 key storage for one provider.
 *
 * Layout under <dataDir>/<providerId>/:
 *   keyring.json            public keys, statuses, active key id
 *   private/<keyId>.pem     PKCS#8 private keys, mode 0600, directory 0700
 *
 * dataDir must not be inside any statically served directory.
 */
export class ProviderKeystore {
  constructor({ providerId, dataDir, clock = () => new Date() }) {
    this.providerId = providerId;
    this.root = path.join(dataDir, providerId);
    this.privateDir = path.join(this.root, "private");
    this.keyringPath = path.join(this.root, "keyring.json");
    this.clock = clock;
    this.cache = new Map();
  }

  ensure() {
    fs.mkdirSync(this.privateDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(this.root, 0o700);
    fs.chmodSync(this.privateDir, 0o700);
    const keyring = this.readKeyring();
    if (!keyring.activeKeyId) {
      this.generate(keyring);
    }
    return this.readKeyring();
  }

  readKeyring() {
    if (!fs.existsSync(this.keyringPath)) {
      return { providerId: this.providerId, activeKeyId: null, keys: [] };
    }
    const keyring = JSON.parse(fs.readFileSync(this.keyringPath, "utf8"));
    if (keyring.providerId !== this.providerId) {
      throw new Error(`Keyring at ${this.keyringPath} belongs to ${keyring.providerId}.`);
    }
    return keyring;
  }

  writeKeyring(keyring) {
    const temp = `${this.keyringPath}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(keyring, null, 2), { mode: 0o600 });
    fs.renameSync(temp, this.keyringPath);
  }

  generate(keyring = this.readKeyring()) {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const publicKeyJwk = publicKeyToJwk(publicKey);
    const keyId = keyIdFor(this.providerId, publicKeyJwk);
    const pem = privateKey.export({ format: "pem", type: "pkcs8" });
    fs.writeFileSync(path.join(this.privateDir, `${keyId}.pem`), pem, { mode: 0o600, flag: "wx" });
    const createdAt = this.clock().toISOString();
    keyring.keys.push({ keyId, alg: "Ed25519", publicKeyJwk, status: "ACTIVE", createdAt, retiredAt: null });
    keyring.activeKeyId = keyId;
    this.writeKeyring(keyring);
    return keyId;
  }

  /**
   * Generates a new active key. The previous active key becomes RETIRED: it
   * stays published so receipts it already signed remain verifiable, but it
   * signs nothing new.
   */
  rotate() {
    const keyring = this.ensure();
    const retiredAt = this.clock().toISOString();
    for (const key of keyring.keys) {
      if (key.status === "ACTIVE") {
        key.status = "RETIRED";
        key.retiredAt = retiredAt;
      }
    }
    const keyId = this.generate(keyring);
    return { activeKeyId: keyId, retiredAt };
  }

  activeKeyId() {
    return this.readKeyring().activeKeyId;
  }

  privateKey(keyId) {
    if (!this.cache.has(keyId)) {
      const pem = fs.readFileSync(path.join(this.privateDir, `${keyId}.pem`), "utf8");
      this.cache.set(keyId, createPrivateKey(pem));
    }
    return this.cache.get(keyId);
  }

  publicKeys() {
    return this.readKeyring().keys.map((key) => ({
      keyId: key.keyId,
      providerId: this.providerId,
      alg: key.alg,
      publicKeyJwk: { ...key.publicKeyJwk },
      status: key.status,
      createdAt: key.createdAt,
      retiredAt: key.retiredAt,
    }));
  }
}
