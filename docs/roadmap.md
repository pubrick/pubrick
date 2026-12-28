# Development roadmap

Updated 28 December 2026. **Instagram content creation is the first development priority.** A self-hosted creator can turn a saved post into an illustrated carousel, a Reel or a Story sequence and transfer the exported files to Instagram. These workflows work with the creator’s own photos and clips before the operator configures a Meta application.

## Instagram-first milestones

The first two milestones cover creation and manual handoff. Follow the [ceramics carousel example](examples/instagram-carousel/README.md) or the [three-shot Reel and Story walkthrough](instagram-studio.md) to try them. The third milestone adds direct delivery of approved carousels and Reels to the existing single-photo destination. The editor, approval, worker and provider-protocol paths have local acceptance coverage. A real Instagram receipt for each new format remains outstanding. See the [Meta format limits](meta.md) and [capability inventory](porting-status.md).

The fourth milestone has a [weekly review workflow](client-review.md#review-an-instagram-week). The [browser scenario](../scripts/e2e/instagram-native-journey.spec.ts) uses a separate mobile guest session to approve a Reel and Stories, request a slide edit and revisit the same link after the editor replaces the carousel. This local test uses synthetic accounts and stops before publication.

The fifth milestone adds [Instagram results by format](publication-results.md#instagram-by-format), opt-in collection, a shareable period report and a path from a published post to its source. Local tests use synthetic media receipts and provider responses. A comparison against live Instagram Insights remains open alongside live delivery verification.

Milestone six covers [LinkedIn Pages and PDF carousels](linkedin.md).
The [series planner](examples/instagram-carousel/README.md#plan-four-formats-from-one-post)
turns one saved post into up to four independently editable projects in one
operation. The local scenario covers a photo upload, selection by keyboard,
reopening all four outputs and editing a carousel without changing the others.
A [mobile browser scenario](../scripts/e2e/instagram-carousel-journey.spec.ts)
takes an Instagram carousel through guest review, editorial approval and PDF
download. A connected Page can queue the document separately. Page analytics
use confirmed delivery receipts. The provider tests use simulated responses.
Live acceptance still needs an authorized Page, a real document receipt and
a matching [results check](publication-results.md#linkedin-page-analytics).

| Order | What the creator can do | Acceptance example |
| --- | --- | --- |
| 1. Create an Instagram carousel | Give Pubrick a source and brand rules. Build a cover, a sequence of slides and a caption. Edit slide copy, choose or replace images, reorder slides and export numbered images with the caption in one package. Offer an editable layout that works with uploaded photos. Make AI-generated visuals optional and show their cost when known. | A ceramics studio supplies two facts and its own photos. In a mobile-sized preview, the editor can see the whole sequence, spot an unsupported claim, fix one slide and reopen the saved work. The exported images match the approved order and crop. Changing one slide preserves the others. |
| 2. Prepare Reels and Stories | Turn the same source into a Reel script, shot list, on-screen text, caption and cover. Assemble a short Reel from the creator’s clips with editable captions. Make a Story sequence from selected photos or clips. Show which steps, such as adding native music or stickers, the creator finishes in Instagram. | A maker uses three clips for a process Reel. The exported video plays in portrait orientation and the subtitles stay readable. A three-frame Story exports in the reviewed order with a clear phone handoff. Both journeys work with supplied media. |
| 3. Deliver reviewed Instagram formats | Extend the existing native delivery flow format by format, starting with carousels, then Reels. Show the selected account and its supported delivery mode before approval. Keep the manual export available for Stories and other cases that require work in Instagram. | A changed asset or slide order requires fresh approval. A retry after an uncertain send cannot produce a duplicate. Record a live delivery receipt per advertised native format using an eligible test account, approved app permissions and a reachable HTTPS origin. Until then, label its evidence as local and ship the creation/export workflow independently. |
| 4. Review an Instagram week | Collect feed posts, carousels, Reels and Stories into one calendar view and one expiring client link. Preview the actual assets on a phone. Keep comments and decisions attached to the reviewed version of each item. | A guest approves two pieces and returns one slide for editing. On reopening the link, only the changed piece needs a new decision. An editor can distinguish reserved days, manual handoffs and scheduled deliveries. |
| 5. Learn from published content | Bring available Instagram insights back to the exact post and format. Show the metric definition, observation time and coverage. Let an editor reuse the source of a successful post to start another brief and share a period report. | Compare the stored values for a test publication with the provider response for the same period. An unavailable metric stays visibly unavailable. A self-hosted installation with no insights grant can still create, review and export content. |
| 6. Reuse the workflow across channels | Extend source-to-series creation and collection review to LinkedIn company Pages and PDF documents. Use the same brand sources, review rules and results model. Prioritise further destinations and public-comment inbox expansion after these workflows are usable. | An editor turns an approved Instagram carousel into a LinkedIn document, checks the company identity, edits the LinkedIn version independently and retains the Instagram approval. Record separate evidence for each delivery mode. |

The open-source and hosted editions share these milestones. Publish English-first setup instructions, a small reusable example with openly licensed assets, and the supported-format table alongside each released slice. Hosted beta operations can proceed in parallel when the domain, mail and operator access are available. Payments remain deferred.

## Instagram comments in the brand Inbox

The [Inbox workflow](instagram-inbox.md) covers confirmed photos,
carousels and Reels. Editors can start from Analytics or Inbox, resolve a
discussion and see it reopen on collection of new text. Optional comment
access is separate from Insights. [Telegram discussions](telegram-inbox.md)
retain their own account and reply controls.

Local evidence covers overlapping pages, expired access, an account change
during collection, workspace and brand separation, and mobile triage after
a reload. Replies and reversible moderation require a separate channel
switch. Local scenarios cover review, cancel, send, hide, restore, revoked
permissions and uncertain outcomes. The browser fixture uses a saved
comment and simulated receipts without a live token.

The [team triage](instagram-inbox.md#find-discussions-that-need-attention) workflow
has local mobile coverage. An editor finds unread comments by platform, checks a pending Instagram
reply on a resolved post and returns to the same filtered list. The
discussion stays resolved after inspection. For Telegram, the editor can
jump to a pending send even when other receipts fill the history.

**From a question to the next post.** A creator can [save a topic from
Inbox](topic-bank.md#save-a-question-from-inbox), edit the proposed title
and open the idea in the brand's topic bank. The mobile example turns a
question about firing temperature into a post idea about copper glazes.
Local checks cover simultaneous saves, changed text and an older topic
with activity outside the most recent 200 entries.

**Next validation** — compare the saved text and time with a known comment
on an authorized professional account. Repeat the read and check that a new
comment reopens the resolved discussion. After the live read, verify
separately authorized actions on test content. Permanent
deletion, automation and direct messages remain outside this milestone.

## How we decide what is ready before we have users

Use a repeatable scenario pack for product decisions while user feedback is unavailable. The [original product design](specs/0001-product-design.md), [UX research](ux-patterns.md) and [competitive parity specification](specs/0024-competitive-parity.md) provide comparison points. Use comparable tasks such as changing the order of a carousel or returning one item for edits. Evidence of demand and usability in the field remains an open question.

- **Exercise three roles.** A first-time studio owner turns photos and a source note into a carousel. A creator edits a Reel from supplied clips. An agency editor and a mobile guest review a week. Give each simulated novice a goal, input files and a fresh workspace. Let them navigate from visible labels. Repeat with a returning session, including an interruption during setup.
- **Check the content itself.** Keep expected source facts and forbidden inventions with each fixture. Inspect the caption, every rendered slide, hashtags, subtitles and exported files. Assess factual accuracy, brand voice, legibility, ordering and duplication. Compare actual rendering at phone size. A model’s score is only one recorded observation.
- **Keep release evidence reproducible.** Run deterministic fixtures locally on the integrated milestone. Record the revision, scenario, result and delivery mode. Capture lost work, misleading states, dead ends, time to first useful export and model latency separately. Use an opt-in real model smoke test for generation and a separately recorded live test for each native delivery claim. Recheck affected scenarios after a fix.
- **Update this roadmap as evidence changes.** Fix blockers that prevent the current end-to-end task before adding another format. Keep each milestone marked as planned until its acceptance example has evidence. When organic users appear, add their observed workflows alongside synthetic results and revisit the ordering.

## Shipped foundation and earlier plans

The [October competitive parity plan](plans/competitive-parity.md) and its [acceptance specification](specs/0024-competitive-parity.md) document the foundation for this roadmap. The sections below retain release history and longer-term context.

Competitive parity milestones 1 and 2 are implemented and locally accepted:
safe saved-content review, weekly publication slots, retained channel editing
and an atomic publication calendar. The combined built desktop/mobile journeys
passed; see the [core workflow evidence](verification/competitive-parity-core.md).
WordPress and personal LinkedIn native publishing and their credential lifecycle
are also implemented and locally accepted. Team assignments, saved-version batch
and mobile guest review, capability-based results/CSV and the supported public
Telegram discussion Inbox were integrated in `main` at `72c4527f`. See the
[native/team/results/inbox evidence](verification/competitive-parity-native-team-results.md)
for exact limits, local gates and browser repairs. Native Instagram, Facebook
Pages and Threads connections, approved public media, durable container readiness
and explicit recovery are implemented; see the [Meta acceptance evidence](verification/competitive-parity-meta.md).
Existing manual Instagram channels remain manual. Approved provider applications,
eligible accounts and a reachable public HTTPS origin remain live acceptance
prerequisites; this implementation does not announce live provider approval.

## Current position

| Original phase | Current implementation | Remaining scope |
| --- | --- | --- |
| P0 — foundation | Monorepo, CI, organizations, brands, channels, review queue, Docker Compose, basic publishing and documentation | Release maintenance and verification of future releases and schema upgrades |
| P1 — generation | Five-role generation, source repurposing, reviewed revisions/history, calendar, media/video, roles, Bluesky/Mastodon | Private inbox sources and transcription are extensions of the current bounded source import |
| P2 — inbound | Feeds, public/private Telegram monitoring, relevance, topic suggestions, hybrid knowledge retrieval, images, reviewed website-to-brand import | X integration and verified social-profile import; richer retrieval evaluation |
| P3 — feedback and automation | Activity/results, VK and Instagram metrics, comment analysis, draft Autopilot and digest, prompt revision observations, client review links, read API/MCP, scoped write API/MCP (integrated at `81b346fb`), webhooks, UTM | Controlled prompt experiments, stock media, additional Telegram decisions beyond rejection, measured scheduling signals, additional platform metrics |
| P4 — hosted SaaS | Tenant isolation, usage ledger, public site, verified registration/recovery, durable mail, sandbox subscriptions, plans and resource/dispatch admission | Real payment sandbox verification, operations and support; platform-paid AI is a later extension |
| P5 — platform breadth | Several platforms have explicit manual publication workflows | Verified native integrations and broader media formats |

The working reference functionality has been ported across the areas described
in the inventory. Remaining reference placeholders, design-only video flows,
unverified native VC.ru delivery, arbitrary feedback scores, and forced automatic
publication are not evidence of working functionality to reproduce. Human review
before delivery remains a product rule in both self-hosted and hosted modes.

## Iteration 1 — a reproducible open-source release

Goal: a new maintainer or user can install, try, upgrade, and recover Pubrick
without relying on undocumented developer setup.

Deliverables:

- Local real-browser journeys against a built stack: account/workspace creation,
  channel setup and verification, content editing/manual approval, worker delivery
  to an owned provider fixture, and organization switching.
  Keep external delivery/model calls mocked at their transport boundary. Run
  locally first; [issue #14](https://github.com/pubrick/pubrick/issues/14) does not
  authorize adding this expensive tier to every CI run.
  [Acceptance evidence](reviews/2026-10-02-public-issue-acceptance.md) records
  the self-hosted and hosted journeys, transport fixtures and remaining launch scope.
- Fresh-install and upgrade smoke checks with database migrations, correct
  browser origin, durable media storage, and readiness checks.
- Backup/restore instructions and a tested recovery path for database, media,
  and credential encryption keys.
- Versioned releases, a concise user-facing changelog, and source-linked multi-arch
  GHCR images for the existing API, worker, and web services.
- Clear self-hosting quick start, troubleshooting, support/contribution guidance,
  and a usable private security-reporting channel.

Acceptance: pass these journeys on a disposable installation; verify upgrade
and restore with fixture data; publish an explicitly versioned release whose
images and documentation refer to the same source revision. A local passing
build alone does not satisfy release acceptance. Image reproducibility here
means a recorded source revision and deployable digest; byte-identical rebuilds
require additional base-image and toolchain pinning.

Implementation progress: release image tooling, consistent Compose recovery,
security reporting and the production browser runner are implemented and
integrated in `main` at `474e28a4`. The built browser journey and native recovery
round trip passed locally. See the [verification record](reviews/2026-09-30-release-foundation.md)
for test scope and follow-up fixes. The current-schema hosted recovery extension also passed locally, including
rotated encryption keys, retained storage and billing receipts; see the
[recovery acceptance record](reviews/2026-09-30-hosted-recovery.md). The first public OSS beta,
[`v0.1.0-beta.1`](https://github.com/pubrick/pubrick/releases/tag/v0.1.0-beta.1),
was published on 2026-10-02 from reviewed source `e394ec7c`, merged through
PR #157 at `8db1a675`. All three public GHCR images share that version/source
and immutable multi-platform digests. Anonymous fresh installation, the
maintained browser journey and recovery passed on AMD64 (Docker Desktop
emulation) and native ARM64. A coherent source-built pre-release upgrade to the
registry image set and independent recovery passed on ARM64. This first release
has no published predecessor, and that upgrade had no database-source changes;
future published-to-published and new-schema upgrades require their own checks.
See the [release verification record](reviews/2026-10-02-first-public-beta.md)
for exact scope and the observed recovery failure still under investigation.
The offline release-asset validator checks the version/source/digest assignments
before [operator installation](releases.md#operator-installation).
Iteration 1 release acceptance is delivered for this version; it does not
establish external SaaS readiness or production capacity.

## Iteration 2 — common LLM providers

Extend the existing AI SDK resolver rather than adding a second gateway:
[issue #150](https://github.com/pubrick/pubrick/issues/150).

- Direct OpenAI, Anthropic, and DeepSeek BYOK adapters.
- Google Vertex as a separate credential mode, based on supported authentication.
- OpenAI-compatible endpoints with validated outbound network destinations.
- Explicit provider/model capabilities and consistent settings, error reporting,
  accounting, and unknown-cost handling.

Acceptance: credential replacement/testing, generation and metering work through
one pipeline; secrets never return to clients; unsupported embeddings/images or
structured output are stated explicitly. Provider support is not equivalent to
supporting every model and modality.

Direct OpenAI, Anthropic and DeepSeek adapters are implemented alongside Google
and OpenRouter. See [provider setup](llm-providers.md) and the
[foundation verification record](reviews/2026-09-30-hosted-foundation.md). Explicit workspace provider/model selection and revision-pinned run credentials
are implemented. Vertex (Express and service-account modes) and guarded public
OpenAI-compatible endpoints are also implemented. See the
[platform integration record](reviews/2026-09-30-hosted-platform.md) for the
local transport verification and capability limits; live provider access still
depends on valid operator credentials.

The existing local self-hosted installation has also been upgraded to the current
application artifacts and migrations. Its saved Google connection passed a real
provider probe through its saved proxy. See the
[local upgrade record](reviews/2026-10-01-local-upgrade.md) for the verification
scope and the unavailable interactive browser check.

## Iteration 3 — hosted SaaS beta (P4)

The owner confirmed the hosted paid service as a product direction on 2026-09-30.
Users should be able to use Pubrick without installing their own server.

Keep one open-source product and shared services. Cloud features should be
explicitly configured: an installation without billing configuration keeps its
self-hosted behavior and must not depend on a billing service to generate drafts.
Use a replaceable billing driver rather than coupling domain code to one payment
vendor. `packages/billing` now provides official-SDK sandbox and offline fixture
drivers. Application subscription storage, custom hosted organization routes,
resource quotas and physical model-call concurrency admission are implemented
in `main` at `474e28a4`. Encrypted durable authentication mail and manager-only
workspace data exports are implemented. The integrated hosted browser journey
passed against a disposable built stack with a fixture entitlement; this is not
checkout settlement. Real payment sandbox verification and deployment operations
remain required before a hosted beta is declared. The read-only
[operator status command](hosted-operations.md) is implemented in `main` at `81b346fb`; it reports bounded aggregate queue, subscription, cleanup and
physical-call facts and does not certify provider readiness.

Owner direction (2026-10-02): defer payment verification for now and prioritize
the public product/open-source website. Its English-first public routes explain
both deployment paths without advertising a live paid service. See
[website configuration](public-website.md). Real payment acceptance remains a
future launch gate, rather than a dependency of this website iteration.

Delivery slices:

1. **Hosted entry point:** public product site, sign-up/sign-in, workspace
   onboarding, and the first draft journey. State actual platform and AI limits.
2. **Plans and entitlements:** subscription lifecycle, seat/storage/concurrency
   limits, server-side admission, and clear usage screens. Client-side gating is
   not authorization.
3. **Payment integration:** checkout, verified/idempotent webhooks, reconciliation,
   cancellation and failed-payment states; validate with provider test mode before
   accepting live payments.
4. **AI funding:** BYOK subscriptions and/or included platform-paid AI credits.
   The initial offering is an owner decision. Platform-key calls need explicit
   routing and funding ownership, pre-dispatch reservations, durable settlement,
   failed-call accounting, and concurrency-safe admission. Estimated ledger costs
   must not be presented as exact invoices or hard charge caps.
5. **Hosted operations:** backups and restore drills, queue/database/provider
   monitoring, abuse controls, tenant data export/deletion, published support and
   data-handling policies, and a controlled beta before general availability.

Decisions before live launch: operating entity and payment-provider availability,
offered plans/limits, deployment region, and support/data retention policy. The
development beta uses BYOK with trials disabled; the commercial offering is
still unconfigured. Platform-paid AI is a later extension.
The remaining launch decisions are unresolved, not implementation promises.

Acceptance: an external user can register, activate a test subscription, create
and review a draft, inspect usage, change/cancel a plan, and export their data;
verified payment events and concurrent AI admission cannot grant duplicate or
unfunded usage. Self-hosted workflows remain usable with billing disabled.

## Later P3 and P5 work

After the release foundation and provider iteration, prioritize these against
observed usage and SaaS demand:

- Scoped write API/MCP for draft creation and generation; retain human delivery
  approval, explicit consent, idempotency, and auditable costs. Implementation
  and local acceptance are integrated in `main` at `81b346fb`, following the
  reviewed [v2 design](specs/0010-scoped-draft-write-api.md) and
  [execution plan](plans/scoped-draft-write-api.md).
  [Verification](reviews/2026-10-01-scoped-draft-writes.md) includes browser
  import/edit/revoke and native queued generation; main integration is complete.
- Recurring editorial plans and evergreen reuse before speculative best-time
  claims; collect evidence before suggesting optimal publication times.
  Finite weekly plans have passed local integration and built-browser acceptance
  and are integrated in main at `95065318` through PR #155. See the
  [design](specs/0011-recurring-editorial-plans.md) and
  [verification](reviews/2026-10-01-recurring-editorial-plans.md).
  Manual evergreen draft reuse has passed local composite integration and
  compiled browser acceptance and is integrated in `main` at `ffd8af41`. See the
  [user workflow](evergreen-draft-reuse.md) and
  [verification](reviews/2026-10-01-evergreen-integration.md).
- Telegram decisions follow the reviewed [design](specs/0013-telegram-draft-decisions.md).
  Setup/account-binding backend is pushed at `5855ca50`; settings, bounded
  retention and actor primitives have [focused evidence](reviews/2026-10-01-telegram-settings-retention.md).
  Atomic draft rejection is implemented with
  [focused native evidence](reviews/2026-10-01-telegram-callbacks.md).
  The compiled browser/API/worker journey, storage rollback and competing-editor
  checks passed. Mobile keyboard binding/revocation, native writer boundaries,
  actual janitor overlap and durable web status also passed. Binding admission,
  outbound sharing and combined capability limits passed with composite native
  evidence. Main integration is complete at `ffd8af41`; controlled live sandbox
  verification remains pending.
- Controlled prompt experiments, useful outcome attribution and retrieval
  evaluation; observational revision cohorts are not causal A/B results.
- Stock-media integration, additional measured platform metrics, and verified
  native publishing adapters. Do not promote unverified/manual integrations as
  native automation.

## Execution rules

Use coherent iterations. During implementation run focused checks; after
integration run the relevant full gate and independently review the combined
diff. Repeat checks only for affected code or a concrete remaining risk. Keep
English documentation and conventional commits. Preserve test-first bug
reproductions and the published authorization/accounting contracts. Record a
milestone as delivered only after its acceptance criteria are demonstrated.
