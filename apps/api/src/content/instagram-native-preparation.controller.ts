import {
  Body,
  Controller,
  Delete,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FilesInterceptor } from "@nestjs/platform-express";
import type { Response } from "express";
import { z } from "zod";
import { badRequest, conflict } from "../api-error";
import { ActiveOrgGuard } from "../org/active-org.guard";
import { BrandScope } from "../org/brand-scope.decorator";
import { EditorialCapability } from "../org/editorial-capability.decorator";
import { OrgId } from "../org/org-id.decorator";
import { UserId } from "../org/user-id.decorator";
import { ZodValidationPipe } from "../validation.pipe";
import { InstagramCarouselRepository } from "./instagram-carousel.repository";
import { carouselOutputFiles, type SlideUpload } from "./instagram-native-files";
import {
  InstagramNativePreparationRepository,
  prepareInput,
  selectedDestination,
} from "./instagram-native-preparation.repository";
import { InstagramStudioExportService } from "./instagram-studio-export.service";

@Controller("content/:id/adaptations/:adaptationId/instagram")
@UseGuards(ActiveOrgGuard)
@BrandScope({ kind: "resource", resource: "content" })
@EditorialCapability("author")
export class InstagramNativePreparationController {
  constructor(
    private readonly preparation: InstagramNativePreparationRepository,
    private readonly carousels: InstagramCarouselRepository,
    private readonly exporter: InstagramStudioExportService,
  ) {}
  @Post("carousel")
  @HttpCode(200)
  @UseInterceptors(
    FilesInterceptor("slides", 10, {
      limits: { files: 10, fileSize: 8_000_000, fields: 1, fieldSize: 32_768, parts: 12 },
    }),
  )
  async carousel(
    @OrgId() orgId: string,
    @UserId() userId: string,
    @Param("id", ParseUUIDPipe) itemId: string,
    @Param("adaptationId", ParseUUIDPipe) adaptationId: string,
    @Body("selection") metadata: unknown,
    @UploadedFiles() files: SlideUpload[],
    @Headers("x-pubrick-studio") marker: string,
  ) {
    // A cross-origin HTML form can send multipart without a CORS preflight.
    if (marker !== "prepare" || typeof metadata !== "string")
      throw badRequest("invalid_request", "Expected a studio preparation request.");
    let raw: unknown;
    try {
      raw = JSON.parse(metadata);
    } catch {
      throw badRequest("invalid_request", "Invalid preparation details.");
    }
    const expected = new ZodValidationPipe(prepareInput).transform(raw);
    const selection = { orgId, itemId, userId, adaptationId, expected };
    await this.preparation.checkDestination(selection);
    const project = await this.carousels.get(orgId, itemId);
    if (project?.revision !== expected.expectedRevision)
      throw conflict(
        "instagram_carousel_changed",
        "Reload the saved carousel before preparing it.",
      );
    return this.preparation.prepare(
      selection,
      "carousel",
      project.revision,
      await carouselOutputFiles(project.slides, files ?? []),
    );
  }
  @Post("reel")
  @HttpCode(200)
  async reel(
    @OrgId() orgId: string,
    @UserId() userId: string,
    @Param("id", ParseUUIDPipe) itemId: string,
    @Param("adaptationId", ParseUUIDPipe) adaptationId: string,
    @Body(new ZodValidationPipe(prepareInput)) expected: z.infer<typeof prepareInput>,
    @Res({ passthrough: true }) res: Response,
  ) {
    const selection = { orgId, userId, itemId, adaptationId, expected };
    await this.preparation.checkDestination(selection);
    const abort = new AbortController();
    const closed = () => {
      if (!res.writableFinished) abort.abort();
    };
    res.once("close", closed);
    try {
      return await this.exporter.renderReel(
        orgId,
        itemId,
        expected.expectedRevision,
        abort.signal,
        (bytes) =>
          this.preparation.prepare(selection, "reel", expected.expectedRevision, [
            { bytes, mimeType: "video/mp4", width: 720, height: 1280 },
          ]),
      );
    } finally {
      res.off("close", closed);
    }
  }
  @Delete()
  @HttpCode(200)
  remove(
    @OrgId() orgId: string,
    @UserId() userId: string,
    @Param("id", ParseUUIDPipe) itemId: string,
    @Param("adaptationId", ParseUUIDPipe) adaptationId: string,
    @Body(new ZodValidationPipe(selectedDestination)) expected: z.infer<typeof selectedDestination>,
  ) {
    return this.preparation.remove({ orgId, userId, itemId, adaptationId, expected });
  }
}
