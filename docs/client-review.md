# Client review links

Pubrick can ask an external client to review a saved draft without creating a
workspace account. A workspace owner or admin opens the draft, creates a review
link, and copies it immediately. The link is shown once. Send it through a
channel you trust; anyone who has it can submit the guest decision.

For a post, the guest page shows the saved master copy, channel versions, and selected
cover or video, plus inline illustrations with their saved positions, alternative
text, and captions. It records **Approve draft** or **Request changes** (with a required
comment). This does not publish or schedule the draft. Workspace members can
see the decision and comment on the draft page; the editor can refresh that
status after the client responds. Only a workspace member can take the final
publication action.

## Review an Instagram week

1. Save each post and its channel versions. For a carousel or Reel, [prepare the media for approval](meta.md#prepare-and-publish-from-the-editor) on a connected Instagram destination. For Stories, save a [Story project](instagram-studio.md) on a post with a manual Instagram destination.
2. As a workspace owner or admin, select one to ten unsent Instagram posts from the same brand in **Content**. Open **Review week**, choose a week and assign a day to each post. Several posts can share a day. The calendar uses Monday through Sunday and shows only posts loaded in the queue. Scheduled times use your browser’s time zone.
3. Choose **Include Stories** for each sequence you want to share. Pubrick renders the saved frames in order and stores the resulting JPEG and MP4 files against the workspace media allowance. Guests see the Story caption and the manual post text separately. Production notes stay private.
4. Check **all saved channel versions** before sharing, including destinations outside Instagram. Choose **Create week link** and copy the private URL immediately. A reservation holds a day for review only. **Scheduled** means a delivery time has been set separately. **Manual handoff** still requires someone to post in Instagram.
5. The client opens the link on a phone or desktop and reviews each post separately. They can select a numbered slide or frame to include its number in a comment. A request for changes needs a comment. Each guest decision applies to the whole post.
6. To revise one post, save the changes and prepare any changed carousel or Reel again. Choose **Update in week** in the post editor. The client can reopen the same URL. Earlier approvals on the other posts remain in place. The original expiry still applies.

A post and its LinkedIn PDF can each have one active review. **Revoke week link** closes access to the entire week, including its media. To start over after expiry, revoke the existing review before sharing again. Rendered Story files can be removed from the media library when the link expires or is revoked.

For self-hosters rotating `APP_ENCRYPTION_KEY`, keep previous keys in the key ring until outstanding week links expire. Pubrick uses the key ring to recover the individual post links from the week invitation. The database stores hashes of the links.

## Review a LinkedIn PDF

1. Save a complete document in the LinkedIn editor. Check the caption, page order and destination, then choose **Create PDF review link** to share it alone. Copy the private URL immediately.
2. To share several items together, open **Content → Review week** instead. Choose saved PDFs from the list, optionally select Instagram posts from the queue, and assign review days. One week holds up to ten items from one brand. Selecting both a PDF and its original post counts as two items.
3. Guests see the document title, revision, selected LinkedIn Page (if any), caption and rendered pages. They can select a page number to reference it in a comment. A PDF link alone gives no access to the original post, channel versions or uncropped photos.
4. Choose **Refresh client response** in the editor to see feedback. An active PDF review requires client approval for that exact revision before handoff. The team must still approve the document internally. A guest decision never publishes anything. Once a version enters the publication queue, save a new version before requesting a new decision.
5. Saving a new version or changing the destination requires a new decision. Check the document and Page, then choose **Update in week** to keep the invitation URL. **Revoke week link** closes the entire collection. An independent link for the original post stays open.

## Scope and lifecycle

- The link is a random bearer capability. Pubrick stores its hash, not the
  plaintext token. It expires after 72 hours by default, can be revoked by an
  owner or admin, and can be replaced with a new link.
- Post approval applies to the exact saved master, channel texts, channel selection,
  cover/video and inline illustrations shown to the guest. A change to that
  material closes that version and calls for a new review. Inline image bytes are
  served only through the same live review capability; other workspace media
  cannot be retrieved through it. The workspace editor must still resolve
  image placements marked for review before internal approval. Local unsaved
  edits are not part of the preview.
- An open post link holds back internal approval. A client approval permits the
  usual internal review gate; a request for changes does not. A recorded
  approval stays valid after the link expires while the saved draft is
  unchanged. Revoke or replace an unanswered expired link before publishing.
  A changed draft needs a new approval or explicit revocation.
- A link records a guest verdict, not a verified identity. Confirm the intended
  recipient through your normal client communication channel.

The guest route sends no workspace credentials. Its HTML and API responses are
not cached or indexed, and the page uses a no-referrer policy. Treat the URL as
sensitive: do not put it in public documents, analytics events, or issue reports.
Self-hosters should redact review paths in reverse-proxy access logs, since the
capability appears in the URL.

See [the product design](specs/0001-product-design.md) for the overall human
approval gate and [self-hosting](self-hosting.md) for the deployment setup.
