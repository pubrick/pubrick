import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  type ClientReviewCreate,
  type ClientReviewWeekCreate,
  clientReviewCreateSchema,
  clientReviewWeekCreateSchema,
  clientReviewWeekRefreshSchema,
} from "@pubrick/shared";
import type { Response } from "express";
import { z } from "zod";
import { ActiveOrgGuard } from "../org/active-org.guard";
import { BrandScope } from "../org/brand-scope.decorator";
import { OrgId } from "../org/org-id.decorator";
import { UserId } from "../org/user-id.decorator";
import { ZodValidationPipe } from "../validation.pipe";
import { ClientReviewRepository } from "./client-review.repository";
import { ClientReviewWeekRepository } from "./client-review-week.repository";

const reviewTarget = new ZodValidationPipe(z.enum(["true", "false"]).optional());
const refreshReview = new ZodValidationPipe(clientReviewWeekRefreshSchema.optional());

async function withDisconnect<T>(res: Response, run: (signal: AbortSignal) => Promise<T>) {
  const abort = new AbortController();
  const closed = () => {
    if (!res.writableFinished) abort.abort();
  };
  res.once("close", closed);
  try {
    return await run(abort.signal);
  } finally {
    res.off("close", closed);
  }
}

@Controller("content")
@UseGuards(ActiveOrgGuard)
@BrandScope({ kind: "resource", resource: "content" })
export class ClientReviewController {
  constructor(
    private readonly reviews: ClientReviewRepository,
    private readonly weeks: ClientReviewWeekRepository,
  ) {}

  @Post(":id/client-review-week")
  @BrandScope({ kind: "resource", resource: "content", roles: "manager" })
  createWeek(
    @OrgId() orgId: string,
    @UserId() userId: string,
    @Param("id", ParseUUIDPipe) itemId: string,
    @Body(new ZodValidationPipe(clientReviewWeekCreateSchema)) body: ClientReviewWeekCreate,
    @Res({ passthrough: true }) res: Response,
  ) {
    return withDisconnect(res, (signal) => this.weeks.create(orgId, itemId, userId, body, signal));
  }

  @Post(":id/client-review-week/refresh")
  @HttpCode(204)
  @BrandScope({ kind: "resource", resource: "content", roles: "manager" })
  refreshWeek(
    @OrgId() orgId: string,
    @UserId() userId: string,
    @Param("id", ParseUUIDPipe) itemId: string,
    @Res({ passthrough: true }) res: Response,
    @Query("linkedinDocument", reviewTarget) target?: string,
    @Body(refreshReview) input?: { expectedRevision?: number },
  ) {
    return withDisconnect(res, (signal) =>
      this.weeks.refresh(orgId, itemId, userId, signal, target === "true", input?.expectedRevision),
    );
  }

  @Delete(":id/client-review-week")
  @HttpCode(204)
  @BrandScope({ kind: "resource", resource: "content", roles: "manager" })
  revokeWeek(
    @OrgId() orgId: string,
    @Param("id", ParseUUIDPipe) itemId: string,
    @Query("linkedinDocument", reviewTarget) target?: string,
  ) {
    return this.weeks.revoke(orgId, itemId, target === "true");
  }

  @Post(":id/client-review-link")
  create(
    @OrgId() orgId: string,
    @UserId() userId: string,
    @Param("id", ParseUUIDPipe) itemId: string,
    @Body(new ZodValidationPipe(clientReviewCreateSchema)) body: ClientReviewCreate,
  ) {
    return this.reviews.create(orgId, itemId, userId, body);
  }

  @Get(":id/client-review-link")
  status(
    @OrgId() orgId: string,
    @Param("id", ParseUUIDPipe) itemId: string,
    @Query("linkedinDocument", reviewTarget) target?: string,
  ) {
    return this.reviews.status(orgId, itemId, target === "true");
  }

  @Delete(":id/client-review-link")
  @HttpCode(204)
  async revoke(
    @OrgId() orgId: string,
    @UserId() userId: string,
    @Param("id", ParseUUIDPipe) itemId: string,
  ) {
    await this.reviews.revoke(orgId, itemId, userId);
  }
}
