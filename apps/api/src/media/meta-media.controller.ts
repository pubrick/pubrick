import { Controller, Get, Param, Req, Res } from "@nestjs/common";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import type { Request, Response } from "express";
import { MetaMediaRepository } from "./meta-media.repository";
import { requestedMediaRange, sendVerifiedMedia } from "./verified-media-range";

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
    const file = await this.media.file(
      orgId,
      token,
      requestedMediaRange(request),
      request.method === "HEAD",
    );
    sendVerifiedMedia(response, file);
  }
}
