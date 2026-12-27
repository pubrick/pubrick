import { describe, expect, it } from "vitest";
import { render, screen } from "@/test/render";
import { InstagramPublicationPreview } from "./instagram-publication-preview";

describe("prepared Instagram review", () => {
  it("shows each final slide in reviewed order, including a stale-version warning", () => {
    const asset = (mediaId: string) => ({
      mediaId,
      mimeType: "image/jpeg" as const,
      width: 1080 as const,
      height: 1350 as const,
      byteSize: 1024,
      sha256: "a".repeat(64),
    });
    render(
      <InstagramPublicationPreview
        account="studio"
        caption="Wheelwork"
        stale
        publication={{ format: "carousel", revision: 2, assets: [asset("second"), asset("first")] }}
      />,
    );
    expect(screen.getAllByRole("img").map((node) => node.getAttribute("src"))).toEqual([
      "/api/media/second/file",
      "/api/media/first/file",
    ]);
    expect(screen.getByText("Wheelwork")).toBeVisible();
    expect(screen.getByRole("alert")).toBeVisible();
  });
  it("offers a playable rendered Reel with an intentionally empty caption", () => {
    render(
      <InstagramPublicationPreview
        account="studio"
        caption=""
        publication={{
          format: "reel",
          revision: 1,
          assets: [
            {
              mediaId: "final",
              mimeType: "video/mp4",
              width: 720,
              height: 1280,
              byteSize: 2400,
              sha256: "f".repeat(64),
            },
          ],
        }}
      />,
    );
    const video = screen.getByLabelText("Reel for studio", { selector: "video" });
    expect(video).toHaveAttribute("controls");
    expect(video).toHaveAttribute("src", "/api/media/final/file");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
