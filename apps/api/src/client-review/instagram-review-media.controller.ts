import {
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseIntPipe,
  Req,
  Res,
  ServiceUnavailableException,
} from "@nestjs/common";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import type { Request, Response } from "express";
import {
  requestedMediaRange,
  sendVerifiedMedia,
  verifiedMediaRange,
} from "../media/verified-media-range";
import { ClientReviewRepository } from "./client-review.repository";
import { limitGuest } from "./guest-client-review.controller";

@Controller("client-review/:token")
@AllowAnonymous()
export class InstagramReviewMediaController {
  constructor(private readonly reviews: ClientReviewRepository) {}

  @Get("instagram/:channel/:position")
  async file(
    @Param("token") token: string,
    @Param("channel", ParseIntPipe) channel: number,
    @Param("position", ParseIntPipe) position: number,
    @Req() request: Request,
    @Res() response: Response,
  ) {
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("X-Robots-Tag", "noindex, nofollow");
    limitGuest(token, request);
    const { asset, stillVisible } = await this.reviews.instagramMedia(token, channel, position);
    try {
      const file = await verifiedMediaRange(
        asset,
        requestedMediaRange(request),
        request.method === "HEAD",
        stillVisible,
      );
      sendVerifiedMedia(response, file);
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      throw new NotFoundException();
    }
  }
}
