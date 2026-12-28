import { Module } from "@nestjs/common";
import { AiCredentialsModule } from "../ai-credentials/ai-credentials.module";
import { MediaModule } from "../media/media.module";
import { ArchivedPublicationsController } from "./archived-publications.controller";
import { ArchivedPublicationsRepository } from "./archived-publications.repository";
import { ClaimCorrectionCaller } from "./claim-correction.caller";
import { ContentController } from "./content.controller";
import { ContentRepository } from "./content.repository";
import { ContentCostRepository } from "./content-cost.repository";
import { ContentImagesRepository } from "./content-images.repository";
import { DraftRevisionCaller } from "./draft-revision.caller";
import { EditorialNotesRepository } from "./editorial-notes.repository";
import { InstagramCarouselController } from "./instagram-carousel.controller";
import { InstagramCarouselRepository } from "./instagram-carousel.repository";
import { InstagramNativePreparationController } from "./instagram-native-preparation.controller";
import { InstagramNativePreparationRepository } from "./instagram-native-preparation.repository";
import { InstagramStudioController } from "./instagram-studio.controller";
import { InstagramStudioRepository } from "./instagram-studio.repository";
import { InstagramStudioExportService } from "./instagram-studio-export.service";
import { LinkedinDocumentController } from "./linkedin-document.controller";
import { LinkedinDocumentRepository } from "./linkedin-document.repository";
import { LinkedinDocumentDeliveryRepository } from "./linkedin-document-delivery.repository";
import { MetaPreparationsController } from "./meta-preparations.controller";
import { MetaPreparationsRepository } from "./meta-preparations.repository";
import { PostingQueueRepository } from "./posting-queue.repository";
import { PostingScheduleController } from "./posting-schedule.controller";
import { PublicationCalendarRepository } from "./publication-calendar.repository";
import { PublicationOperationsController } from "./publication-operations.controller";
import { ReadaptCaller } from "./readapt.caller";
import { RefineCaller } from "./refine.caller";
import { VisualSeriesController } from "./visual-series.controller";
import { VisualSeriesRepository } from "./visual-series.repository";

/**
 * `AiCredentialsModule` is imported for one thing: the org's key, resolved by
 * `AiCredentialsRepository.credential` for a call that names no provider. That
 * repository is exported from there precisely so this app's editor-side model
 * callers reach the SAME choice the Test button does — a draft generated
 * against one vendor and refined against another is a bill nobody can explain,
 * and `preferredCredential` is the one function that decides.
 *
 * Editor model callers live here: each owns every network line of its action,
 * so content e2e tests can replace them without reaching a provider.
 */
@Module({
  imports: [AiCredentialsModule, MediaModule],
  exports: [ContentRepository, InstagramStudioExportService],
  controllers: [
    ContentController,
    VisualSeriesController,
    InstagramCarouselController,
    LinkedinDocumentController,
    InstagramNativePreparationController,
    InstagramStudioController,
    PublicationOperationsController,
    ArchivedPublicationsController,
    PostingScheduleController,
    MetaPreparationsController,
  ],
  providers: [
    ContentRepository,
    VisualSeriesRepository,
    InstagramCarouselRepository,
    LinkedinDocumentRepository,
    LinkedinDocumentDeliveryRepository,
    InstagramNativePreparationRepository,
    InstagramStudioRepository,
    InstagramStudioExportService,
    PostingQueueRepository,
    MetaPreparationsRepository,
    PublicationCalendarRepository,
    ArchivedPublicationsRepository,
    ContentCostRepository,
    ContentImagesRepository,
    EditorialNotesRepository,
    RefineCaller,
    ReadaptCaller,
    DraftRevisionCaller,
    ClaimCorrectionCaller,
  ],
})
export class ContentModule {}
