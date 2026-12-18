/**
 * examples/agent-client.ts — generate a skill.md, then validate it, paid.
 *
 *   PRIVATE_KEY=0x… npm run client
 *   PRIVATE_KEY=0x… OPENAPI=./path/to/openapi.json npm run client
 *
 * `wrapFetchWithPayment` from the official `@x402/fetch` client (x402 v2) catches
 * each 402, reads the `PAYMENT-REQUIRED` header, picks the EVM requirement out of
 * the dual-rail `accepts` array, signs an EIP-3009 authorisation for the exact
 * amount, and retries with `PAYMENT-SIGNATURE`. The payment settles only if the
 * route answers below 400. The Solana rail is shown at the bottom.
 */
import { readFileSync } from "node:fs";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { privateKeyToAccount } from "viem/accounts";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:4029";
const PRIVATE_KEY = process.env.PRIVATE_KEY as `0x${string}` | undefined;

/** A tiny but complete OpenAPI document, used when none is supplied. */
const SAMPLE_OPENAPI = {
  openapi: "3.1.0",
  info: {
    title: "example-service",
    summary:
      "Returns the current UTC time as a signed timestamp, so an agent can prove it asked at a particular moment.",
    contact: { email: "ops@example.com" },
  },
  servers: [{ url: "https://example.com" }],
  paths: {
    "/now": {
      get: {
        operationId: "getNow",
        summary: "Current UTC time, signed",
        description: "The current UTC time with an HMAC signature over it, in this response body.",
        "x-x402": { price: "$0.001" },
        responses: {
          "200": {
            description: "The signed timestamp.",
            content: {
              "application/json": {
                example: { now: "2026-08-07T12:00:00.000Z", signature: "9f2c…" },
              },
            },
          },
          "402": { description: "Payment required." },
        },
      },
    },
    "/health": {
      get: {
        operationId: "getHealth",
        summary: "Liveness probe (free)",
        responses: { "200": { description: "OK" } },
      },
    },
  },
};

function loadOpenapi(): Record<string, unknown> {
  const path = process.env.OPENAPI;
  if (!path) return SAMPLE_OPENAPI;
  return JSON.parse(readFileSync(path, "utf8"));
}

