# The raw 402 → pay → 200 walkthrough

No SDK — just HTTP, so you can see exactly what the protocol does.

```bash
npm install && npm run dev     # http://localhost:4029
```

## 0. Discover the service, and the rules, for free

```bash
curl -s localhost:4029/ | jq '{name, skillMdVersion, endpoints}'
curl -s localhost:4029/rules | jq '{skillMdVersion, count}'
curl -s localhost:4029/spec | head -5
```

```
{ "skillMdVersion": "1.0", "count": 23 }
```

The whole rule catalogue and the specification are free. You should be able to see what you
are being judged against before paying to be judged — and in most cases self-check first and
never need the paid route at all.

```bash
curl -s localhost:4029/rules | jq '.rules[] | select(.severity=="error") | {id, title}'
```

## 1. Validate without paying → 402 with **both** rails

```bash
curl -i -s -X POST localhost:4029/validate \
  -H 'content-type: text/markdown' \
  --data-binary @skill.md
```

```http
HTTP/1.1 402 Payment Required
Content-Type: application/json
PAYMENT-REQUIRED: eyJ4NDAyVmVyc2lvbiI6Miwi…
```

The `PAYMENT-REQUIRED` header is the base64 of the same object the body carries (x402 v2):

```jsonc
{
  "x402Version": 2,
  "error": "PAYMENT-SIGNATURE header is required",
  "resource": {
    "url": "http://localhost:4029/validate",
    "description": "Validate a posted skill.md and return a report with per-finding fixes",
    "mimeType": "application/json",
    "serviceName": "x402-skill-md"
  },
  "accepts": [
    {
      "scheme": "exact",
      "network": "eip155:84532",
      "amount": "2000",              // 2000 atomic units = $0.002 USDC (6 dp)
      "payTo": "0x40252CFDF8B20Ed757D61ff157719F33Ec332402",
      "maxTimeoutSeconds": 120,
      "asset": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
      "extra": { "name": "USDC", "version": "2" }
    },
    {
      "scheme": "exact",
      "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
      "amount": "2000",
      "payTo": "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW",
      "maxTimeoutSeconds": 120,
      "asset": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
      "extra": { "feePayer": "<the facilitator's fee payer>" }
    }
  ]
}
```

Note the two facilitators behind those rails: `x402.org` settles the Base Sepolia entry,
PayAI settles the Solana one. They are not interchangeable.

## 2. Build the payment

`PAYMENT-SIGNATURE` is base64 of an x402 v2 `PaymentPayload` (it echoes the `accepts` entry
you picked in `accepted`) proving you authorised exactly
`amount` to `payTo` on the rail you chose.

**EVM rail** — an EIP-3009 `transferWithAuthorization` signature:

```jsonc
{
  "x402Version": 2,
  "resource": { "url": "…", … },
  "accepted": { "scheme": "exact", "network": "eip155:84532", "amount": "…", … },
  "payload": {
    "signature": "0x…",
    "authorization": {
      "from": "0xYourWallet",
      "to": "0x40252CFDF8B20Ed757D61ff157719F33Ec332402",
      "value": "2000",
      "validAfter": "0",
      "validBefore": "1791234567",
      "nonce": "0x…"
    }
  }
}
```

**Solana rail** — a signed SPL `transferChecked` transaction, base64, in the same envelope.
`@three-ws/x402-payment-modal/server` builds and encodes it client-side
(`prepareSolanaCheckout` → sign → `encodeX402Payment`); verification and settlement still
happen server-side through the facilitator.

```bash
PAYMENT_SIGNATURE=$(printf '%s' "$PAYLOAD_JSON" | base64 -w0)
```

## 3. Retry with the header → 200 + the report

```bash
curl -i -s -X POST localhost:4029/validate \
  -H 'content-type: text/markdown' \
  -H "PAYMENT-SIGNATURE: $PAYMENT_SIGNATURE" \
  --data-binary @broken.md
```

Where `broken.md` is:

```markdown
# broken-service

Too short.

## `GET /thing` — 1 cent
```

