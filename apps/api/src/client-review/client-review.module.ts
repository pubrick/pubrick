import { Module } from "@nestjs/common";
import { ContentModule } from "../content/content.module";
import { MediaModule } from "../media/media.module";
import { ClientReviewController } from "./client-review.controller";
import { ClientReviewRepository } from "./client-review.repository";
import { ClientReviewWeekRepository } from "./client-review-week.repository";
import { GuestClientReviewController } from "./guest-client-review.controller";
import { InstagramReviewMediaController } from "./instagram-review-media.controller";

@Module({
  imports: [MediaModule, ContentModule],
  controllers: [
    ClientReviewController,
    GuestClientReviewController,
    InstagramReviewMediaController,
  ],
  providers: [ClientReviewRepository, ClientReviewWeekRepository],
})
export class ClientReviewModule {}
