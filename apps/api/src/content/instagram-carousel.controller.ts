import { Body, Controller, Get, Param, ParseUUIDPipe, Put, Res, UseGuards } from "@nestjs/common";
import {
  type InstagramCarousel,
  type InstagramCarouselSave,
  instagramCarouselSaveSchema,
} from "@pubrick/shared";
import { ActiveOrgGuard } from "../org/active-org.guard";
import { BrandScope } from "../org/brand-scope.decorator";
import { EditorialCapability } from "../org/editorial-capability.decorator";
import { OrgId } from "../org/org-id.decorator";
import { ZodValidationPipe } from "../validation.pipe";
import { InstagramCarouselRepository } from "./instagram-carousel.repository";

@Controller("content/:id/instagram-carousel")
@UseGuards(ActiveOrgGuard)
@BrandScope({ kind: "resource", resource: "content" })
export class InstagramCarouselController {
  constructor(private readonly carousels: InstagramCarouselRepository) {}

  @Get()
  async get(
    @OrgId() orgId: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Res() response: { json: (body: InstagramCarousel | null) => void },
  ) {
    response.json(await this.carousels.get(orgId, id));
  }

  @Put()
  @EditorialCapability("author")
  save(
    @OrgId() orgId: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(instagramCarouselSaveSchema)) data: InstagramCarouselSave,
  ) {
    return this.carousels.save(orgId, id, data);
  }
}
