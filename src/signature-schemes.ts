type SchemeState = { status: "implemented" } | { status: "reserved"; upstream: string };

const SOLANA_RECOVERY_KEYS = "the Solana recovery-key program has no published program id or instruction spec";

export const SCHEMES = {
  solana: {
    ed25519: { status: "implemented" },
    falcon512: { status: "reserved", upstream: SOLANA_RECOVERY_KEYS },
    mldsa44: { status: "reserved", upstream: SOLANA_RECOVERY_KEYS },
    slhdsa128s: { status: "reserved", upstream: SOLANA_RECOVERY_KEYS },
    winternitz: { status: "reserved", upstream: "Blueshift Winterwallet is unaudited and Whale does not manage one-time keys" },
  },
  evm: {
    secp256k1: { status: "implemented" },
    "erc4337-mldsa44": { status: "reserved", upstream: "no chain Whale supports has an ML-DSA precompile, and Whale has no reviewed ERC-4337 verifier" },
    "eip7702-pq": { status: "reserved", upstream: "EIP-8141 is a Hegota candidate and no chain Whale supports has a post-quantum signature precompile" },
  },
  bitcoin: {
    p2wpkh: { status: "implemented" },
    p2mr: { status: "reserved", upstream: "BIP-360 P2MR is a draft with no activation" },
    shrincs: { status: "reserved", upstream: "SHRINCS is a draft with no activation" },
  },
} as const satisfies Record<string, Record<string, SchemeState>>;

export type SchemeFamily = keyof typeof SCHEMES;
export type SchemeId<F extends SchemeFamily> = keyof (typeof SCHEMES)[F] & string;
export type PqSchemes = { [F in SchemeFamily]: SchemeId<F> };

const FAMILIES = Object.keys(SCHEMES) as SchemeFamily[];
const CLASSICAL: PqSchemes = { solana: "ed25519", evm: "secp256k1", bitcoin: "p2wpkh" };

type ChainPq = { family: SchemeFamily; issue: number; live: string; planned: string };

export const CHAIN_PQ = {
  solana: { family: "solana", issue: 243, live: "Winterwallet WOTS vault (unaudited), transaction v1", planned: "recovery-key program in Q1 2027, Ed25519-PoKoS" },
  ethereum: { family: "evm", issue: 230, live: "EIP-7702 delegation, ERC-4337", planned: "EIP-8141 (Hegota candidate), post-quantum signature precompiles, about 2029" },
  optimism: { family: "evm", issue: 231, live: "EIP-7702", planned: "ECDSA EOA deprecation in January 2036" },
  base: { family: "evm", issue: 232, live: "none", planned: "Everest Base Transactions (secp256k1 only), a 2027 priority" },
  arbitrum: { family: "evm", issue: 233, live: "none", planned: "no plan" },
  robinhood: { family: "evm", issue: 233, live: "none", planned: "no plan" },
  polygon: { family: "evm", issue: 234, live: "none", planned: "no official plan, an open Bor precompile PR" },
  zksync: { family: "evm", issue: 235, live: "native account abstraction allows a custom validator", planned: "no official plan" },
  linea: { family: "evm", issue: 236, live: "none", planned: "no plan" },
  scroll: { family: "evm", issue: 237, live: "none", planned: "no plan" },
  blast: { family: "evm", issue: 238, live: "none", planned: "shut down in October 2026" },
  bnb: { family: "evm", issue: 239, live: "none", planned: "BEP-713 and BEP-736 drafts, testnet about January 2027" },
  monad: { family: "evm", issue: 240, live: "none", planned: "Flexible Authentication draft" },
  hyperevm: { family: "evm", issue: 241, live: "none", planned: "no plan" },
  hypercore: { family: "evm", issue: 241, live: "none", planned: "no plan" },
  bitcoin: { family: "bitcoin", issue: 242, live: "none", planned: "BIP-360 P2MR, BIP-361, and SHRINCS drafts, no activation" },
} as const satisfies Record<string, ChainPq>;

export class SignatureSchemeUnavailable extends Error {
  constructor(
    readonly family: SchemeFamily,
    readonly scheme: string,
    upstream: string,
  ) {
    super(`${family} signature scheme ${scheme} is not available: ${upstream}`);
  }
}

function familyOf(id: string): SchemeFamily | undefined {
  return FAMILIES.find((family) => Object.hasOwn(SCHEMES[family], id));
}

export function parsePqSchemes(raw: string | undefined): PqSchemes {
  const chosen: Record<SchemeFamily, string> = { ...CLASSICAL };
  const named = new Set<SchemeFamily>();
  for (const id of (raw ?? "").split(",").filter((item) => item !== "")) {
    const family = familyOf(id);
    if (!family) throw new Error(`WHALE_PQ_SCHEME names ${id}. Use a comma-separated list of ${FAMILIES.flatMap((name) => Object.keys(SCHEMES[name])).join(", ")}`);
    if (named.has(family)) throw new Error(`WHALE_PQ_SCHEME names two ${family} schemes`);
    named.add(family);
    chosen[family] = id;
  }
  return chosen as PqSchemes;
}

export function assertSchemeImplemented<F extends SchemeFamily>(family: F, id: SchemeId<F>): void {
  const state: SchemeState = (SCHEMES[family] as Record<string, SchemeState>)[id] as SchemeState;
  if (state.status === "reserved") throw new SignatureSchemeUnavailable(family, id, state.upstream);
}

function idsWith(family: SchemeFamily, status: SchemeState["status"]): string[] {
  return Object.entries(SCHEMES[family] as Record<string, SchemeState>).flatMap(([id, state]) => (state.status === status ? [id] : []));
}

export function pqReadiness(schemes: PqSchemes) {
  return {
    families: Object.fromEntries(FAMILIES.map((family) => [family, { scheme: schemes[family], implemented: idsWith(family, "implemented"), reserved: idsWith(family, "reserved") }])),
    recoveryKeyRegistration: "pending",
    recoveryKeyReason: "waits for the upstream Solana recovery-key program",
    chains: Object.entries(CHAIN_PQ).map(([chainKey, chain]) => ({ chainKey, family: chain.family, scheme: schemes[chain.family], live: chain.live, planned: chain.planned, issue: chain.issue })),
  };
}
