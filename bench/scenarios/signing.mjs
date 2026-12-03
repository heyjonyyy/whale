// signing: keystoreSigner from src/managed-signer.ts with keys generated in this process and never printed.
// Each op runs in 5 fresh processes, so the first call (lazy curve tables, cold JIT) is measured apart from steady state.
// Every signature is checked after timing with whale's own Turnkey verifiers (EVM, Solana) or by recovery (Hyperliquid).
import "../lib/net-guard.mjs";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { TOKENS } from "../lib/market.mjs";
import { NODE, PROFILE, context, dist, emit, nowMs, row, rootImport } from "../lib/common.mjs";

const { root, runs } = context();
const PROCESSES = 5;
const WARMUP = 30;
const OPS = { evm: "sign-evm", solana: "sign-sol", hyperliquid: "sign-hl" };

async function child(op, n) {
  const { keystoreSigner } = await dist(root, "src/managed-signer.js");
  const { Secret } = await dist(root, "src/redact.js");
  const { verifiedEvmTransaction, verifiedSolanaTransaction } = await dist(root, "src/signatures.js");
  const { agentTypedData, buildOrder } = await dist(root, "src/hyperliquid.js");
  const { zeroExData } = await dist(root, "test/fixtures.js");
  const { generatePrivateKey, privateKeyToAccount } = await rootImport(root, "viem/accounts");
  const { recoverTypedDataAddress } = await rootImport(root, "viem");
  const { Keypair, VersionedTransaction } = await rootImport(root, "@solana/web3.js");
  const bs58 = (await rootImport(root, "bs58")).default;

  const evmKey = generatePrivateKey();
  const agentKey = generatePrivateKey();
  const solana = Keypair.generate();
  const material = {
    evm: new Secret(evmKey),
    solana: new Secret(bs58.encode(solana.secretKey)),
    hyperliquid: new Secret(agentKey),
    evmAddress: privateKeyToAccount(evmKey).address,
    solanaAddress: solana.publicKey.toBase58(),
  };
  const agentAddress = privateKeyToAccount(agentKey).address;
  const signer = keystoreSigner(material);

  const data = zeroExData("0x01", { recipient: material.evmAddress, buyToken: TOKENS.baseWeth.address, minOut: 1n }, { token: TOKENS.baseUsdc.address, amount: 100_000_000n });
  const evmRequest = (nonce) => ({ chainId: 8453, to: "0x0000000000001fF3684f28c67538d4D072C22734", data, value: 0n, gas: 300_000n, nonce, maxFeePerGas: 100_000_000n, maxPriorityFeePerGas: 1_000_000n });
  const jupiter = JSON.parse(readFileSync(join(root, "test/fixtures/jupiter/usdc-sol-shared.json"), "utf8"));
  const unsigned = VersionedTransaction.deserialize(Buffer.from(jupiter.transaction, "base64"));
  unsigned.message.staticAccountKeys[0] = solana.publicKey;
  const solanaBytes = unsigned.serialize();
  const order = buildOrder({ asset: 1, isBuy: true, limitPx: 3015, size: 0.0036 });

  const sign = {
    evm: (i) => signer.signEvm({ ...evmRequest(i), purpose: "swap" }),
    solana: () => signer.signSolana(solanaBytes),
    hyperliquid: (i) => signer.signHyperliquid(order, 1_764_763_200_000 + i, true),
  }[op];
  const verify = {
    evm: async (signed, i) => verifiedEvmTransaction(signed, evmRequest(i), material.evmAddress),
    solana: async (signed) => verifiedSolanaTransaction(signed, solanaBytes, material.solanaAddress),
    hyperliquid: async (signature, i) => {
      const typed = agentTypedData(order, 1_764_763_200_000 + i, true);
      const recovered = await recoverTypedDataAddress({ ...typed, signature: { r: signature.r, s: signature.s, v: BigInt(signature.v) } });
      if (recovered.toLowerCase() !== agentAddress.toLowerCase()) throw new Error("signature does not recover to the agent");
    },
  }[op];

  const outputs = [];
  let start = nowMs();
  outputs.push(await sign(0));
  const firstMs = nowMs() - start;
  for (let i = 1; i <= WARMUP; i += 1) outputs.push(await sign(i));
  const samples = [];
  for (let i = WARMUP + 1; i <= WARMUP + n; i += 1) {
    start = nowMs();
    outputs.push(await sign(i));
    samples.push((nowMs() - start) * 1000);
  }
  let failures = 0;
  let reason = null;
  for (const [i, output] of outputs.entries()) {
    await verify(output, i).catch((error) => {
      failures += 1;
      reason ??= error.message;
    });
  }
  // The verifier must refuse a signature checked against the wrong input, or "verified" proves nothing.
  const wrongInput = op === "solana" ? async () => verifiedSolanaTransaction(outputs[0], solanaBytes, TOKENS.sol.address) : () => verify(outputs[0], 1);
  if (await wrongInput().then(() => true, () => false)) {
    failures += 1;
    reason ??= "the verifier accepted a signature for the wrong input";
  }
  return { firstMs, samples, failures, reason, verified: outputs.length };
}

function runChild(op, n) {
  return new Promise((resolve, reject) => {
    const proc = spawn(NODE, [...PROFILE, fileURLToPath(import.meta.url), "--op", op, String(n)], { env: process.env, stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    proc.stdout.on("data", (chunk) => (out += chunk));
    proc.on("close", (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`signing child ${op} exited ${code}`))));
  });
}

if (process.argv[2] === "--op") {
  emit(await child(process.argv[3], Number(process.argv[4])));
} else {
  const perProcess = Math.ceil((runs ?? 300) / PROCESSES);
  const rows = [];
  for (const [op, name] of Object.entries(OPS)) {
    const results = [];
    for (let i = 0; i < PROCESSES; i += 1) results.push(await runChild(op, perProcess));
    const failures = results.reduce((sum, result) => sum + result.failures, 0);
    const verified = results.reduce((sum, result) => sum + result.verified, 0);
    const work = failures > 0 ? `FAIL ${failures}/${verified} signatures did not verify: ${results.find((result) => result.reason)?.reason}` : "ok";
    rows.push(row(`${name}-first`, "ms", results.map((result) => result.firstMs), { errors: failures, work, detail: `first call in a fresh process, ${PROCESSES} processes`, warmup: 0 }));
    rows.push(row(name, "us", results.flatMap((result) => result.samples), { errors: failures, work, detail: `steady state after ${WARMUP} warmup calls per process, ${verified} signatures verified`, warmup: WARMUP }));
  }
  emit({ rows, notes: ["Bitcoin is signed only by whale-signer (Rust); it does not build here with rustc 1.85.1, so it has no row"] });
}
