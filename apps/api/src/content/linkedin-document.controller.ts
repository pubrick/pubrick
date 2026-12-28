import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  type LinkedinDocument,
  type LinkedinDocumentSave,
  linkedinDocumentReviewSchema,
  linkedinDocumentSaveSchema,
} from "@pubrick/shared";
import type { Response } from "express";
import { ActiveOrgGuard } from "../org/active-org.guard";
import { BrandScope } from "../org/brand-scope.decorator";
import { EditorialCapability } from "../org/editorial-capability.decorator";
import { OrgId } from "../org/org-id.decorator";
import { ZodValidationPipe } from "../validation.pipe";
import { LinkedinDocumentRepository } from "./linkedin-document.repository";
import { LinkedinDocumentDeliveryRepository } from "./linkedin-document-delivery.repository";

@Controller("content/:id/linkedin-document")
@UseGuards(ActiveOrgGuard)
@BrandScope({ kind: "resource", resource: "content" })
export class LinkedinDocumentController {
  constructor(
    private readonly documents: LinkedinDocumentRepository,
    private readonly delivery: LinkedinDocumentDeliveryRepository,
  ) {}

  @Get()
  async get(
    @OrgId() orgId: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Res() response: { json: (body: LinkedinDocument | null) => void },
  ) {
    response.json(await this.documents.get(orgId, id));
  }

  @Put()
  @EditorialCapability("author")
  save(
    @OrgId() orgId: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(linkedinDocumentSaveSchema)) data: LinkedinDocumentSave,
  ) {
    return this.documents.save(orgId, id, data);
  }

  @Post("review")
  @HttpCode(200)
  @EditorialCapability("editor")
  review(
    @OrgId() orgId: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(linkedinDocumentReviewSchema)) data: { expectedRevision: number },
  ) {
    return this.delivery.review(orgId, id, data.expectedRevision);
  }

  @Post("export")
  @HttpCode(200)
  @EditorialCapability("author")
  export(
    @OrgId() orgId: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(linkedinDocumentReviewSchema)) data: { expectedRevision: number },
  ) {
    return this.documents.checkRevision(orgId, id, data.expectedRevision, "export");
  }

  @Get("preview/:revision/:position")
  async preview(
    @OrgId() orgId: string,
    @Param("id", ParseUUIDPipe) itemId: string,
    @Param("revision", ParseIntPipe) revision: number,
    @Param("position", ParseIntPipe) position: number,
    @Res() response: Response,
  ) {
    const jpeg = await this.delivery.preview(orgId, itemId, revision, position);
    response.set("Cache-Control", "private, no-store").type("image/jpeg").send(jpeg);
  }
  @Get("receipt")
  async receipt(
    @OrgId() orgId: string,
    @Param("id", ParseUUIDPipe) itemId: string,
    @Res() response: Response,
  ) {
    const pdf = await this.delivery.receipt(orgId, itemId);
    response
      .set("Cache-Control", "private, no-store")
      .attachment(`linkedin-${itemId}.pdf`)
      .send(pdf);
  }

  @Post("pdf")
  @HttpCode(200)
  @EditorialCapability("author")
  async download(
    @OrgId() orgId: string,
    @Param("id", ParseUUIDPipe) itemId: string,
    @Body(new ZodValidationPipe(linkedinDocumentReviewSchema)) data: { expectedRevision: number },
    @Res() response: Response,
  ) {
    const pdf = await this.delivery.download(orgId, itemId, data.expectedRevision);
    response
      .set("Cache-Control", "private, no-store")
      .attachment(`linkedin-${itemId}-v${data.expectedRevision}.pdf`)
      .send(pdf);
  }
  @Post("publish")
  @HttpCode(200)
  @EditorialCapability("editor")
  publish(
    @OrgId() orgId: string,
    @Param("id", ParseUUIDPipe) itemId: string,
    @Body(new ZodValidationPipe(linkedinDocumentReviewSchema)) data: { expectedRevision: number },
  ) {
    return this.delivery.publish(orgId, itemId, data.expectedRevision);
  }
}
