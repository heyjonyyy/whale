import assert from "node:assert/strict";
import test from "node:test";
import { PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { addressFitsChain } from "../src/balances.js";

function publicKeyAccepts(address: string): boolean {
  try {
    new PublicKey(address);
    return true;
  } catch {
    return false;
  }
}

function corpus(): string[] {
  let seed = 0x5eed;
  const next = (bound: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % bound;
  };
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const stray = " 0OIl+/=\t-_é";
  const out = ["", " ", "1", "1".repeat(32), "1".repeat(44), "So11111111111111111111111111111111111111112", "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"];
  for (let length = 0; length <= 40; length += 1) {
    for (let round = 0; round < 20; round += 1) {
      const bytes = Uint8Array.from({ length }, (_, index) => (round % 4 === 0 && index < round / 4 ? 0 : next(256)));
      const encoded = bs58.encode(bytes);
      out.push(encoded, ` ${encoded}`, `${encoded} `, encoded.slice(1), `1${encoded}`);
    }
  }
  for (let round = 0; round < 2000; round += 1) {
    let text = "";
    for (let index = next(50); index > 0; index -= 1) text += next(20) === 0 ? stray[next(stray.length)] : alphabet[next(alphabet.length)];
    out.push(text);
  }
  return out;
}

test("a Solana address fits exactly when @solana/web3.js PublicKey accepts it", () => {
  const cases = corpus();
  const disagreements = cases.filter((address) => addressFitsChain("solana", address) !== publicKeyAccepts(address));
  assert.deepEqual(disagreements, []);
  assert.ok(cases.filter(publicKeyAccepts).length >= 20);
});
