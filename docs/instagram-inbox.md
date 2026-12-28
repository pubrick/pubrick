# Instagram comments in Inbox

A ceramics studio posts a carousel and a reader asks about firing temperature.
Open the post in **Analytics**, choose **Collect comments** and read the
question alongside the brand’s [Telegram discussions](telegram-inbox.md).
After answering in Instagram, choose **Resolve collected discussion** in Pubrick.

## Connect a professional account

1. Configure [Instagram Login](meta.md) and open **Channels** on the brand.
2. As an owner or admin, select **Read comments in Inbox** when connecting
   or reconnecting Instagram. Keep Insights selected if you use it.
   Approve the request in Instagram and check for **Comment access granted**.
3. Choose a photo, carousel or Reel published directly through Pubrick.
   The final media ID must belong to the connected account. A pasted URL,
   manual handoff, Story or pending upload cannot start a collection.

[Meta names the permission `instagram_business_manage_comments`](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-media/comments).
Pubrick uses it only to read comments on request. Publishing and Insights
do not require comment access. No Telegram account or AI key is needed.

## Return to a conversation

- In **Inbox**, use **Choose a publication** to find a post. **Collect comments**
  requests up to 50 top-level comments. The first collection creates one
  discussion for that publication. **Open comments** in Analytics takes you
  directly to the saved discussion.
- **Reload saved discussion** and **More saved messages** read local data.
  **Collect comments** starts again with the newest page from Instagram.
  **Collect older window** requests the next page. After reconnecting,
  collect the newest page before requesting older comments.
- **Mark comments as read**, **Resolve collected discussion** and **Reopen**
  change the team’s shared status in Pubrick. A newly collected or changed
  comment reopens the discussion. Collecting unchanged text twice does not
  add a second copy.
- If access expires, the team can still read saved comments. Reconnect the
  original account to fetch more. If another editor collected messages while
  you were reading, reload before changing the status.

![Mobile Inbox showing a saved question and the option to restore Instagram access](examples/instagram-carousel/instagram-inbox.png)

## Data and limits

Pubrick keeps readable text, a timestamp, the username when available and
the provider identifiers in the workspace. These records are part of workspace
exports. Long comments are shortened and flagged. Continuation cursors are
encrypted and excluded from exports. Provider pagination URLs are discarded.

This is a manual snapshot. Nested replies, direct messages, moderation,
outgoing replies, background sync and deletion reconciliation are outside
this workflow. Saved text can outlast the original comment. The comment
count in Insights is a separate measurement.

## Verification

The local API tests use simulated provider responses. The mobile browser
journey in `scripts/e2e/instagram-native-journey.spec.ts` uses a synthetic
saved comment and an account without a token. Live acceptance is pending.
On an authorized professional account, compare a known top-level comment
and its timestamp with Instagram, collect twice, resolve the discussion
and collect again after another comment arrives. Record the format and
outcome without sharing usernames, tokens, comments or provider cursors.
