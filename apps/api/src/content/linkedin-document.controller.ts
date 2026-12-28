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
  type LinkedinDocument,
  type LinkedinDocumentSave,
  linkedinDocumentReviewSchema,
  linkedinDocumentSaveSchema,
} from "@pubrick/shared";
import { ActiveOrgGuard } from "../org/active-org.guard";
import { BrandScope } from "../org/brand-scope.decorator";
import { EditorialCapability } from "../org/editorial-capability.decorator";
import { OrgId } from "../org/org-id.decorator";
import { ZodValidationPipe } from "../validation.pipe";
import { LinkedinDocumentRepository } from "./linkedin-document.repository";

@Controller("content/:id/linkedin-document")
@UseGuards(ActiveOrgGuard)
@BrandScope({ kind: "resource", resource: "content" })
export class LinkedinDocumentController {
  constructor(private readonly documents: LinkedinDocumentRepository) {}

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
    return this.documents.checkRevision(orgId, id, data.expectedRevision, "review");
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
}
