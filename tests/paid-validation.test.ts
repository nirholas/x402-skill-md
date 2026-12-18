// A paid route must reject a request it cannot serve BEFORE the facilitator
// settles the payment. These tests stand up a local x402 v2 facilitator that
// counts verify and settle calls, then hit the real Express app with a
// paid-shaped PAYMENT-SIGNATURE header built from the server's own 402.

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";

let facilitator: Server;
let api: Server;
let base = "";
const calls = { verify: 0, settle: 0 };

const PAYER = "0x1111111111111111111111111111111111111111";
const BASE_SEPOLIA = "eip155:84532";
const SOLANA_DEVNET = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";

type Challenge = { resource: unknown; accepts: Record<string, unknown>[] };
/** The decoded PAYMENT-REQUIRED challenge per paid route, read in `before`. */
const challenges: Record<string, Challenge> = {};

/** An x402 v2 PaymentPayload for the route's Base Sepolia requirement, base64. */
function paymentHeader(path: string, legacyV1 = false): string {
  const challenge = challenges[path];
  const accepted = challenge.accepts.find((a) => a.network === BASE_SEPOLIA)!;
  const authorization = {
    from: PAYER,
    to: accepted.payTo,
    value: accepted.amount,
    validAfter: "0",
    validBefore: "9999999999",
    nonce: `0x${"cd".repeat(32)}`,
  };
  const payload = legacyV1
    ? { x402Version: 1, scheme: "exact", network: "base-sepolia", payload: { signature: `0x${"ab".repeat(65)}`, authorization } }
    : { x402Version: 2, resource: challenge.resource, accepted, payload: { signature: `0x${"ab".repeat(65)}`, authorization } };
  return Buffer.from(JSON.stringify(payload)).toString("base64");
}

const MINI_OPENAPI = {
  openapi: "3.0.3",
  info: { title: "Mini Service", description: "A tiny paid API used by the tests.", version: "1.0.0" },
  servers: [{ url: "https://mini.example" }],
  paths: {
    "/ping": {
      get: {
        summary: "Ping",
        responses: { "200": { description: "pong" }, "402": { description: "payment required" } },
      },
    },
  },
};

async function post(path: string, body: unknown, contentType = "application/json", paid = true) {
  const headers: Record<string, string> = { "content-type": contentType };
  if (paid) headers["payment-signature"] = paymentHeader(path);
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text);
  } catch {
    // not JSON
  }
  return { status: res.status, json, headers: res.headers };
}

