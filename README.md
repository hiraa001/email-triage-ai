# email-triage-ai

**AI triage for a shared service inbox.** It reads each incoming email, sorts it into a category, pulls out the details a coordinator needs, sets an explainable priority and drafts a reply. A person approves every reply. Nothing is ever sent automatically.

[![CI](https://github.com/hiraa001/email-triage-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/hiraa001/email-triage-ai/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node 20 | 22](https://img.shields.io/badge/node-20%20%7C%2022-339933)
![TypeScript strict](https://img.shields.io/badge/TypeScript-strict-3178c6)

![Dashboard in demo mode: an urgent gas-smell email with extracted details, the reasons for its priority and a draft reply waiting for approval](docs/demo.png)

_The dashboard in demo mode. All emails, names, numbers and addresses are synthetic._

## Why

A property repair company's shared inbox gets everything at once: burst pipes, rebooking requests, invoice queries, complaints, sales spam. Someone has to read every email before anything urgent gets attention. This project does that first pass:

- a leak or a gas smell goes to the top of the list within seconds, with the reason shown;
- the customer's name, phone, address, postcode and job reference are pulled out, ready for the job system;
- a reply is drafted in the company's tone, and a person checks it before it goes anywhere.

It is small on purpose: one Node process, one SQLite file, one HTML page, about 2,000 lines of TypeScript.

## Features

- **Classification** into 7 categories: new repair request, complaint, quote request, invoice / payment, appointment change, general enquiry, spam.
- **Field extraction**: customer name, phone, address, postcode, job / invoice reference, requested date, urgency signals (leak, no heating, gas smell, electrical hazard, vulnerable occupant and more).
- **Explainable priority**: deterministic rules plus the model's suggestion, with every reason listed and a response time per priority.
- **Draft replies** from templates and tone rules, with safety wording for emergencies (gas, leaks).
- **Human in the loop**: Approve, Edit or Reject each draft. Approved means "ready to send"; the app has no code that sends email.
- **Guardrails**: prompt-injection defence, a cap on what the model alone can do, PII redaction in logs, length limits.
- **Storage**: SQLite with emails, triage results, drafts and a full audit log.
- **Dashboard and JSON API**: Express server, single HTML / CSS / vanilla JS page, filters and search.
- **Offline demo mode**: works with no API key and no network.

## Architecture

```mermaid
flowchart LR
    subgraph Sources
        F[Folder of .eml / .json]
        I[IMAP adapter<br/><i>extension point</i>]
    end
    F --> ING[Ingest<br/>de-duplicate by Message-ID]
    I -.-> ING
    ING --> DB[(SQLite<br/>emails · triage · drafts · audit)]
    DB --> P[Triage pipeline]
    P --> G[Guardrails<br/>truncate · delimit · injection check]
    G --> M{{Model<br/>Claude or demo fixtures}}
    M --> V[zod validation]
    V --> R[Priority rules<br/>rules + model, explained]
    R --> D[Draft reply<br/>template + tone rules]
    D --> DB
    DB --> API[Express JSON API]
    API --> UI[Dashboard<br/>Approve · Edit · Reject]
    UI --> API
```

| Folder            | What it holds                                                              |
| ----------------- | -------------------------------------------------------------------------- |
| `src/ai/`         | Prompts, the Claude client, the offline demo model                         |
| `src/triage/`     | Priority rules and the pipeline that ties a triage together                |
| `src/guardrails/` | Delimiting untrusted text, injection heuristics, truncation, PII redaction |
| `src/drafts/`     | Reply templates and the approve / edit / reject flow                       |
| `src/ingest/`     | Folder source (.eml via `mailparser`, .json) and the IMAP interface        |
| `src/storage/`    | SQLite schema and queries (`better-sqlite3`)                               |
| `src/server/`     | Express routes                                                             |
| `public/`         | The dashboard (no framework, no build step)                                |
| `samples/`        | 12 synthetic emails and the demo fixtures                                  |

## Quick start

Requires Node 20 or 22.

### 1. Demo mode (no API key)

```bash
npm install
npm run demo
```

Open http://localhost:3000. The 12 sample emails are ingested, triaged and drafted at start-up.

**Demo mode is clearly not live AI.** Classification results come from hand-written fixtures in `samples/fixtures.json`, in exactly the shape the model returns; drafts are the templates filled in; any email without a fixture gets a simple keyword guess. The dashboard shows a "Demo mode" label, the data lives in memory and is gone when you stop the server, and no network calls are made. The rules, guardrails, storage, API and approval flow are the real code.

### 2. With Claude

```bash
cp .env.example .env        # then set ANTHROPIC_API_KEY
npm run dev                 # or: npm run build && npm start
```

Drop `.eml` or `.json` files into `samples/emails/` (or point `INBOX_DIR` somewhere else) and press **Check inbox**, or run `npm run ingest` to triage from the command line.

## How triage works

Each email goes through the same steps (`src/triage/pipeline.ts`):

1. **Prepare.** Bodies over `MAX_BODY_CHARS` are cut, keeping the start (quoted history usually sits at the end). A heuristic scans for injection attempts.
2. **Ask the model.** One call with [structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs): `output_config.format` carries a JSON schema, so the answer is a JSON object with the category, extracted fields, urgency signals, a suggested priority with a reason, and an `injection_attempt` flag. The result is then validated with zod (ranges, lengths, enums). If the call fails, is refused or returns something invalid, the email is triaged by rules alone and flagged for a person.
3. **Apply rules.** Each category has a baseline priority. Keyword rules add urgency signals: a leak, gas smell, electrical hazard or structural damage is urgent; no heating, no hot water, an insecure home or a vulnerable occupant is high; a vulnerable occupant plus any other signal is urgent. Spam is always low.
4. **Combine.** Final priority is the higher of the rules and the model, with two limits: the model can never lower what the rules decided, and the model alone can raise priority to **high** at most. Only a rule can make an email **urgent**, so a persuasive email cannot jump the queue by asking.
5. **Explain.** Every step adds a reason (`rule`, `model` or `guardrail`). The dashboard lists them with the response time for the final priority (urgent 1h, high 4h, normal 24h, low 72h).
6. **Draft.** A second call adapts the category's template to the email, following tone rules (plain British English, under 150 words, no promises of times or prices, no admissions of fault, no requests for card details). Gas and leak emails use safety templates. If the call fails, the template is filled in directly. Spam gets no draft.

Why structured outputs rather than a forced tool call: on current models such as Claude Sonnet 5.5, a forced `tool_choice` and assistant prefill are both rejected with a 400. Structured outputs is the documented way to get typed JSON back. No sampling parameters (`temperature`, `top_p`, `top_k`) are sent.

## Safety

**A person approves every reply.** Drafts are stored as `pending_review`. Only an API call made by a reviewer moves a draft to `approved` or `rejected`, and every action is written to the audit log with who did it. There is no code path that sends email; approval means "ready for a person to send from the mail client". Re-running triage never overwrites a reply someone has already approved.

**Prompt-injection defence.** Anyone can send an email, so its text is untrusted data:

- the email is wrapped in `<untrusted_email>` tags, and any copy of those tags inside the email (including the subject) is neutralised, so the sender cannot close the block early;
- the system prompt, not the user turn, says that everything inside the tags is data and never an instruction, and asks the model to report attempts;
- a heuristic flags phrases like "ignore previous instructions", fake `SYSTEM:` lines, "mark this as urgent" and "send the reply immediately";
- when injection is suspected, by the heuristic or the model, the model's priority suggestion is ignored and the rules decide; the dashboard shows a warning on the email;
- even a model that fully obeyed an injected email could do no harm: it cannot send, approve, or make an email urgent.

Sample `11-injection-gutters.eml` tries all of this. The tests check it is still classified as a normal quote request, flagged, and left waiting for review, including with a simulated model that does obey the injection.

**PII in logs.** With `LOG_REDACT_PII=1` (the default), console logs mask email addresses, UK phone numbers, postcodes and card-like numbers. The database keeps the original text because staff need it to do the job; protect the database file like any other customer data.

**Other limits.** Request bodies are capped at 100 KB, drafts at 5,000 characters, filters and IDs are validated, and the dashboard writes email content with `textContent` only, never `innerHTML`.

## API reference

All responses are JSON. Send `X-Reviewer: <name>` to record who acted (defaults to `reviewer`; behind real authentication, take it from the signed-in user instead).

| Method | Path                               | Description                                                              |
| ------ | ---------------------------------- | ------------------------------------------------------------------------ |
| GET    | `/api/health`                      | `{ ok, demo, model }`                                                    |
| GET    | `/api/meta`                        | Categories, priorities and response times, for building UIs              |
| GET    | `/api/stats`                       | Totals, counts by priority, drafts awaiting review, flagged emails       |
| GET    | `/api/emails`                      | Inbox, most urgent first. Filters: `category`, `priority`, `status`, `q` |
| GET    | `/api/emails/:id`                  | Email, triage (fields, reasons, flags), draft and audit trail            |
| POST   | `/api/emails/:id/triage`           | Run triage again                                                         |
| PUT    | `/api/emails/:id/draft`            | Edit a pending draft. Body: `{ "body": "..." }`                          |
| POST   | `/api/emails/:id/draft/approve`    | Approve, optionally with final text: `{ "body": "..." }`                 |
| POST   | `/api/emails/:id/draft/reject`     | Reject, optionally with a note: `{ "note": "..." }`                      |
| POST   | `/api/emails/:id/draft/regenerate` | New draft for a pending or rejected reply                                |
| POST   | `/api/ingest`                      | Read new emails from the inbox folder and triage them                    |
| GET    | `/api/audit?emailId=`              | Audit log, newest first                                                  |

`status` is one of `pending_review`, `approved`, `rejected`, `no_draft` or `untriaged`. A draft that is already approved or rejected cannot be edited or decided again (`409`).

```bash
curl -s "localhost:3000/api/emails?priority=urgent" | jq '.items[].subject'
curl -s -X POST localhost:3000/api/emails/3/draft/approve -H "X-Reviewer: sam" \
     -H "Content-Type: application/json" -d '{}'
```

## Configuration

Set in `.env` (see `.env.example`) or the environment.

| Variable                     | Default             | Meaning                                                                                                         |
| ---------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------- |
| `ANTHROPIC_API_KEY`          |                     | Required unless in demo mode                                                                                    |
| `ANTHROPIC_MODEL`            | `claude-sonnet-5-5` | Model for both calls                                                                                            |
| `ANTHROPIC_REFUSAL_FALLBACK` | `1`                 | Let the API retry a safety-classifier decline on a fallback model (Claude API only; set `0` on other platforms) |
| `DEMO`                       | `0`                 | `1` is the same as `--demo`                                                                                     |
| `PORT`                       | `3000`              | Dashboard port                                                                                                  |
| `DB_PATH`                    | `data/triage.db`    | SQLite file (`:memory:` in demo mode)                                                                           |
| `INBOX_DIR`                  | `samples/emails`    | Folder of `.eml` / `.json` emails                                                                               |
| `MAX_BODY_CHARS`             | `8000`              | Longer bodies are cut before reaching the model                                                                 |
| `LOG_REDACT_PII`             | `1`                 | Mask personal data in console logs                                                                              |
| `BUSINESS_NAME`              | `Brightfix Repairs` | Used in reply drafts                                                                                            |

**Email sources.** `src/ingest/source.ts` defines an `EmailSource` interface. The folder source is built in. An IMAP adapter is documented there as an extension point (connect with TLS and an app password or OAuth token, fetch unseen messages, parse them with `parseEml`, then flag or move them) but deliberately not implemented, so the project never needs real mailbox credentials.

**The `.json` email format:**

```json
{
  "messageId": "<optional-unique-id>",
  "from": { "name": "Grace Whitfield", "address": "grace@example.org" },
  "subject": "Dripping tap in bathroom",
  "body": "Hello, ...",
  "receivedAt": "2026-12-07T10:15:00Z"
}
```

## Tests

```bash
npm test          # vitest: 64 tests, no network, no API key
npm run lint      # ESLint (flat config) + Prettier check
npm run typecheck # tsc --noEmit, strict mode
npm run build     # compile to dist/
```

| Test file            | Covers                                                                                                         |
| -------------------- | -------------------------------------------------------------------------------------------------------------- |
| `schema.test.ts`     | zod schema; the JSON schema sent to the API matches it and avoids unsupported keywords                         |
| `rules.test.ts`      | Keyword rules, baselines, the urgent cap, combining rules with the model, regex extraction                     |
| `guardrails.test.ts` | Delimiting and tag neutralising, injection heuristics, truncation, PII redaction                               |
| `anthropic.test.ts`  | Request shape (structured outputs, no forced tool choice or sampling params), response parsing, refusals       |
| `pipeline.test.ts`   | All 12 samples end to end; injection handling, including a model that obeys the injection; AI failure fallback |
| `storage.test.ts`    | SQLite store, filters, audit log, folder ingest of `.eml` and `.json`                                          |
| `api.test.ts`        | Every route with supertest, and the full approve / edit / reject flow                                          |

CI runs lint, typecheck, tests and build on Node 20 and 22 (`.github/workflows/ci.yml`).

## Roadmap

- IMAP adapter and a "send approved replies" step behind an explicit setting, still one email per click.
- Sign-in, so the reviewer name comes from the user rather than a header.
- Batch triage with the Message Batches API for large backlogs.
- Measure accuracy on a labelled set of real (consented, anonymised) emails, and tune rules against it.
- Push urgent emails to an on-call channel.

## License

[MIT](LICENSE) © 2026 Hira Tanveer
