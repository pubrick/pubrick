import { Controller, Get, Param, Req, Res } from "@nestjs/common";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import type { Request, Response } from "express";
import { MetaMediaRepository } from "./meta-media.repository";

/** Meta fetches a purpose-bound expiring worker capability, never a workspace media URL. */
@Controller("media/meta/:orgId/:token")
@AllowAnonymous()
export class MetaMediaController {
  constructor(private readonly media: MetaMediaRepository) {}

  @Get()
  async file(
    @Param("orgId") orgId: string,
    @Param("token") token: string,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const { bytes, mimeType, requested, total, release } = await this.media.file(
      orgId,
      token,
      (size) => {
        const ranges = request.range(size);
        if (ranges === -1) return false;
        if (Array.isArray(ranges) && ranges.type === "bytes" && ranges.length === 1)
          return ranges[0];
        return undefined;
      },
      request.method === "HEAD",
    );
    if (response.destroyed) {
      release();
      return;
    }
    response.once("close", release);
    response.once("finish", release);
    response.setHeader("Content-Type", mimeType);
    response.setHeader("Content-Disposition", "inline");
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("X-Robots-Tag", "noindex, nofollow");
    response.setHeader("Referrer-Policy", "no-referrer");
    if (mimeType === "video/mp4") {
      response.setHeader("Accept-Ranges", "bytes");
      if (requested === false) {
        response.setHeader("Content-Range", `bytes */${total}`);
        response.status(416).end();
        return;
      }
    }
    if (requested)
      response.setHeader("Content-Range", `bytes ${requested.start}-${requested.end}/${total}`);
    response.setHeader("Content-Length", requested ? requested.end - requested.start + 1 : total);
    response.status(requested ? 206 : 200).end(bytes);
  }
}