before(async () => {
  facilitator = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url?.endsWith("/supported")) {
        res.end(
          JSON.stringify({
            kinds: [
              { x402Version: 2, scheme: "exact", network: BASE_SEPOLIA },
              { x402Version: 2, scheme: "exact", network: SOLANA_DEVNET, extra: { feePayer: "CKPKJWNdJEqa81x7CkZ14BVPiY6y16Sxs7owznqtWYp5" } },
            ],
            extensions: ["bazaar"],
            signers: {},
          }),
        );
      } else if (req.url?.endsWith("/verify")) {
        calls.verify += 1;
        res.end(JSON.stringify({ isValid: true, payer: PAYER }));
      } else if (req.url?.endsWith("/settle")) {
        calls.settle += 1;
        res.end(
          JSON.stringify({ success: true, transaction: `0x${"ee".repeat(32)}`, network: BASE_SEPOLIA, payer: PAYER }),
        );
      } else {
        res.statusCode = 404;
        res.end("{}");
      }
    });
  });
  await new Promise<void>((ok) => facilitator.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(facilitator.address() as AddressInfo).port}`;
  process.env.FACILITATOR_URL = url;
  delete process.env.NETWORK;
  delete process.env.SOLANA_NETWORK;
  const { app } = await import("../src/app.js");
  api = createServer(app);
  await new Promise<void>((ok) => api.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  for (const path of ["/generate", "/validate"]) {
    const res = await fetch(`${base}${path}`, { method: "POST" });
    const header = res.headers.get("payment-required");
    assert.equal(res.status, 402);
    assert.ok(header, "a 402 carries the PAYMENT-REQUIRED header");
    challenges[path] = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as Challenge;
  }
});

after(() => {
  api.close();
  facilitator.close();
});

describe("POST /generate with a payment header", () => {
  it("settles and returns a skill.md for a valid OpenAPI document (control)", async () => {
    calls.verify = calls.settle = 0;
    const r = await post("/generate", MINI_OPENAPI);
    assert.equal(r.status, 200);
    assert.match(String(r.json.skillMd), /Mini Service/);
    assert.equal(calls.settle, 1);
    assert.ok(r.headers.get("payment-response"));
  });

  it("accepts { openapi, options } and settles once", async () => {
    calls.verify = calls.settle = 0;
    const r = await post("/generate", { openapi: MINI_OPENAPI, options: { baseUrl: "https://other.example" } });
    assert.equal(r.status, 200);
    assert.equal(calls.settle, 1);
  });

  it("answers 400 and does not settle when the body has no paths", async () => {
    calls.verify = calls.settle = 0;
    const r = await post("/generate", { info: { title: "x" } });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, "NOT_AN_OPENAPI_DOCUMENT");
    assert.equal(calls.settle, 0, "the facilitator must not settle a request that cannot be served");
    assert.equal(calls.verify, 0);
    assert.equal(r.headers.get("payment-response"), null);
  });

  it("answers 400 and does not settle for a text body", async () => {
    calls.verify = calls.settle = 0;
    const r = await post("/generate", "not json at all", "text/plain");
    assert.equal(r.status, 400);
    assert.equal(r.json.error, "BAD_REQUEST");
    assert.equal(calls.settle, 0);
  });

  it("answers 400 and does not settle when generation itself throws", async () => {
    calls.verify = calls.settle = 0;
    const r = await post("/generate", { openapi: MINI_OPENAPI, options: { rails: "not-an-array" } });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, "GENERATE_FAILED");
    assert.equal(calls.settle, 0);
  });

  it("still answers 402 to an unpaid request, even a malformed one", async () => {
    calls.verify = calls.settle = 0;
    const r = await post("/generate", { nothing: true }, "application/json", false);
    assert.equal(r.status, 402);
    assert.equal(calls.verify, 0);
  });

  it("speaks x402 v2 in the 402: CAIP-2 networks and amount", async () => {
    const { accepts } = challenges["/generate"];
    assert.deepEqual(accepts.map((a) => a.network).sort(), [BASE_SEPOLIA, SOLANA_DEVNET].sort());
    for (const a of accepts) {
      assert.equal(a.amount, "10000");
      assert.equal("maxAmountRequired" in a, false);
    }
  });

  it("refuses a v1 X-PAYMENT header with a 402 and settles nothing", async () => {
    calls.verify = calls.settle = 0;
    const res = await fetch(`${base}/generate`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-payment": paymentHeader("/generate", true) },
      body: JSON.stringify(MINI_OPENAPI),
    });
    assert.equal(res.status, 402);
    assert.match(String(((await res.json()) as { error?: string }).error), /X-PAYMENT/);
    assert.equal(calls.verify, 0);
    assert.equal(calls.settle, 0);
  });
});

describe("POST /validate with a payment header", () => {
  const SKILL = "# demo\n\nsome text\n";

  it("settles and returns a report for a skill.md (control)", async () => {
    calls.verify = calls.settle = 0;
    const r = await post("/validate", SKILL, "text/markdown");
    assert.equal(r.status, 200);
    assert.equal(typeof r.json.score, "number");
    assert.equal(calls.settle, 1);
  });

  it("accepts { skillMd } as JSON", async () => {
    calls.verify = calls.settle = 0;
    const r = await post("/validate", { skillMd: SKILL });
    assert.equal(r.status, 200);
    assert.equal(calls.settle, 1);
  });

  it("answers 400 and does not settle for an empty JSON body", async () => {
    calls.verify = calls.settle = 0;
    const r = await post("/validate", {});
    assert.equal(r.status, 400);
    assert.equal(r.json.error, "BAD_REQUEST");
    assert.equal(calls.settle, 0, "the facilitator must not settle a request that cannot be served");
    assert.equal(calls.verify, 0);
  });

  it("answers 400 and does not settle for a blank skillMd", async () => {
    calls.verify = calls.settle = 0;
    const r = await post("/validate", { skillMd: "   \n" });
    assert.equal(r.status, 400);
    assert.equal(calls.settle, 0);
  });

  it("answers 400 and does not settle for a non-string skillMd", async () => {
    calls.verify = calls.settle = 0;
    const r = await post("/validate", { skillMd: 42 });
    assert.equal(r.status, 400);
    assert.equal(calls.settle, 0);
  });
});
