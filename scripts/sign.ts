/**
 * Signs RezkaScript.js for Grayjay and writes the signature into RezkaConfig.json.
 *
 *   bun run sign                        # uses .secrets/grayjay-signing.pem
 *   GRAYJAY_SIGNING_KEY=/path/key.pem bun run sign
 *
 * Grayjay verifies SHA512withRSA over the exact script text with the public
 * key given as base64 DER (X.509 SubjectPublicKeyInfo). Every release must be
 * signed with the same key, or installed users have to reinstall.
 */
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { verifyScriptSignature } from "./verify";

const ROOT = join(import.meta.dir, "..");
const keyPath = process.env.GRAYJAY_SIGNING_KEY ?? join(ROOT, ".secrets/grayjay-signing.pem");
if (!existsSync(keyPath)) {
  console.error(`Signing key not found at ${keyPath}. Restore it from your backup or set GRAYJAY_SIGNING_KEY.`);
  process.exit(1);
}

const privateKey = createPrivateKey(readFileSync(keyPath));
const publicKey = createPublicKey(privateKey).export({ type: "spki", format: "der" }).toString("base64");
const script = readFileSync(join(ROOT, "RezkaScript.js"));
const signature = sign("sha512", script, privateKey).toString("base64");

const configPath = join(ROOT, "RezkaConfig.json");
const config = JSON.parse(readFileSync(configPath, "utf8"));
if (config.scriptPublicKey && config.scriptPublicKey !== publicKey) {
  console.error("This key differs from the scriptPublicKey already in RezkaConfig.json; installed users would have to reinstall. Aborting.");
  process.exit(1);
}
config.scriptPublicKey = publicKey;
config.scriptSignature = signature;
writeFileSync(configPath, JSON.stringify(config, null, 4) + "\n");

if (!verifyScriptSignature(script.toString("utf8"), signature, publicKey)) {
  console.error("Signature does not verify after writing; something is wrong.");
  process.exit(1);
}
console.log(`Signed RezkaScript.js (version ${config.version}).`);
