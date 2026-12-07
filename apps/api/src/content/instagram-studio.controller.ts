import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  type InstagramStudio,
  type InstagramStudioFormat,
  type InstagramStudioSave,
  instagramStudioExportSchema,
  instagramStudioFormatSchema,
  instagramStudioSaveSchema,
} from "@pubrick/shared";
import type { Response } from "express";
import { ActiveOrgGuard } from "../org/active-org.guard";
import { BrandScope } from "../org/brand-scope.decorator";
import { EditorialCapability } from "../org/editorial-capability.decorator";
import { OrgId } from "../org/org-id.decorator";
import { ZodValidationPipe } from "../validation.pipe";
import { InstagramStudioRepository } from "./instagram-studio.repository";
import { InstagramStudioExportService } from "./instagram-studio-export.service";

@Controller("content/:id/instagram-studio/:format")
@UseGuards(ActiveOrgGuard)
@BrandScope({ kind: "resource", resource: "content" })
export class InstagramStudioController {
  constructor(
    private readonly studios: InstagramStudioRepository,
    private readonly exporter: InstagramStudioExportService,
  ) {}

  @Get()
  async get(
    @OrgId() orgId: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("format", new ZodValidationPipe(instagramStudioFormatSchema))
    format: InstagramStudioFormat,
    @Res() response: { json: (body: InstagramStudio | null) => void },
  ) {
    response.json(await this.studios.get(orgId, id, format));
  }

  @Put()
  @EditorialCapability("author")
  save(
    @OrgId() orgId: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("format", new ZodValidationPipe(instagramStudioFormatSchema))
    format: InstagramStudioFormat,
    @Body(new ZodValidationPipe(instagramStudioSaveSchema)) data: InstagramStudioSave,
  ) {
    return this.studios.save(orgId, id, format, data);
  }
  @Post("export")
  @HttpCode(200)
  @EditorialCapability("author")
  async download(
    @OrgId() orgId: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("format", new ZodValidationPipe(instagramStudioFormatSchema))
    format: InstagramStudioFormat,
    @Body(new ZodValidationPipe(instagramStudioExportSchema)) data: { expectedRevision: number },
    @Res() response: Response,
  ): Promise<void> {
    const abort = new AbortController();
    const closed = () => {
      if (!response.writableFinished) abort.abort();
    };
    response.once("close", closed);
    try {
      await this.exporter.stream(orgId, id, format, data.expectedRevision, abort.signal, () => {
        response.status(200).set({
          "Content-Type": "application/zip",
          "Content-Disposition": `attachment; filename="instagram-${format}.zip"`,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        });
        return response;
      });
    } catch (error) {
      if (response.headersSent) response.destroy();
      else if (!abort.signal.aborted) throw error;
    } finally {
      response.off("close", closed);
    }
  }
}
