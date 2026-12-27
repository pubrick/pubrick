import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { renderCarouselSlide } from "@/lib/instagram-carousel-export";
import messages from "../../messages/en.json";
import { InstagramNativeHandoff } from "./instagram-native-handoff";

vi.mock("@/lib/api", () => ({ api: vi.fn(), errorMessage: () => "" }));
vi.mock("@/lib/instagram-carousel-export", () => ({ renderCarouselSlide: vi.fn() }));
const dest = {
  id: "target",
  name: "Studio",
  expectedBody: null,
  expectedHashtags: [],
  expectedCta: null,
  expectedAssetId: null,
};
function mount(child: ReactNode) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      {child}
    </NextIntlClientProvider>,
  );
}
afterEach(() => vi.resetAllMocks());
it("sends saved composed frames in order to the chosen account and only then acknowledges preparation", async () => {
  const slides = [
    { id: "first", text: "A", mediaId: null },
    { id: "second", text: "B", mediaId: null },
  ];
  vi.mocked(renderCarouselSlide).mockResolvedValue(new Blob(["jpeg"], { type: "image/jpeg" }));
  vi.mocked(api).mockResolvedValue({ caption: "Studio" });
  const done = vi.fn();
  mount(
    <InstagramNativeHandoff
      contentId="post"
      format="carousel"
      revision={3}
      slides={slides}
      destinations={[dest, { ...dest, id: "second", name: "Second account" }]}
      disabled={false}
      busy={false}
      onBusy={() => {}}
      onPrepared={done}
    />,
  );
  const prepare = screen.getByRole("button", { name: "Prepare for approval" });
  expect(prepare).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Instagram account"), { target: { value: "second" } });
  fireEvent.click(prepare);
  await waitFor(() => expect(done).toHaveBeenCalledWith("second", "Studio"));
  expect(vi.mocked(renderCarouselSlide).mock.calls).toEqual([
    [slides[0], 1, 2],
    [slides[1], 2, 2],
  ]);
  const [route, init] = vi.mocked(api).mock.calls[0] ?? [];
  expect(route).toBe("/api/content/post/adaptations/second/instagram/carousel");
  const form = init?.body as FormData;
  expect(form.getAll("slides").map((v) => (v as File).name)).toEqual(["first.jpg", "second.jpg"]);
  expect(JSON.parse(String(form.get("selection")))).toMatchObject({
    expectedRevision: 3,
    expectedAssetId: null,
  });
});
it("requires a saved, publishable Reel before preparing it", () => {
  mount(
    <InstagramNativeHandoff
      contentId="post"
      format="reel"
      revision={1}
      destinations={[dest]}
      disabled={false}
      busy={false}
      onBusy={() => {}}
      tooShort
    />,
  );
  expect(screen.getByRole("button", { name: "Prepare for approval" })).toBeDisabled();
});
