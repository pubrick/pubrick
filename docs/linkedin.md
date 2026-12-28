# LinkedIn profiles, company Pages and PDF carousels

Choose the delivery mode before you start. Pubrick can publish approved public
text through OAuth. For a PDF carousel, download the file and upload it yourself.
PDF export works without a LinkedIn application.

## Prepare a PDF carousel

1. Open a post and choose **Edit LinkedIn PDF**. The first time, Pubrick copies
   the most recently saved Instagram carousel, including its photos and order.
   Save Instagram edits first if you want to carry them over. If there is no
   saved carousel, the editor starts from the post title and body.
2. Enter a document title and choose a connected **Company Page** by name and ID,
   or leave **Choose on LinkedIn** for a manual destination. This selection is a
   reminder for the person uploading the file. It never schedules a post.
3. Edit the LinkedIn text and preview each slide. Pubrick supports 2–10 portrait
   slides, up to 140 characters per slide, a 58-character document title and
   2,200 characters of accompanying text. These are editor limits. The PDF
   contains one rendered image per page. The caption stays separate.
4. Choose **Save PDF version**. An editor or another team member with approval
   rights can then **Approve PDF**. Saving changes requires fresh approval.
   Instagram approval and the original slides stay intact. Changes to Instagram
   after the first PDF save do not overwrite the LinkedIn copy.
5. Choose **Download PDF** and **Copy post text**. In LinkedIn, confirm the
   posting identity, start a document post, attach the PDF, enter the title
   and paste the text. A download creates no publication receipt in Pubrick.

If a selected Page is disconnected, reconnect it or explicitly choose another
destination and save for approval. A lost permission never switches the author
to a personal profile. Guest collection approval, automatic PDF upload, LinkedIn
analytics, inbox access and automatic token refresh are outside this workflow.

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
Profile delivery uses three provider requests and Page delivery uses five.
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
- [Posts API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api)
- [OIDC ID token validation](https://openid.net/specs/openid-connect-core-1_0.html#IDTokenValidation)
