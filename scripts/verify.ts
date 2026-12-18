import { createPublicKey, verify } from "node:crypto";

/** Same check as Grayjay's SignatureProvider.verify: SHA512withRSA, base64 DER SPKI public key. */
export function verifyScriptSignature(script: string, signature: string, publicKey: string): boolean {
  try {
    const key = createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" });
    return verify("sha512", Buffer.from(script, "utf8"), key, Buffer.from(signature, "base64"));
  } catch {
    return false;
  }
}
