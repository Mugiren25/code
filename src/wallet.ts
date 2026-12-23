import { createPrivateKey, createPublicKey, sign, type KeyObject } from "node:crypto";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function base58Encode(bytes: Uint8Array): string {
  let n = BigInt("0x" + (Buffer.from(bytes).toString("hex") || "0")), out = "";
  while (n > 0n) { out = ALPHABET[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b) break; out = "1" + out; }
  return out;
}

export function base58Decode(text: string): Buffer {
  let n = 0n;
  for (const c of text) {
    const i = ALPHABET.indexOf(c);
    if (i < 0) throw new Error("caractère invalide");
    n = n * 58n + BigInt(i);
  }
  const hex = n === 0n ? "" : n.toString(16);
  const zeros = text.length - text.replace(/^1+/, "").length;
  return Buffer.concat([Buffer.alloc(zeros), Buffer.from(hex.length % 2 ? "0" + hex : hex, "hex")]);
}

/** Les messages d'erreur ne contiennent jamais la clé. */
export class Wallet {
  readonly address: string;
  private key: KeyObject;
  /** `secret` : clé privée base58 de 64 octets, telle que Phantom l'exporte. */
  constructor(secret: string) {
    if (/\s/.test(secret.trim())) throw new Error("Ça ressemble à une phrase secrète. Ne la tape jamais ici : il faut la clé privée du compte réservé au bot.");
    let raw: Buffer;
    try { raw = base58Decode(secret.trim()); } catch { throw new Error("Ce n'est pas une clé privée Solana valide."); }
    if (raw.length === 32) throw new Error("Ça ressemble à une adresse publique, pas à une clé privée.");
    if (raw.length !== 64) throw new Error("Ce n'est pas une clé privée Solana valide.");
    this.key = createPrivateKey({
      key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), raw.subarray(0, 32)]), format: "der", type: "pkcs8",
    });
    const pub = Buffer.from(createPublicKey(this.key).export({ format: "jwk" }).x!, "base64url");
    if (!pub.equals(raw.subarray(32))) throw new Error("Cette clé privée est incomplète ou abîmée.");
    this.address = base58Encode(pub);
  }

  /** Signe une transaction dont ce wallet est le seul signataire et le payeur. */
  signTransaction(base64: string): { base64: string; signature: string } {
    const tx = Buffer.from(base64, "base64");
    if (tx[0] !== 1) throw new Error("transaction inattendue : plusieurs signataires");
    const message = tx.subarray(65);
    const header = message[0]! & 0x80 ? 1 : 0; // octet de version
    if (message[header] !== 1) throw new Error("transaction inattendue : plusieurs signataires");
    const accounts = header + 3;
    const keys = accounts + (message[accounts]! & 0x80 ? 2 : 1);
    if (base58Encode(message.subarray(keys, keys + 32)) !== this.address) throw new Error("transaction inattendue : autre payeur");
    const signature = sign(null, message, this.key);
    return { base64: Buffer.concat([Buffer.from([1]), signature, message]).toString("base64"), signature: base58Encode(signature) };
  }
}