async function showChallenge(): Promise<void> {
  console.log(`\n① Unpaid request → expect a dual-rail 402\n   POST ${BASE_URL}/generate`);
  const res = await fetch(`${BASE_URL}/generate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(SAMPLE_OPENAPI),
  });
  console.log(`   HTTP ${res.status}`);
  const header = res.headers.get("PAYMENT-REQUIRED");
  for (const a of header ? decodePaymentRequiredHeader(header).accepts : []) {
    console.log(`   accepts: ${a.network.padEnd(42)} ${a.amount} atomic units USDC → ${a.payTo}`);
  }
}

async function main(): Promise<void> {
  // The rule catalogue is free — see what you'll be judged against first.
  const rules = await (await fetch(`${BASE_URL}/rules`)).json();
  console.log(`SKILL-MD ${rules.skillMdVersion} — ${rules.count} rules, catalogue is free at GET /rules`);
  console.log(
    `errors: ${rules.rules.filter((r: { severity: string }) => r.severity === "error").length}, ` +
      `warnings: ${rules.rules.filter((r: { severity: string }) => r.severity === "warning").length}, ` +
      `infos: ${rules.rules.filter((r: { severity: string }) => r.severity === "info").length}`,
  );

  await showChallenge();

  if (!PRIVATE_KEY) {
    console.log(
      "\nSet PRIVATE_KEY to a funded Base Sepolia wallet to complete the purchase." +
        "\nTestnet USDC faucet: https://faucet.circle.com\n" +
        "\nOr skip payment entirely and use the library:  npx x402-skill-md generate openapi.json\n",
    );
    return;
  }

  const account = privateKeyToAccount(PRIVATE_KEY);
  // "eip155:*" covers Base and Base Sepolia: the server's 402 says which one.
  const client = new x402Client().register("eip155:*", new ExactEvmScheme(account));
  const pay = wrapFetchWithPayment(fetch, client);

  console.log(`\n② Generating from ${account.address} — $0.01`);
  const generated = await pay(`${BASE_URL}/generate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ openapi: loadOpenapi() }),
  });
  const result = await generated.json();
  if (!generated.ok) throw new Error(`generate failed: ${generated.status} ${JSON.stringify(result)}`);

  console.log(
    `\n③ 200 — ${result.service.name}: ${result.service.paid} paid of ${result.service.endpoints} endpoints`,
  );
  console.log(
    `   generated file scores ${result.validation.score}/100, valid: ${result.validation.valid}`,
  );
  for (const w of result.warnings ?? []) console.log(`   warning: ${w}`);
  console.log("\n--- skill.md ---");
  console.log(result.skillMd);
  console.log("--- end ---");

  const r1 = generated.headers.get("PAYMENT-RESPONSE");
  if (r1) console.log("\n   PAYMENT-RESPONSE:", decodePaymentResponseHeader(r1));

  // --- validate something deliberately broken, to see the fixes -----------
  const broken = "# broken-service\n\nToo short.\n\n## `GET /thing` — 1 cent\n";
  console.log(`\n④ Validating a deliberately broken document — $0.002`);
  const checked = await pay(`${BASE_URL}/validate`, {
    method: "POST",
    headers: { "content-type": "text/markdown" },
    body: broken,
  });
  const report = await checked.json();
  console.log(
    `   valid: ${report.valid}  score: ${report.score}/100  ` +
      `(${report.summary.errors} errors, ${report.summary.warnings} warnings)`,
  );
  for (const f of report.findings) {
    console.log(`   ${f.severity === "error" ? "✗" : f.severity === "warning" ? "!" : "·"} ${f.rule} ${f.title}`);
    console.log(`       ${f.detail}`);
    console.log(`       fix: ${f.fix}`);
  }
  console.log(
    "\n   Note this was a 200, not a 4xx. A non-conformant document is a successful report —" +
      "\n   you bought the findings, and the findings are the artifact.",
  );
}

main().catch((err) => {
  console.error("\nfailed:", err instanceof Error ? err.message : err);
  process.exit(1);
});

/* ---------------------------------------------------------------------------
 * Paying on the SOLANA rail instead
 * ---------------------------------------------------------------------------
 * The same 402 carries a Solana entry (Solana Devnet next to Base Sepolia,
 * Solana mainnet next to Base). Register the official SVM scheme next to (or
 * instead of) the EVM one; the client picks whichever rail it has a signer for.
 * The facilitator's fee payer (`extra.feePayer`) covers the SOL network fee, so
 * the buyer spends USDC only.
 *
 *   import { ExactSvmScheme } from "@x402/svm/exact/client";
 *   import { createKeyPairSignerFromBytes } from "@solana/kit";
 *   import { base58 } from "@scure/base";
 *
 *   const signer = await createKeyPairSignerFromBytes(base58.decode(process.env.SOLANA_PRIVATE_KEY!));
 *   const client = new x402Client().register("solana:*", new ExactSvmScheme(signer));
 *   const pay = wrapFetchWithPayment(fetch, client);
 *
 * ---------------------------------------------------------------------------
 * No wallet? The same logic ships as a library and a CLI.
 * ---------------------------------------------------------------------------
 *   npm i x402-skill-md
 *
 *   import { openapiToSkillMd, validateSkillMd } from "x402-skill-md";
 *   const { skillMd } = openapiToSkillMd(JSON.parse(readFileSync("openapi.json", "utf8")));
 *   console.log(validateSkillMd(skillMd).valid);   // true
 *
 *   npx x402-skill-md generate openapi.json -o skill.md
 *   npx x402-skill-md validate skill.md --strict
 */
