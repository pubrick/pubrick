# Production browser journeys

The opt-in Playwright tier runs against a **built** Next.js application and the
compiled NestJS API, with real authentication cookies, PostgreSQL migrations,
and the same-origin `/api` rewrite. It is separate from Vitest component tests
and is not part of CI by default (issue #14).

## Run locally

Install Node.js 22.12 or newer, the pinned pnpm version, Docker, and FFmpeg with
ffprobe and H.264/AAC support. Allow disk space for Chromium and a production build.
The [Instagram studio journey](instagram-studio.md) creates three short clips,
exports a portrait Reel and checks the order of a mixed photo/video Story.
The [Instagram review scenarios](../scripts/e2e/instagram-native-journey.spec.ts)
use a synthetic professional account and stop before sending anything to Meta.
The weekly scenario opens a second browser context at 390 × 844, approves a
Reel and a Story sequence, requests a change to slide two and reopens the same
link after the editor replaces the carousel. Only the carousel needs a decision.
Run from a clean, committed working tree. The maintained browser runners resolve and
validate Git HEAD before creating temporary resources, use the same reviewed
PostgreSQL digest as CI, and recheck the unchanged source before reporting success.
Tracked modifications and nonignored untracked files require a commit first;
ignored build outputs are allowed. A missing Git installation or developer-tools
error refuses the run rather than producing an empty source receipt.

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm exec tsc --noEmit -p scripts/e2e
node scripts/e2e/run.mjs
```

On Linux, install Playwright's browser system dependencies as documented by
[Playwright](https://playwright.dev/docs/browsers#install-system-dependencies).

The runner creates a uniquely named `pubrick-browser-*` PostgreSQL container
with an automatically allocated loopback port, a temporary media directory,
fresh encryption/authentication secrets, and dedicated loopback ports (web 31300, API 31301). It refuses occupied
ports and never reuses another server. Stable ports let Turbo reuse an unchanged
production build with its baked-in API rewrite. It builds the API, worker, web application and their dependencies, starts their
production entry points, waits for readiness and then runs Chromium. A runner-owned
loopback Telegram fixture verifies synthetic credentials and receives exactly one
human-approved post. No LLM credentials or external publication are used.
Its child environment does not inherit your application secrets or database URL.
The container (including its anonymous volumes), media and servers are removed
on completion, including test failure. Build outputs remain available locally.

Do not aim these mutating tests at a normal development or production instance.
The Playwright configuration refuses execution without the runner's disposable
marker and loopback origin; there is no external target URL option. Keep the
runner in the foreground until cleanup completes. If the OS kills it forcibly,
remove only the exact `pubrick-browser-*` container printed by that run, never
prune unrelated containers or volumes.

Check the browser TypeScript fixtures before rebuilding the stack. Their separate
configuration covers files outside the normal application typecheck. The manual
channel fixture is typed against the shared `ManualPlatformId` contract.

## Coverage

The journey creates an account and workspace through the browser, creates a
brand and manual channel, writes and saves content, reloads it and approves it
for manual preparation. It also creates and tests a Telegram channel after a
reload, proving the encrypted credential round trip. Human approval enqueues the
native post; the real worker sends it to the local fixture. A bounded response
latch lets the browser observe Publishing before the fixture releases its receipt.
The journey verifies the persisted Published state and exactly one provider send.
It checks the actual root locale redirect and the HttpOnly session
cookie, creates a second workspace through the actual first-party auth endpoint,
switches through the Settings workspace selector, verifies brand isolation on
the Russian route, and switches back through the Russian Settings selector to
verify the saved content. Both brand lists and content access are isolated after
the tenant switch. Application requests are not intercepted or mocked. Each runner
selects only its own specs, preserving the guards of separately owned fixtures. The second-
workspace fixture and UI switches exercise the same-origin auth rewrite and
cookie updates.

Failure screenshots and traces live under `.data/browser-tests` (gitignored).
Open a trace using `pnpm exec playwright show-trace <trace.zip>`. These artifacts
contain disposable account/session data; do not upload them from a real instance.

The scoped-write journey creates a separate account, workspace and manual
channel, then issues read and import keys through Settings. A cookie-free
Playwright request context exercises concurrent import replay, read/write scope
separation, v1 exclusion of imported drafts, changed-payload conflicts and key
revocation. The owner opens the imported draft through the editor, sees its
intake history, edits the body and reloads it. Replaying the original import
returns the original acknowledgement without replacing those edits. The journey
does not approve, publish, enqueue generation or call an LLM. Actual queued generation
and metering are covered by the native public-write integration tier with the
existing scripted model, independently of this browser journey.

Playwright is the maintained browser automation library (Apache-2.0); the suite
uses its assertions and runner instead of a custom polling/browser harness.

## Hosted BYOK fixture journey

```sh
node scripts/e2e/hosted.run.mjs
```

This opt-in runner owns different ports (31310–31313), disposable PostgreSQL,
media, synthetic secrets, and authenticated loopback-only SMTP capture. It uses
compiled API/worker with `NODE_ENV=test` and a production-built Next application.
The fixture billing driver is intentionally refused by a production API; this
journey does not establish readiness for live payments or real email delivery.
No Google, public SMTP, publishing, or payment requests are made.

The fixture control server seeds identity-scoped subscription facts against the
runtime-created test catalog. These facts represent test access only. The
journey covers verified signup, hosted workspace creation, unpaid refusal,
manual draft and knowledge editing, queued invitation mail and acceptance,
seat limits, expired growth refusal, and retained read/export/deletion access.
Each mode skips the other mode's journey. Neither runner accepts an external
application URL or reuses the normal developer stack. All fixture listeners and
database/media resources are closed on normal completion or startup failure.

## Docker context isolation

```sh
PUBRICK_DOCKER_CONTEXT_TEST=1 node --test scripts/docker-context.test.mjs
```

This opt-in probe uses the maintained Docker builder with a synthetic context
and a `FROM scratch` image. It verifies that the repository's `.dockerignore`
excludes root and nested environment secrets and local data while retaining
`.env.example` files. It never copies the operator checkout or configuration,
requires no downloaded base image, and removes its temporary fixture afterward.

## Weekly plan generation journey

```sh
node --test scripts/recurring-model-fixture.test.mjs
node scripts/e2e/recurring.run.mjs
```

This manual runner owns web/API ports 31320/31321, a fresh PostgreSQL 16
container, media directory and random authentication/encryption secrets. It
builds API, worker and web from the same checkout and verifies the latest
migration before starting the journey. Application environment variables and
real provider keys are not inherited. Before build and runtime, the runner
refuses Next.js environment files in the web project and standalone directory;
it checks file metadata without reading or changing those files.

A test-only Node preload intercepts the compiled worker's Google SDK fetch
transport. It accepts only the synthetic key, exact Gemini model endpoint,
structured generation request and unique journey marker. It returns five
schema-valid role outputs. A runner-owned channel context file correlates the
adapter receipt with the actual channel created through the UI; its marker, UUID,
manual platform and prompt are checked. Unexpected requests are durably recorded before
throwing, and the runner checks this failure latch even when the SDK catches an
error. Worker exit and failed/cancelled generation are monitored outside browser
poll assertions, so swallowed polling errors cannot consume the full deadline. There is no forwarding to the original fetch. This covers the Google
transport, rather than all possible Node networking APIs; the fresh brand has
no knowledge, news, images or webhooks, and its manual channel has no publishing
credentials. No production endpoint or provider hook is added.

The actual browser signs up, configures the synthetic Google key and selected
model without testing the provider, saves a disabled weekly plan, previews it
and authorizes paid generation. The real planner, calendar dispatcher and
compiled pipeline generate one draft at a UTC minute two to three minutes
away. The journey verifies five role calls, checkpoints and metered calls,
opens and edits the draft without approving it, pauses/resumes the plan, skips
a future date and observes a completed planner pass before checking that skip
is permanent. Removing the plan retains the immutable dispatch evidence. No
publication record or publish job may exist.

The journey deadline is eight minutes after build/readiness, generation is
bounded to the due time plus two minutes and post-generation actions to three
minutes. Failures retain synthetic browser traces/screenshots under
`.data/recurring-browser-tests` and a printed bounded receipt path. Successful
runs remove the receipt directory. Child process groups are stopped before
owned container volumes and media are removed; build outputs remain reusable.
This acceptance complements native concurrency tests and does not replace them.

## Saved-source reuse journey

```sh
node scripts/e2e/evergreen.run.mjs
```

This runner builds the application and owns a disposable PostgreSQL stack on
ports 31330/31331. It never uses the normal installation's database or keys.
The compiled worker uses a test-only Google transport intercept with a synthetic
key, unique marker, strict endpoint/role validation and an unexpected-request
failure latch. It does not forward requests to Google; this is not a live
provider or whole-process network isolation test.

The browser signs up, creates a workspace, brand and manual channel, saves a
master, reviews reuse, cancels paid consent and verifies zero durable work.
At 375 × 812 it confirms using the keyboard, creates one operation and ID-only
generation job, observes five scripted metered role calls, opens the independent
AI draft and saves a human edit. Assertions require an unchanged source and no
publication, calendar slot, media or inherited approval. The operation's tenant
comes from the accepted brand's database row; public brand DTOs omit that field.

The runner records the source commit on success and removes its owned processes,
database volumes and temporary media. Synthetic screenshots and failure traces
live under `.data/evergreen-browser-tests`; build outputs remain reusable.
The journey complements native concurrent replay, source-change and deletion
proofs. See the [integration record](reviews/2026-10-01-evergreen-integration.md)
for executed runtime/image identities and the first fixture failure.

## Telegram private draft decisions

```sh
node scripts/e2e/telegram.run.mjs
```

This runner requires clean, committed source and owns a pinned disposable
PostgreSQL database, compiled API/worker/web services, a loopback Bot API fixture
and a temporary HTTPS certificate. Ports 31300–31303 must be free. Only the owned
browser context accepts that certificate; fixture callbacks trust its local CA.
No global TLS bypass or operator secrets are used.

The browser configures and links the synthetic bot, confirms its own account,
observes an actual worker notification, starts private consent and rejects the
unchanged draft. It checks actor audit linkage, consumption, replay, stale edits
and mobile unlink. Draft fixtures are inserted directly, so this journey does
not prove generation. Zero usage-ledger/publication rows and unexpected provider
calls are checked throughout. Local HTTPS is not evidence of public Telegram
reachability or certificate compatibility.

The runner removes its owned process groups, database and temporary media/cert.
Failure traces and screenshots remain in `.data/telegram-browser-tests`.
The [implementation record](reviews/2026-10-01-telegram-callbacks.md) distinguishes
executed native and compiled checks from remaining concurrency acceptance.
