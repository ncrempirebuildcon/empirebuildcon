// What the browser sends for a photo or floor plan (lib/media/resize.ts): never more than
// SEND_MAX_BYTES, because Netlify drops bigger requests (handbook/RUNBOOK.md §3). A plan that is
// too heavy at 2560 px is tried smaller and stays lossless; a file the browser can't shrink is
// refused with a sentence, and nothing is sent.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProblemError } from "@empire/api-client";
import { MB } from "@/lib/media/files";
import { prepareImage, SEND_MAX_BYTES } from "@/lib/media/resize";
import { uploadPhoto } from "@/lib/media/upload";

/** A canvas whose encoded size is `bytesPerPixel` × its area; PNG only, like a plan fallback. */
function stubBrowser(width: number, height: number, bytesPerPixel: number) {
  vi.stubGlobal("createImageBitmap", async () => ({ width, height, close: () => undefined }));
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      constructor(
        readonly width: number,
        readonly height: number,
      ) {}
      getContext() {
        return { fillRect: () => undefined, drawImage: () => undefined };
      }
      async convertToBlob() {
        const size = Math.round(this.width * this.height * bytesPerPixel);
        return new Blob([new Uint8Array(size)], { type: "image/png" });
      }
    },
  );
}

afterEach(() => vi.unstubAllGlobals());

const plan = () => new File([new Uint8Array(10)], "plan.png", { type: "image/png" });

describe("prepareImage", () => {
  it("keeps a plan at 2560 px when it is within the send limit", async () => {
    stubBrowser(4000, 2800, 0.5); // 2560 × 1792 → 2.2 MB
    const prepared = await prepareImage(plan(), "plan");
    expect(prepared.width).toBe(2560);
    expect(prepared.reencoded).toBe(true);
  });

  it("tries a smaller size when a detailed plan is over the send limit", async () => {
    stubBrowser(4000, 2800, 1.2); // 2560 × 1792 → 5.2 MB, 2048 × 1434 → 3.4 MB
    const prepared = await prepareImage(plan(), "plan");
    expect(prepared.width).toBe(2048);
    expect(prepared.file.size).toBeLessThanOrEqual(SEND_MAX_BYTES);
  });
});

describe("uploadPhoto", () => {
  it("refuses a file it can't shrink, with a sentence, and sends nothing", async () => {
    vi.stubGlobal("createImageBitmap", async () => {
      throw new Error("can't decode");
    });
    const xhr = vi.fn();
    vi.stubGlobal("XMLHttpRequest", xhr);
    const big = new File([new Uint8Array(5 * MB)], "big.avif", { type: "image/avif" });
    const failure = await uploadPhoto(big, {}).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ProblemError);
    expect((failure as ProblemError).problem.detail).toMatch(/JPG under 4 MB/);
    expect(xhr).not.toHaveBeenCalled();
  });
});
