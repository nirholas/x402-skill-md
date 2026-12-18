# API reference

Base URL: `http://localhost:4029` when self-hosting. Machine-readable equivalents:
[`openapi.json`](https://github.com/nirholas/x402-skill-md/blob/main/openapi.json) and
[`/.well-known/x402`](https://github.com/nirholas/x402-skill-md/blob/main/public/.well-known/x402).
The format itself is specified in [spec.md](spec.md).

Prices are USDC. Every paid route accepts **both** rails — Base (EVM) and Solana — and
returns the purchased artifact in the 200 body.

Everything here is also available for free as a library and CLI: `npm i x402-skill-md`,
`npx x402-skill-md`. The HTTP service exists for agents that cannot install anything.

---

## `POST /generate`

**Price:** $0.01 · **Returns:** the generated `skill.md` plus a validation report for it

### Request body

Either the OpenAPI document itself, or a wrapper:

```json
{
  "openapi": { "openapi": "3.1.0", "info": { … }, "paths": { … } },
  "options": { "baseUrl": "https://api.example.com", "contact": "ops@example.com" }
}
```

| option | type | default | effect |
|---|---|---|---|
| `baseUrl` | string | `servers[0].url`, else `http://localhost:4021` | the base URL written into the document |
| `contact` | string | `info.contact.email` / `info.contact.url` | the contact line |
| `defaultPrice` | string | — | price for paid operations with no determinable amount |
| `frontmatter` | boolean | `true` | emit the YAML frontmatter block |
| `rails` | array | the suite's dual-rail pair | rails to document; see [spec §5.3](spec.md) |
| `manifestPath` | string | `/.well-known/x402` | manifest path in the service card |
| `openapiPath` | string | `/openapi.json` | OpenAPI path in the service card |

### How pricing is determined

In order of preference:

1. `x-x402.price` (or `x-402.price`) on the operation — `"$0.001"`
2. the `amount` (v1: `maxAmountRequired`) in a 402 response **example**, converted from USDC atomic units
3. `options.defaultPrice`
4. otherwise: an operation with **no 402 response** is treated as `free`

Every guess produces an entry in `warnings`. The generator never invents a price silently.

### Response 200

```json
{
  "skillMdVersion": "1.0",
  "skillMd": "---\nskillMd: \"1.0\"\nname: x402-podcasts\n---\n\n# x402-podcasts\n…",
  "service": {
    "name": "x402-podcasts",
    "baseUrl": "http://localhost:4028",
    "endpoints": 6,
    "paid": 2
  },
  "warnings": [],
  "validation": {
    "valid": true,
    "score": 100,
    "summary": { "errors": 0, "warnings": 0, "infos": 0 },
    "findings": []
  },
  "generatedAt": "2026-08-07T12:00:00.000Z",
  "receipt": { "success": true, "rail": "evm", "network": "eip155:84532", "transaction": null, "payer": "0x…", "amount": "…" }
}
```

| field | meaning |
|---|---|
| `skillMd` | the file, ready to write to disk and commit |
| `service.endpoints` / `service.paid` | how many operations were found, and how many are paid |
| `warnings` | anything guessed or missing from the source document |
| `validation` | the generator's own output run through the validator — a generated file should be conformant, and if it is not, the OpenAPI was thin |

### Errors

| status | `error` | cause |
|---|---|---|
| 400 | `BAD_REQUEST` | body is not a JSON object |
| 400 | `NOT_AN_OPENAPI_DOCUMENT` | the posted JSON has no `paths` object |
| 400 | `GENERATE_FAILED` | conversion threw; `message` says why |
| 402 | — | payment required, rejected or not settled |

The three 400s are raised before the payment is verified or settled: a request that carries a
`PAYMENT-SIGNATURE` header but cannot be served is refused and nothing is charged. (The paywall
also settles only after a 2xx answer.) (An unpaid request
still gets the 402 first, whatever it contains.)

---

## `POST /validate`

**Price:** $0.002 · **Returns:** the full validation report

### Request body

Either raw markdown with `content-type: text/markdown` (or `text/plain`), or JSON:

```json
{ "skillMd": "# my-service\n\nDoes a thing.\n\n## Payment\n…" }
```

Limit 2 MB.

### Response 200

**A non-conformant document is a 200, not an error.** You paid for the report, and the report
is the artifact. Only an unparseable *request* is a 4xx.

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
    }
  ],
  "checkedAt": "2026-08-07T12:00:00.000Z",
  "receipt": { "success": true, "rail": "solana", "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", "transaction": null, "payer": "…", "amount": "…" }
}
```

### Fields

| field | type | meaning |
|---|---|---|
| `valid` | boolean | **zero errors.** Independent of `score` — this is the gate |
| `score` | 0–100 | 100 − 12 per error − 4 per warning − 1 per info, floored at 0. A quality signal |
| `summary` | object | counts by severity |
| `service.name` | string \| null | the H1 |
| `service.baseUrl` | string \| null | the URL found on a "Base URL" line |
| `service.contact` | string \| null | the first email in the document |
| `service.endpoints` | array | `{ method, path, price }` for every conformant endpoint heading |
| `service.rails` | `{ evm, solana }` | whether each rail was found in the Payment section |
| `service.dualRail` | boolean | both — the thing rules SM005/SM006 exist to enforce |
| `findings` | `Finding[]` | see below |
| `checkedAt` | ISO 8601 | when the check ran |

#### `Finding`

| field | type | meaning |
|---|---|---|
| `rule` | string | stable rule id, e.g. `SM006`. Never reused, even if a rule is retired |
| `severity` | `error` \| `warning` \| `info` | see [spec §9](spec.md) |
| `title` | string | the rule's name |
| `detail` | string | what is wrong **in this document** |
| `fix` | string | the remedy, verbatim from the catalogue |
| `line` | integer | 1-based, when the problem has a location |

### Errors

| status | `error` | cause |
|---|---|---|
| 400 | `BAD_REQUEST` | empty body, or neither markdown nor `{ skillMd }` |
| 400 | `VALIDATE_FAILED` | the file could not be parsed at all |
| 402 | — | payment required, rejected or not settled |

The 400s are raised before the payment is verified or settled, so a request that cannot be
served is never charged.

---

## `GET /rules` — free

The whole catalogue. Free on purpose: you should be able to see what you are being judged
against before paying to be judged, and most problems are cheaper to avoid than to diagnose.

```json
{
  "skillMdVersion": "1.0",
  "count": 23,
  "rules": [
    {
      "id": "SM006",
      "severity": "error",
      "title": "No Solana payment rail documented",
      "fix": "Name a Solana network (CAIP-2 `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` / `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`, or the v1 names `solana` / `solana-devnet`) and its `payTo` address in the Payment section…"
    }
  ]
}
```

Same data as `npx x402-skill-md rules --json`.

## `GET /spec` — free

The [format specification](spec.md), as `text/markdown`.

## Other free routes

| route | returns |
|---|---|
| `GET /` | service card: rails, prices, format version, library and CLI hints |
| `GET /health` | `{ ok: true, uptime: <seconds>, skillMdVersion }` |
| `GET /skill.md` | this service's own contract file — a worked example of the format |
| `GET /.well-known/x402` | resource manifest with prices, rails and schemas |
| `GET /openapi.json` | OpenAPI 3.1 |

---

## Library API

The HTTP routes are thin wrappers over exported functions:

```ts
import {
  openapiToSkillMd,   // POST /generate
  validateSkillMd,    // POST /validate
  parseSkillMd,       // the structure behind the report
  formatReport,       // the CLI's human rendering
  RULES,              // GET /rules
  DEFAULT_RAILS,
  SKILL_MD_VERSION,
} from "x402-skill-md";
```

| export | signature |
|---|---|
| `openapiToSkillMd` | `(doc, options?) => { skillMd, service, warnings }` |
| `validateSkillMd` | `(raw: string) => ValidationReport` |
| `validateParsed` | `(doc: ParsedSkill) => ValidationReport` |
| `parseSkillMd` | `(raw: string) => ParsedSkill` |
| `findSection` | `(doc, title) => ParsedSection \| undefined` |
| `formatReport` | `(report) => string` |

`ParsedSkill` carries `frontmatter`, `title`, `intro`, `sections`, `endpoints`,
`malformedEndpointHeadings` and `codeBlocks` — enough to build your own tooling without
re-parsing Markdown.

---

## Payment

### The 402 challenge

x402 v2. The `PaymentRequired` object goes out base64-encoded in the `PAYMENT-REQUIRED`
header and as the JSON body:

```jsonc
{
  "x402Version": 2,
  "error": "PAYMENT-SIGNATURE header is required",
  "resource": {
    "url": "http://localhost:4029/validate",          // absolute URL, path only — the query string does not affect price
    "description": "Validate a posted skill.md and return a report with per-finding fixes",
    "mimeType": "application/json",
    "serviceName": "x402-skill-md"
  },
  "accepts": [ /* one PaymentRequirements per rail */ ],
  "extensions": { "bazaar": { /* the route's input and output schemas */ } }
}
```

`PaymentRequirements`:

| field | example | notes |
|---|---|---|
| `scheme` | `"exact"` | the only scheme accepted |
| `network` | `"eip155:84532"` / `"solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1"` | CAIP-2: Base Sepolia / Solana Devnet by default; `NETWORK=base` gives `eip155:8453` / `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` |
| `amount` | `"2000"` | atomic units; USDC has 6 decimals, so this is $0.002 |
| `asset` | USDC address / SPL mint | the token you pay in |
| `payTo` | `0x40252CF…` / `WwwuGbqH…` | receive address for that rail |
| `maxTimeoutSeconds` | `120` | how long the authorisation stays valid |
| `extra` | `{ name, version }` / `{ feePayer }` | EIP-712 domain on EVM; the facilitator's fee payer on Solana |

The client retries with `PAYMENT-SIGNATURE`: base64 of an x402 v2 `PaymentPayload` that
echoes the chosen entry in `accepted`. The server verifies it, runs the route, and settles
only if the route answered below 400.

### The receipt

Paid responses set `PAYMENT-RESPONSE` to the facilitator's settlement, base64 JSON:

```json
{
  "success": true,
  "transaction": "5Qm…",
  "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
  "payer": "…"
}
```

The body repeats the payment inline as `receipt`, written before settlement, so its
`transaction` is `null`:

```json
{
  "success": true,
  "rail": "solana",
  "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
  "transaction": null,
  "payer": "…",
  "amount": "2000",
  "asset": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  "resource": "http://localhost:4029/validate"
}
```

### 402 reasons

| `error` | meaning |
|---|---|
| `PAYMENT-SIGNATURE header is required` | first, unpaid attempt — normal |
| `invalid PAYMENT-SIGNATURE header: …` / `PAYMENT-SIGNATURE must carry an x402 v2 PaymentPayload` | not base64, or not a valid x402 v2 payload |
| `x402 v1 X-PAYMENT header is not accepted: …` | a v1 client; resend the payment in `PAYMENT-SIGNATURE` |
| `unsupported rail: this endpoint does not accept exact on <network> for this amount` | you signed on a rail, or for an amount, this server does not take |
| `payment rejected: <reason>` | the facilitator's `invalidReason` |
| the facilitator's `errorReason` (body also has `settlement`) | verified, the route answered, but settlement failed: you get this instead of the result |

A facilitator outage during verification returns `502 facilitator_unreachable` rather than a
402, so a retry loop cannot mistake an outage for a price.
