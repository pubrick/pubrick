# Native Meta publishing

Pubrick has separate native destinations for Threads, Instagram professional
accounts and Facebook Pages. Existing **Instagram manual** channels stay manual;
connecting a native account never converts them or changes their history.

## Supported content

| Destination | Reviewed format | Initial limits |
| --- | --- | --- |
| Threads | Text | 1–500 characters |
| Instagram automatic · photo | One JPEG and optional caption | Up to 8 MB, 320–1440 px wide, aspect ratio 4:5–1.91:1 |
| Instagram automatic · carousel | 2–10 rendered JPEG slides in the saved order | Each slide is 1080 × 1350 and up to 8 MB |
| Instagram automatic · Reel | One rendered portrait MP4 with its saved caption | 720 × 1280, H.264/AAC, 3–150 seconds, up to 96 MiB |
| Facebook Page | Text | 1–4096 characters (Pubrick's current saved-text limit) |

Instagram captions allow up to 2200 characters, 30 hashtag markers and 20 mention markers. Pubrick renders carousel text into the slides and on-screen Reel text into the video before review. Stories use the [manual export](instagram-studio.md).

## Prepare and publish from the editor

1. Connect the brand’s **Instagram · automatic** professional account and select that channel when creating the post. A post may also have destinations with their own media.
2. Open **Instagram carousel** or **Reels and Stories** on the saved post. Edit and save the project. Select the destination under **Instagram account**, then choose **Prepare for approval**. This saves the finished media and caption for that destination.
3. In the channel preview, check the account and caption. Inspect the numbered slides or play the finished Reel. Saving a newer project version makes the previous preparation stale. Prepare it again and review the new preview.
4. Choose **Publish now** or schedule the reviewed post. Once Instagram confirms publication, the channel’s delivery record contains the published media ID. Only the carousel parent or the finished Reel can produce that receipt.

For a single photo, use the post’s cover and ordinary channel approval. To switch a prepared carousel or Reel back to that flow, choose **Use single photo instead**, then review the cover and caption. For a manual Instagram destination, [download a carousel](examples/instagram-carousel/README.md) or [transfer a Reel or Stories](instagram-studio.md).

Workspace editors can review the prepared formats in the content editor and authenticated batch review. Clients can inspect the same rendered carousel or Reel through a [single post or weekly review link](client-review.md). Preparing a new version invalidates the previous decision for that post. Update it in the week or issue a new single-post link before requesting approval again.

## Configure a server

Set a canonical public HTTPS `PUBLIC_ORIGIN` in the repository's `.env` for
Docker Compose. The API receives it as `BETTER_AUTH_URL` and `WEB_ORIGIN`;
the worker also receives `WEB_ORIGIN`. These origins must agree. A provider
must be able to reach the callback and Instagram image origin. Localhost
fixtures do not establish that external reachability.

Configure each provider independently, leaving both values blank to disable it:

| Provider | Confidential application environment | Fixed callback path |
| --- | --- | --- |
| Threads | `THREADS_CLIENT_ID`, `THREADS_CLIENT_SECRET` | `/en/connections/meta/threads` |
| Instagram Login | `INSTAGRAM_CLIENT_ID`, `INSTAGRAM_CLIENT_SECRET` | `/en/connections/meta/instagram_native` |
| Facebook Login | `FACEBOOK_CLIENT_ID`, `FACEBOOK_CLIENT_SECRET` | `/en/connections/meta/facebook_page` |

Set each configured pair on **both API and worker**, then restart them. These
are server application credentials, not workspace access tokens and never
browser `NEXT_PUBLIC_*` variables. A missing pair disables that provider;
a half-configured pair or incompatible origin refuses startup. Graph transport
is pinned to `META_GRAPH_API_VERSION=v26.0`; Threads uses its independent API.

The provider application needs its product, registered callback, approved
permissions and eligible real accounts. Pubrick's fixtures cannot grant app
review or production access. Required grants are:

- Threads: `threads_basic`, `threads_content_publish`.
- Instagram Login: `instagram_business_basic`, `instagram_business_content_publish`.
- Facebook Page: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`,
  plus the current Page `CREATE_CONTENT` task.

Instagram Login uses an eligible professional account without requiring a linked
Facebook Page. Facebook Page discovery is bounded; the user explicitly chooses
one verified eligible Page. Pubrick never connects the first Page automatically.

### Optional Instagram comment access

For [Instagram comments in Inbox](instagram-inbox.md), enable
`instagram_business_manage_comments` in the Instagram app and obtain the
access level required for the accounts you serve. Owners and admins can
select **Read comments in Inbox** independently of Insights.

The channel starts in read-only mode. Migration `0147` adds a disabled
switch for replies and moderation, nullable comment visibility and durable
action receipts. Drain older API instances before enabling actions. The
new unique index on messages can take time on large workspaces. Recollect
comments to get their visibility. For rollback, disable actions, finish
or reconcile in-flight operations, and preserve the receipt table. Restore
a compatible API and web build together.

When upgrading, drain every older API instance and finish all in-flight
OAuth callbacks before starting the first new API instance. An older callback
can otherwise restore permissions that the account owner did not request.
Migration `0146` expands the Inbox tables, validates existing rows and builds
indexes. Allow time for table locks on large installations. It removes any
earlier unsolicited comment grant from the channel’s recorded permissions
without rewriting its encrypted credentials. Reconnect to opt in. Keep web
and API versions together because Instagram discussions have no Telegram URL.

## Connect, renew and disconnect

Open a brand's Channels section, choose the native destination and select
**Connect account**. The provider screen supplies the actual grants and identity.
Pubrick validates the returned state against the current user, session,
workspace, brand, configured application and original channel intent.
Authorization and Page selection are single-use and expire after ten minutes.
No endpoint accepts pasted Meta tokens.

The channel shows its account, access expiry and connection state. Use
**Reconnect** to renew the same destination. A different account or Page needs
a new channel. **Disconnect** invalidates the current credential generation;
saved content, schedules and receipts remain. Pending work cannot publish with
disconnected, expired or mismatched application credentials.

Tokens are encrypted, never returned to the browser and never put in queue
payloads. Changing the server application requires reconnecting its channels.
Pubrick does not promise unattended token renewal: reconnect when access expires.

## Publication and recovery

Approve the actual saved text and image. Threads and Instagram first prepare
a nonpublic container, retain its identity, then wait through durable queue
checkpoints. Readiness does not create another attempt. The worker rechecks
the saved content, destination, credential generation, application and live job
authority before preparation and final publication.

Instagram receives a short-lived URL for each exact approved asset. Fetches check the stage, attempt, tenant, destination, credentials, saved revision and file identity. Reel downloads support range requests. The private media library stays authenticated.

For carousels, Pubrick creates a private container for each JPEG and supplies their IDs in order when creating the parent. For Reels, it supplies the rendered MP4 to a Reel container. The worker retains the parent or Reel container, polls its status and asks Instagram to publish only after readiness. An interrupted or uncertain preparation requires explicit recovery. A newly edited project cannot reuse an old approval.

A container ID is **not** a published post ID. The content screen lists retained
preparation phases and their container IDs separately from publication receipts.
If a nonpublic preparation cannot be confirmed, an editor can inspect the exact
saved attempt and choose **Discard** in Meta preparation, acknowledging possible provider
quota use. Discarding preserves its evidence and only cancels that checkpoint;
it does not approve content, create a new attempt or send a request. Review and
approve the saved content separately to try again. Active jobs, live leases,
newer attempts and final publication evidence refuse this action.

An uncertain final request uses the
existing unknown-outcome recovery: inspect the provider before deciding whether
to retry. Confirmed late receipts retain their original claim and cannot
overwrite a newer human resolution. Publishing a container never retries
automatically after an uncertain answer.

## Protocol references and acceptance

The carousel parent receives the ordered child container IDs as one comma-separated string. For native Reels, the encoder places the MP4 metadata before the media and omits edit lists. See [Instagram content publishing](https://developers.facebook.com/documentation/instagram-platform/content-publishing) and [Meta’s Reel specifications](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media#reels-specs).

Provider research and exact official references are recorded in
[the Meta lifecycle specification](specs/0026-meta-publication-lifecycle.md),
including Instagram Login, Threads token inspection and Page task checks.
The OAuth flow reuses `oauth4webapi`; publication reuses Pubrick's bounded
guarded transport rather than the advertising SDK's token-bearing query strings
and crash reporter.

Local acceptance uses synthetic provider transport, real PostgreSQL authority
and scoped HTTP requests. A live application, approved eligible accounts,
reachable HTTPS callback/media origin and actual provider receipts remain
separate external acceptance prerequisites. No fixture success is advertised
as real provider publication.

## Instagram Insights

For [post results](publication-results.md#instagram-by-format), the Instagram
Login application also needs `instagram_business_manage_insights`. See
[Meta’s media insights reference](https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media/insights).
This permission is optional for publishing.

When upgrading multiple replicas, drain old API instances before applying
migration 0141 so older OAuth callbacks cannot restore unsolicited permissions.

In the brand’s **Channels**, open **Instagram insights**, check **Request
access to post metrics**, then connect or reconnect the same professional
account. Look for **Insights permission granted** before enabling automatic
metrics. Existing publishing-only connections need this explicit step, even
if the provider previously returned extra permissions. Reconnect without
the option to stop using Insights in Pubrick.

To verify a deployment, use an existing confirmed native receipt, record the
check time and compare the stored counters with the lifetime response for
the same final media ID. Do not compare a carousel with a single slide.
Record absent fields as unknown. The repository tests use synthetic responses
and do not establish live account access.
