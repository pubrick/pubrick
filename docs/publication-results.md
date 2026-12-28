# Publication results

The brand's Results screen provides 7-, 30- and 90-day receipt periods,
an optional channel filter, chronological pagination, an equal-length previous
period and CSV export. VK, native Instagram and LinkedIn company Pages support metric collection.
Connecting Instagram for publishing alone leaves collection off.

## Instagram by format

1. An owner or admin can [request Instagram Insights](meta.md#instagram-insights) when connecting a professional account. For an existing channel, reconnect the same account with the option checked.
2. Open **Brands → Results**, choose a period and optionally filter by account. Select **Check metrics** on a published post. A successful response updates the saved observation. A manual check is limited to once every 15 minutes per post. Opening Results never requests data from Instagram.
3. Switch between views, likes, comments and shares under **Instagram by format**. The report groups photos, carousels and Reels by the version sent. A carousel contributes one parent post. The period selects posts by receipt time. Counts cover each post’s lifetime through its last observation.
4. Choose **Copy report** to share totals, coverage and stale counts for the selected period across all pages. When clipboard access is unavailable, select the report text and copy it manually. For individual posts, **Export CSV** includes an `instagram_format` column.
5. Choose **New brief from source** to preview the current saved source. If that source is unavailable, Pubrick offers the saved master when eligible. Empty, archived or overlong material cannot start a brief. Opening the preview makes no model call.

![Mobile report with 64 views for a carousel, 38 for a photo and 96 for a Reel](examples/instagram-carousel/instagram-results.png)

This [ceramics studio example](examples/instagram-carousel/README.md) uses
synthetic observations for one post of each format. Compare coverage before
drawing conclusions from the averages.

For example, if two carousels recorded 40 and 0 views and a third returned no
view count, the average is 20 views across two measured posts. Coverage is 2/3.
Views may include repeats. Likes, comments and shares are separate interaction
counts. None of these metrics represents unique viewers.

The collector uses the final media ID from a confirmed native delivery to the
same account. Manual confirmations, Stories, preparation containers and child
slides cannot be refreshed. No Instagram login is needed to edit or export.
A removed channel keeps its attributable history without a refresh action.

Automatic checks are optional. An owner or admin can change **Metrics** on
the channel. Each hourly scan considers receipts from the last 90 days and
queues up to 500 eligible posts across Instagram, LinkedIn and VK. Instagram and LinkedIn checks
wait 24 hours after success or one hour after an unavailable or failed read.
Disabling the setting stops queued reads and discards results still in flight.
Disconnecting or reconnecting without Insights turns automatic checks off.

## LinkedIn Page analytics

1. Connect a [company Page](linkedin.md). In the brand’s **Channels**, an owner or admin can choose **Enable Page analytics**. Publishing alone leaves collection off. Pubrick uses the existing `rw_organization_admin` permission. LinkedIn requires a Page administrator for reporting and may deny access even when the member can publish.
2. Open **Results** and select **Check metrics** on a confirmed Page post. A check uses the exact share or UGC post ID returned by LinkedIn, including document posts. Personal profiles, manual confirmations and receipts older than 12 months are ineligible. A manual check is limited to once every 15 minutes per post.
3. Choose **Enable daily checks** to include this Page in the hourly scan described above. Disabling Page analytics or disconnecting the Page also stops automatic checks. Existing observations stay visible.

[LinkedIn’s organization share statistics](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/share-statistics)
cover organic activity. **Impressions** count displays of the post, including repeats.
The CSV column `impressions` is separate from `views`. Neither is a measure of PDF
opens. The other counters show likes, comments and shares. Missing rows, negative
net organic likes and unsupported values remain unknown. Opening Results reads
saved data without contacting LinkedIn.

## What a period means

The cohort contains receipts whose current status is `published`, including
explicit human confirmations. Dates use the receipt's persisted creation time
(`recordedAt`), not an inferred provider publication timestamp. A worker claim
can have been recorded before its eventual confirmation. Failed, uncertain,
partial and in-flight records do not contribute to publication results.

The HTTP query accepts UTC bounds with exactly three fractional digits, such
as `2026-09-01T00:00:00.000Z`. Windows are half-open: `from` is included and
`to` is excluded. A window spans at most 93 days. The previous cohort occupies
the adjacent window of exactly the same duration. The displayed bounds are UTC.

Counters are each post's **latest stored observation**. Comparing cohorts is
not a measurement of audience growth between those dates. Pubrick does not
keep a historical counter series or infer missing observations.

## Coverage and history

Summary counts and sums cover the entire filtered cohort before pagination.
Each counter includes its own observed-post count. An observed zero remains
zero; a counter without any available observation remains `null` and displays
as a dash. Error, unavailable and refreshing observations do not contribute
stored older counters to sums. Observations older than 24 hours are identified.

Live channels are attributed through their current brand. Deleted channels
remain visible only when the receipt carries the immutable brand snapshot
written by the existing deletion trigger. Older unattributable orphans stay
excluded. Archived receipts preserve available observations but cannot refresh,
open a deleted content record or collect its discussion. Archived channel groups
use their retained name and platform; the historical channel ID is unavailable.

The list uses a descending `(created_at, id)` keyset with microsecond cursor
precision. Cursors are bound to the tenant, brand, channel filter and exact
period. Filter changes require a new first page. Each page and its aggregates
use one repeatable-read database snapshot; later pages may see newer stored
observations. Reload to refresh the whole displayed list.

## Export and permissions

`GET /api/analytics/brands/:brandId/results` returns the complete-cohort
summary, previous cohort, per-channel summaries and one page of receipt rows.
`GET /api/analytics/brands/:brandId/results.csv` exports the complete filtered
cohort independently of the page limit. Export refuses cohorts above 10,000
receipts; narrow the period or channel. No truncated CSV is returned.

The maintained `csv-stringify` serializer supplies CSV quoting, a UTF-8 BOM
and formula escaping. Unobserved counters use empty cells. Rows include receipt
time, channel, platform, archive/human-confirmation markers and observation
status/time. Credentials, content bodies and organization secrets are excluded.

Both endpoints use the same brand access checks as Results. Granted authors
and editors can read and export; existing manager/member rules still govern
counter refresh and discussion collection. No new paid model call occurs when
viewing, comparing, paging or exporting results.
