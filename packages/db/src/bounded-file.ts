import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";

/** Server storage readers supply a UUID-derived path; never follow links or allocate from an untrusted file length. */
export async function readBoundedFile(
  filePath: string,
  expectedBytes: number,
  maximumBytes: number,
): Promise<Buffer> {
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes <= 0 || expectedBytes > maximumBytes)
    throw new Error("Stored file is unavailable");
  const file = await open(
    filePath,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size !== expectedBytes)
      throw new Error("Stored file is unavailable");
    const bytes = Buffer.alloc(expectedBytes + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== expectedBytes || (await file.stat()).size !== expectedBytes)
      throw new Error("Stored file is unavailable");
    return bytes.subarray(0, expectedBytes);
  } finally {
    await file.close();
  }
}

/** Verify the whole reviewed file, retaining only an inclusive range from that same read. */
export async function readVerifiedFileRange(
  filePath: string,
  expectedBytes: number,
  maximumBytes: number,
  sha256: string,
  range: { start: number; end: number } | null,
): Promise<Buffer> {
  const fail = () => new Error("Stored file is unavailable");
  if (
    !Number.isSafeInteger(expectedBytes) ||
    expectedBytes <= 0 ||
    expectedBytes > maximumBytes ||
    (range &&
      (!Number.isSafeInteger(range.start) ||
        !Number.isSafeInteger(range.end) ||
        range.start < 0 ||
        range.end < range.start ||
        range.end >= expectedBytes))
  )
    throw fail();
  const file = await open(
    filePath,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size !== expectedBytes) throw fail();
    const out = Buffer.alloc(range ? range.end - range.start + 1 : 0);
    const scratch = Buffer.allocUnsafe(Math.min(expectedBytes, 64 * 1024));
    const hash = createHash("sha256");
    let offset = 0;
    while (offset < expectedBytes) {
      const { bytesRead } = await file.read(
        scratch,
        0,
        Math.min(scratch.length, expectedBytes - offset),
        offset,
      );
      if (!bytesRead) throw fail();
      hash.update(scratch.subarray(0, bytesRead));
      if (range) {
        const first = Math.max(offset, range.start);
        const end = Math.min(offset + bytesRead, range.end + 1);
        if (first < end) scratch.copy(out, first - range.start, first - offset, end - offset);
      }
      offset += bytesRead;
    }
    if ((await file.stat()).size !== expectedBytes || hash.digest("hex") !== sha256) throw fail();
    return out;
  } finally {
    await file.close();
  }
}
