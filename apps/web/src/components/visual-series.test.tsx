import { visualSeriesCreateSchema } from "@pubrick/shared";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError, api } from "@/lib/api";
import { fireEvent, render, screen, waitFor } from "@/test/render";
import { VisualSeries } from "./visual-series";

vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  api: vi.fn(),
}));

const url = "/api/content/post/visual-series";
const source = {
  bodyRevision: 7,
  body: "Two glazes.",
  title: "Ceramics",
  coverMediaId: null,
  saved: ["carousel"],
};
const saved = vi.fn();
function setup(editsPending = false) {
  render(
    <VisualSeries contentId="post" brandId="brand" editsPending={editsPending} onSaved={saved}>
      {(open) => (
        <button type="button" onClick={() => open("reel")}>
          Edit Reel
        </button>
      )}
    </VisualSeries>,
  );
}
const button = (name: string) => screen.getByRole("button", { name });
beforeEach(() => {
  saved.mockReset().mockResolvedValue(undefined);
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async (path) => (path === url ? source : []));
});

it("reads on demand, protects open and saved formats, and sends the chosen order only", async () => {
  setup();
  expect(api).not.toHaveBeenCalled();
  fireEvent.click(button("Edit Reel"));
  fireEvent.click(button("Plan series"));
  expect(await screen.findByRole("checkbox", { name: /Instagram carousel/ })).toBeDisabled();
  expect(screen.getByRole("checkbox", { name: /Instagram Reel/ })).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: /LinkedIn PDF/ }));
  fireEvent.click(button("Move later"));
  fireEvent.change(screen.getByLabelText("Slide text"), { target: { value: "Raku" } });
  fireEvent.click(button("Create formats"));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(screen.getByRole("status")).toHaveTextContent(/Instagram Stories/);
  const [path, options] = vi.mocked(api).mock.calls.at(-1) ?? [];
  expect(path).toBe(url);
  expect(options?.method).toBe("POST");
  const payload = JSON.parse(String(options?.body));
  expect(visualSeriesCreateSchema.parse(payload)).toEqual(payload);
  expect(payload).toEqual({
    formats: ["stories"],
    expectedBodyRevision: 7,
    caption: source.body,
    slides: [
      { text: source.body, mediaId: null },
      { text: "Raku", mediaId: null },
    ],
  });
});

it("keeps edits on a conflict and checks each slide before saving", async () => {
  setup();
  fireEvent.click(button("Plan series"));
  fireEvent.click(await screen.findByRole("button", { name: "Add slide" }));
  expect(button("Create formats")).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Slide text"), { target: { value: "At the kiln" } });
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(409, "Changed", false, "visual_series_changed"),
  );
  fireEvent.click(button("Create formats"));
  expect(await screen.findByRole("alert")).toHaveTextContent(/Reopen/);
  expect(screen.getByLabelText("Slide text")).toHaveValue("At the kiln");
  expect(saved).not.toHaveBeenCalled();
});

it("requires a saved source", () => {
  setup(true);
  expect(button("Plan series")).toBeDisabled();
});

it("keeps the previous editor mounted and confirms before discarding a custom sequence", async () => {
  setup();
  const reel = button("Edit Reel");
  fireEvent.click(button("Plan series"));
  fireEvent.click(await screen.findByRole("button", { name: "Add slide" }));
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  try {
    fireEvent.click(button("Close"));
    expect(button("Create formats")).toBeDisabled();
    fireEvent.click(button("Close"));
    expect(button("Edit Reel")).toBe(reel);
    expect(saved).not.toHaveBeenCalled();
    expect(vi.mocked(api).mock.calls.every(([, options]) => options?.method !== "POST")).toBe(true);
  } finally {
    confirm.mockRestore();
  }
});
