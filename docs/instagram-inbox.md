# Instagram comments in Inbox

A ceramics studio posts a carousel and a reader asks about firing temperature.
Open the post in **Analytics**, choose **Collect comments** and read the
question alongside the brand’s [Telegram discussions](telegram-inbox.md).
Choose **Reply**, check the studio account and the exact question, then
confirm the public reply. Use **Resolve collected discussion** when the team
has finished the conversation.

## Connect a professional account

1. Configure [Instagram Login](meta.md) and open **Channels** on the brand.
2. As an owner or admin, select **Read comments in Inbox** when connecting
   or reconnecting Instagram. Keep Insights selected if you use it.
   Approve the request in Instagram and check for **Comment access granted**.
3. Choose a photo, carousel or Reel published directly through Pubrick.
   The final media ID must belong to the connected account. A pasted URL,
   manual handoff, Story or pending upload cannot start a collection.

[Meta names the permission `instagram_business_manage_comments`](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-media/comments).
Pubrick starts with read access only. Publishing and Insights
do not require comment access. No Telegram account or AI key is needed.

## Find discussions that need attention

Open the brand’s **Inbox** and select **Instagram** in the platform list.
The filters apply to all saved discussions in this brand before paging.
**Back to inbox** restores the selected platform and tab. A refresh starts
at the newest matching discussion.

- **Unread** shows activity the team has yet to mark as read. Reading a
  discussion on screen leaves this flag alone.
- **Pending** shows sends and moderation attempts still in progress or
  awaiting confirmation. A discussion can be both **Resolved** and
  **Outcome pending**. Closing a discussion never confirms a reply.
- From **Pending**, open an Instagram discussion to see only the affected
  comments, even when newer comments fill the first page. **Show all
  comments** restores the full discussion and its usual controls.
- Use **Refresh list** to see a teammate’s changes. Switching tabs and
  refreshing the list read saved data only. **Choose a publication** lists
  eligible posts across platforms separately.

For example, the team resolved a discussion about a glaze before the reply
was confirmed. Select **Pending**, open the post and [check the outcome](#if-the-outcome-is-unclear).
After confirming the last outstanding action, return to **Resolved** to
find the same discussion and its saved result.

![The mobile Pending tab showing a resolved Instagram discussion with an unconfirmed outcome](examples/instagram-carousel/inbox-triage.png)

## Plan a follow-up post

Choose **Save as topic** beneath a complete comment in the full discussion.
Review the title and remove personal details. **Save topic** adds an idea
to this brand's [topic bank](topic-bank.md#save-a-question-from-inbox).
Use **Open topic** to continue there. A saved comment works even when
the account is disconnected or replies are disabled.

## Reply and moderate

In the brand’s **Channels**, an owner or admin can choose **Allow replies
and moderation** on a connected Instagram account with comment access.
This setting is off on upgrade and resets on reconnect or disconnect.
Choose **Disable replies and moderation** to prevent new actions. A request
already approved for dispatch may still complete.

Owners, admins, members and editors with brand access can take these
actions. Authors can read and triage. If you collected comments
before upgrading, collect them again to refresh their visibility.

1. Choose **Reply** under a visible comment. Write up to 1,000 characters.
   Choose **Review sender and reply**, check the account, original question
   and public response, then **Send reply**. Cancel to continue editing.
2. Choose **Hide** to hide a comment or **Show** to restore it. Review the
   account and comment before confirming. Pubrick checks Instagram’s
   visibility flag afterward. [Meta documents an exception for the account
   owner’s own comments](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-comment)
   which can still be displayed on the owner’s media.
3. Check the latest action beneath the comment. Instagram confirmation
   means the provider returned a reply ID or confirmed the visibility flag.
   Read and resolved badges describe the team’s local workflow.

[Instagram replies](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-comment/replies)
are public. Pubrick requires a top-level comment with complete text and
known visibility. You must show a hidden comment before replying. Pubrick
checks the live media ID, text and visibility before dispatch. If the
comment or account changed, collect again and review the current version.

![Mobile confirmation showing the sending account, original question and public Instagram reply](examples/instagram-carousel/instagram-reply.png)

### If the outcome is unclear

Reload the saved discussion before taking another action. Pubrick records
the attempt before sending and never retries automatically. A pending
attempt blocks new actions on that comment. If the server was interrupted
during dispatch, allow two minutes and reload.

Open Instagram from the sending account and check the reply or visibility.
Use **Review outcome** only when you can verify the result. Confirm your
inspection, then choose **Applied** or **Not applied**. This records your
decision locally. It sends nothing to Instagram. If you cannot tell,
leave the action pending. Collect again to refresh visibility after
settling a moderation attempt.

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
the provider identifiers in the workspace. Workspace exports include these
records and the action history with reviewed text, sender, actor, outcomes
and available reply IDs. Long comments are shortened and flagged. Continuation
cursors are encrypted and excluded from exports. Provider pagination URLs
are discarded.

This is a manual snapshot. Pubrick does not import nested replies or direct
messages, delete comments, synchronize in the background or reconcile deletions.
Saved text can outlast the original comment. The comment count in Insights is a separate measurement.

## Verification

The local API tests use simulated provider responses. The mobile browser
journey in `scripts/e2e/instagram-native-journey.spec.ts` uses a synthetic
saved comment and an account without a token. The action scenario intercepts
the local API with synthetic receipts. Live acceptance is pending.
On an authorized professional account, compare a known top-level comment
and its timestamp with Instagram, collect twice, resolve the discussion
and collect again after another comment arrives. Record the format and
outcome without sharing usernames, tokens, comments or provider cursors.

Only after an authorized read and separate approval for live actions,
use a designated test comment on the account’s own media. Verify exactly
one public response, hide a test comment from another account, confirm its
visibility and restore it. Never use a real customer conversation as a fixture.