```http
HTTP/1.1 200 OK
PAYMENT-RESPONSE: eyJzdWNjZXNzIjp0cnVlLCJ0cmFuc2FjdGlvbiI6…
```

```json
{
  "skillMdVersion": "1.0",
  "valid": false,
  "score": 0,
  "summary": { "errors": 8, "warnings": 3, "infos": 2 },
  "service": {
    "name": "broken-service",
    "baseUrl": null,
    "contact": null,
    "endpoints": [],
    "rails": { "evm": false, "solana": false },
    "dualRail": false
  },
  "findings": [
    {
      "rule": "SM002",
      "severity": "error",
      "title": "Missing summary paragraph",
      "detail": "The text under the title is only 10 characters — too short to tell an agent what this service does.",
      "fix": "Put one prose paragraph directly under the H1 saying what the service does and what an agent gets from it.",
      "line": 1
    },
    {
      "rule": "SM006",
      "severity": "error",
      "title": "No Solana payment rail documented",
      "detail": "There is no Payment section, so no Solana rail is documented.",
      "fix": "Name a Solana network (CAIP-2 `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` / `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`, or the v1 names `solana` / `solana-devnet`) and its `payTo` address in the Payment section. Every conformant skill.md is dual-rail: an agent's wallet lives on one chain, and it must be able to tell from this file alone whether it can pay."
    },
    {
      "rule": "SM008",
      "severity": "error",
      "title": "Endpoint heading does not match the grammar",
      "detail": "`## `GET /thing` — 1 cent` names an HTTP method but does not match the endpoint grammar.",
      "fix": "Use ``## `METHOD /path` — $0.001`` : backticked `METHOD /path`, a dash, then `$amount` or `free`.",
      "line": 5
    }
  ],
  "checkedAt": "2026-08-07T12:00:00.000Z"
}
```

**That 200 is the point.** A non-conformant document is a *successful report*, not an error —
you bought the findings, and the findings are the artifact. Only an unparseable request
(empty body, wrong content type) is a 4xx.

That exact output, minus the payment, is what you get for free from the CLI:

```bash
npx x402-skill-md validate broken.md --json
```

## 4. Generate — $0.01

```bash
curl -s -X POST localhost:4029/generate \
  -H 'content-type: application/json' \
  -H "PAYMENT-SIGNATURE: $PAYMENT_SIGNATURE_10000" \
  -d '{"openapi": '"$(cat openapi.json)"', "options": {"baseUrl": "https://api.example.com"}}' \
  | jq -r .skillMd > skill.md
```

The response also carries a validation report for what it just generated:

```bash
… | jq '{service, warnings, validation: .validation | {valid, score}}'
```

```json
{
  "service": { "name": "x402-podcasts", "baseUrl": "http://localhost:4028", "endpoints": 6, "paid": 2 },
  "warnings": [],
  "validation": { "valid": true, "score": 100 }
}
```

`warnings` is where the generator admits what it had to guess — a missing summary, a price it
could not determine. It never invents a price silently.

## 5. Prices are separate payments

`$0.01` for generate, `$0.002` for validate. `PAYMENT-SIGNATURE` is not a session: each paid call
needs its own signed payment for its own amount. Get the challenge from an unpaid call to the
route you want.

## Errors you may hit

| what you sent | you get |
|---|---|
| no header on a paid route | 402, `error: "PAYMENT-SIGNATURE header is required"` |
| garbage header | 402, `error: "invalid PAYMENT-SIGNATURE header: …"` |
| a rail we don't take | 402, `error: "unsupported rail: …"` |
| short-paid or expired authorisation | 402, `error:` the facilitator's `invalidReason` |
| valid payment, but settlement fails | 402, `error:` the facilitator's `errorReason`, no content |
| an empty body, with a payment header | 400, `BAD_REQUEST`, nothing settled |
| JSON with no `paths` to `/generate`, with a payment header | 400, `NOT_AN_OPENAPI_DOCUMENT`, nothing settled |
| a *non-conformant* skill.md | **200**, `valid: false` — that is a report, not an error |
