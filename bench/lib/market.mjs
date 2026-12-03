// The one price model the mock serves and the scenarios check against.
// Every amount is in the token's smallest unit, as whale passes it across boundaries.

export const BASE = { kind: "evm", chainId: 8453 };
export const SOLANA = { kind: "solana" };

export const TOKENS = {
  baseUsdc: { chainKey: "base", chain: BASE, symbol: "USDC", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6, usdMicro: 1_000_000n },
  baseWeth: { chainKey: "base", chain: BASE, symbol: "WETH", address: "0x4200000000000000000000000000000000000006", decimals: 18, usdMicro: 3_000_000_000n },
  solUsdc: { chainKey: "solana", chain: SOLANA, symbol: "USDC", address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6, usdMicro: 1_000_000n },
  sol: { chainKey: "solana", chain: SOLANA, symbol: "SOL", address: "So11111111111111111111111111111111111111112", decimals: 9, usdMicro: 150_000_000n },
};

// Each provider keeps a slightly different cut, so route selection has a real winner.
export const HAIRCUT_PPM = { zeroex: 1000n, kyberswap: 1200n, oneinch: 800n, velora: 1100n, lifi: 1500n, jupiter: 1000n };

const byAddress = new Map(Object.values(TOKENS).map((token) => [token.address.toLowerCase(), token]));
const UNKNOWN = { decimals: 18, usdMicro: 1_000_000n };

export function tokenAt(address) {
  return byAddress.get(String(address).toLowerCase()) ?? UNKNOWN;
}

export function mockOut(provider, sellAddress, buyAddress, sellAmount) {
  const sell = tokenAt(sellAddress);
  const buy = tokenAt(buyAddress);
  const cut = HAIRCUT_PPM[provider] ?? 0n;
  const numerator = BigInt(sellAmount) * sell.usdMicro * 10n ** BigInt(buy.decimals) * (1_000_000n - cut);
  const denominator = buy.usdMicro * 10n ** BigInt(sell.decimals) * 1_000_000n;
  return (numerator / denominator).toString();
}

export function assetArg(token) {
  return { chain: token.chain, chainKey: token.chainKey, address: token.address, symbol: token.symbol, decimals: token.decimals };
}

// A taker that is not a real wallet. Quotes need one for 0x /quote and LI.FI.
export const TAKER_EVM = "0x2222222222222222222222222222222222222222";

export const EVM_QUOTE = { sell: TOKENS.baseUsdc, buy: TOKENS.baseWeth, sellAmount: "100000000" };
export const SOL_QUOTE = { sell: TOKENS.solUsdc, buy: TOKENS.sol, sellAmount: "100000000" };
