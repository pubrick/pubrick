import { Body, Controller, Get, Param, ParseUUIDPipe, Post, UseGuards } from "@nestjs/common";
import { type VisualSeriesCreate, visualSeriesCreateSchema } from "@pubrick/shared";
import { ActiveOrgGuard } from "../org/active-org.guard";
import { BrandScope } from "../org/brand-scope.decorator";
import { EditorialCapability } from "../org/editorial-capability.decorator";
import { OrgId } from "../org/org-id.decorator";
import { ZodValidationPipe } from "../validation.pipe";
import { VisualSeriesRepository } from "./visual-series.repository";

@Controller("content/:id/visual-series")
@UseGuards(ActiveOrgGuard)
@BrandScope({ kind: "resource", resource: "content" })
export class VisualSeriesController {
  constructor(private readonly series: VisualSeriesRepository) {}
  @Get()
  source(@OrgId() orgId: string, @Param("id", ParseUUIDPipe) id: string) {
    return this.series.source(orgId, id);
  }
  @Post()
  @EditorialCapability("author")
  create(
    @OrgId() orgId: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(visualSeriesCreateSchema)) body: VisualSeriesCreate,
  ) {
    return this.series.create(orgId, id, body);
  }
}
