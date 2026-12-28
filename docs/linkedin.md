# LinkedIn profiles, company Pages and PDF carousels

Pubrick publishes approved text to profiles and company Pages. A connected
Page can also publish a PDF carousel. Manual PDF export works without OAuth.

## Prepare a PDF carousel

1. Open a post and choose **Edit LinkedIn PDF**. The first time, Pubrick copies
   the most recently saved Instagram carousel, including its photos and order.
   Save Instagram edits first if you want to carry them over. If there is no
   saved carousel, the editor starts from the post title and body.
2. Enter a document title and choose a connected **Company Page** by name and ID,
   or leave **Choose on LinkedIn** for a manual destination. Saving a Page
   does not schedule a post.
3. Edit the LinkedIn text and preview each slide. Pubrick supports 2–10 portrait
   slides, up to 140 characters per slide, a 58-character document title and
   2,200 characters of accompanying text. These are editor limits. The PDF
   contains one rendered image per page. The caption stays separate.
4. Choose **Save PDF version**. An editor or another team member with approval
   rights can then **Approve PDF**. Saving changes requires fresh approval.
   Instagram approval and the original slides stay intact. Changes to Instagram
   after the first PDF save do not overwrite the LinkedIn copy.
5. For client sign-off, choose **Create PDF review link** or add the saved
   PDF to **Review week** alongside Instagram posts. Guests can read the caption,
   see the selected Page and comment on individual pages. The link applies to
   this version only. While active, it requires guest approval before download,
   copying the caption or publishing. A guest decision never publishes a post.
6. For a connected Page, add post text, choose **Publish to LinkedIn**, check
   the Page name, numeric ID, title and caption, then confirm **Publish now**.
   Pubrick queues a separate post. **View delivery status** opens that post,
   including the exact PDF sent to the queue. A second click opens the same
   delivery. The original Instagram destinations remain unchanged.
7. For manual delivery, choose **Download PDF** and **Copy post text**. In
   LinkedIn, confirm the posting identity, attach the PDF and paste the text.
   A manual download creates no publication receipt.

The server uses the same slide renderer for saved previews, guest review and
PDF generation. Keep fonts consistent across API replicas. Pubrick accepts
files up to 25 MB. Each queued version counts toward workspace media storage.
To change a queued version, stop the delivery if possible, then edit and approve
a new version on the source post. Changing the source cannot recall a queued job.
Reconnect a disconnected Page or explicitly select another destination and
approve the change. Pubrick never falls back to a personal profile.

## Page results

