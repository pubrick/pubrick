# Prepare a Reel or a Story sequence

Open a saved post and find **Reels and Stories**. The first time you open either format, Pubrick suggests shots from the saved title and short, complete sentences in the post. A post generated from a brand brief or a source works here too. Each format has its own saved caption, shot order and version. Preparing a project or exporting it makes no model calls.

## A three-shot studio Reel

1. Start with a post titled **At the wheel** and two lines of copy, “Center the clay.” and “Pull up the walls.” On a new installation, add a manual Instagram channel to your brand before creating the post.
2. Choose **Reel**. For each of the three shots, choose a photo or MP4 from the library or upload a file. Use **Shot direction** for production notes such as “Hold on the potter’s hands.” Use **On-screen text** for the words viewers should see. Set how many seconds each shot should last and put the shots in viewing order.
3. Edit the Instagram caption and save. You can reopen the same project before downloading. Check that the selected shot shows the intended source and framing. The downloaded media contains the rendered text.
4. Choose **Download ZIP**. Play `reel.mp4` to review the finished 720 × 1280 video. The package includes `cover.jpg`, the caption, timed subtitles and the shot list. Transfer the files to your phone, select the video in Instagram, and add native music or effects there.

## A Story from the same material

Choose **Stories** and assemble frames in the order you want viewers to see them. You can mix photos and video clips, write different text for this format, save, and return to it later. The export contains one numbered file per frame, a JPEG for a photo and an MP4 for a clip. Select the numbered files in order in Instagram, then add any interactive stickers. A still image has no playback duration embedded in it.

Use up to ten shots, each between one and fifteen seconds. Video is centre-cropped to portrait. If a clip is shorter than its shot, the last frame holds to the end of the shot. Listen to the finished Reel when combining clips with different audio levels. The [carousel example](examples/instagram-carousel/README.md) includes a reusable public-domain photograph for a still frame.

For a connected professional account, [prepare the saved Reel for approval and direct publication](meta.md#prepare-and-publish-from-the-editor). Stories continue to use numbered exports.

## Running the exporter

The API renders on the self-hosted server using FFmpeg and ffprobe. The API Docker image includes both tools and fonts. When running the API directly, install FFmpeg with H.264 and AAC encoding support and an appropriate font for your content language. Allow at least three minutes for the export request in any reverse proxy in front of Pubrick. The API limits simultaneous rendering and uses temporary disk space. Saved projects and source media are part of the ordinary database and media backup.

## Client review

To collect feedback before handoff, [share an Instagram week](client-review.md#review-an-instagram-week). A prepared Reel uses the finished video. For a manual Story sequence, choose **Include Stories** to share the rendered frames and caption. Saving a new version requires a fresh decision on that post.