An owner or administrator can enable [Page analytics](publication-results.md#linkedin-page-analytics)
on a connected channel and optionally allow daily refresh. Results and CSV
exports keep impressions separate from views. A display of a post tells you
nothing about how many pages of the document someone read.

## Operator setup

1. Enable **Sign In with LinkedIn using OpenID Connect** (`openid profile`).
   For individual profiles enable **Share on LinkedIn** (`w_member_social`).
   For company Pages request Community Management API access with
   `rw_organization_admin` and `w_organization_social`. LinkedIn controls access
   to these products. A profile grant alone cannot authorize a Page.
2. Serve Pubrick at a canonical public HTTPS `PUBLIC_ORIGIN`. The API's
   `BETTER_AUTH_URL` and `WEB_ORIGIN` must identify that same root origin.
3. Register exactly `https://your-domain/en/connections/linkedin` as an authorized
   redirect URL in the LinkedIn application. All four UI languages use this fixed
   callback, then return to the language saved when authorization started.
4. Set `LINKEDIN_CLIENT_ID` and `LINKEDIN_CLIENT_SECRET` together in the server's
   `.env`, and restart both API and worker. Compose passes both values to these
   services. Do not use `NEXT_PUBLIC_*` variables or put application secrets in
   the browser. Leaving both unset keeps LinkedIn disabled and other channels
   available.

## Connect, reconnect and disconnect

An organization owner or admin opens a brand's channel form, chooses LinkedIn,
names the channel and chooses a profile or company Page. For a Page, enter its
[numeric organization ID](https://www.linkedin.com/help/linkedin/answer/a526593)
before connecting. LinkedIn returns to Pubrick, which
validates OAuth state, OIDC nonce and identity, then checks the application's
publishing grant through token introspection. Page connections also require
the acting member's `ORGANIC_SHARE_CREATE` permission for the chosen organization.
Pubrick looks up the Page name using the ID returned by LinkedIn.

The channel shows the account, expiration and connection state. **Reconnect**
renews authorization for the same profile or Page. A different destination
requires a new channel. Reconnecting preserves the destination of existing
scheduled content. Concurrent reconnects and disconnects use a saved credential
generation, so an older callback cannot overwrite a newer connection.

**Disconnect** removes the locally encrypted credentials. Scheduled jobs,
adaptations and publication receipts remain. A post already being sent may finish;
disconnecting cannot revoke an HTTP request that has already left the worker.
Disconnect does not revoke LinkedIn's application authorization. The account owner
can also revoke access in their LinkedIn account settings.

Tokens and any provider-issued refresh token are encrypted as one credential bag.
Pubrick exposes only bounded account, scope, expiration and lifecycle metadata.
There is no silent refresh: expired or revoked access requires **Reconnect**.
A rejected grant is shown as requiring reconnection; an inconclusive provider
check is not evidence that an otherwise current token was revoked.

## Delivery and recovery

Before each send Pubrick rechecks the application grant, acting member and,
for Pages, the organization permission and identity. The worker also verifies
the credentials, destination and live send claim immediately before creation.
Text delivery uses three provider requests for a profile and five for a Page.
For documents the worker also initializes an upload, uploads the PDF, checks
processing up to four times and rechecks authorization before creating the post.
Each request has a 30-second deadline. No database transaction stays open while
waiting for LinkedIn.

A confirmed `201` receipt with a valid `x-restli-id` identifies the published post.
An accepted but unconfirmed state retains that receipt for manual resolution.
A timeout after create, a lost receipt or an ambiguous server failure is an
unknown outcome: Pubrick does not automatically create the post again.

Authorization requests expire after ten minutes and are consumed before code
exchange. An interrupted exchange requires a fresh request. Pubrick rechecks the
current session, organization and manager membership after the provider replies,
before retaining credentials. Failed callbacks offer a route back to brands,
without retrying a one-use code.

## Protocol choices and acceptance limits

OAuth uses maintained [`oauth4webapi`](https://github.com/panva/oauth4webapi)
3.8.8. The confidential server web flow uses random state, OIDC nonce and the
application secret. LinkedIn documents PKCE separately for enabled native apps
with a loopback redirect; Pubrick does not add undocumented PKCE parameters to
the web flow. ID token claims and nonce are validated by the library and userinfo
must match the validated subject. The token comes directly from the fixed HTTPS
token endpoint; Pubrick does not claim a separate local JWT signature check.

Automated coverage uses local fixtures and real database transactions. A live
approved application and account must confirm provider nonce echo, scope
availability and a real publication receipt before an operator advertises this
connection as validated for their installation. A missing nonce fails closed.

Official references:

- [Server authorization code flow](https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow)
- [Native PKCE flow](https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow-native)
- [OpenID Connect identity](https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/sign-in-with-linkedin-v2)
- [Token introspection](https://learn.microsoft.com/en-us/linkedin/shared/authentication/token-introspection)
- [Organization authorizations](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-authorizations/organization-authorizations)
- [Organization lookup](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-lookup-api)
- [Documents API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/documents-api)
- [Organization share statistics](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/share-statistics)
- [Posts API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api)
- [OIDC ID token validation](https://openid.net/specs/openid-connect-core-1_0.html#IDTokenValidation)
