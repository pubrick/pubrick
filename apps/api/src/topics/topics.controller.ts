import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  type NewsFeedback,
  newsFeedbackSchema,
  type TopicBlock,
  type TopicCreate,
  type TopicRun,
  type TopicSuggestionHistoryQuery,
  type TopicUpdate,
  topicBlockSchema,
  topicCreateSchema,
  topicRunSchema,
  topicSuggestionHistoryQuerySchema,
  topicUpdateSchema,
} from "@pubrick/shared";
import { ActiveOrgGuard } from "../org/active-org.guard";
import { BrandScope } from "../org/brand-scope.decorator";
import { EditorialCapability } from "../org/editorial-capability.decorator";
import { OrgId } from "../org/org-id.decorator";
import { ZodValidationPipe } from "../validation.pipe";
import { TopicsRepository } from "./topics.repository";

@Controller("topics")
@UseGuards(ActiveOrgGuard)
@BrandScope({ kind: "brand", source: "query" })
export class TopicsController {
  constructor(private readonly topics: TopicsRepository) {}

  @Get()
  list(
    @OrgId() orgId: string,
    @Query("brandId", ParseUUIDPipe) brandId: string,
    @Query("focusId", new ParseUUIDPipe({ optional: true })) focusId?: string,
  ) {
    return this.topics.list(orgId, brandId, focusId);
  }

  @Get("outcomes")
  outcomes(
    @OrgId() orgId: string,
    @Query("brandId", ParseUUIDPipe) brandId: string,
    @Query("focusId", new ParseUUIDPipe({ optional: true })) focusId?: string,
  ) {
    return this.topics.outcomes(orgId, brandId, focusId);
  }

  @Post()
  @EditorialCapability("author")
  @BrandScope({ kind: "brand", source: "body" })
  create(
    @OrgId() orgId: string,
    @Body(new ZodValidationPipe(topicCreateSchema)) body: TopicCreate,
  ) {
    return this.topics.create(orgId, body);
  }

  @Get("suggestions")
  latestSuggestionRequest(
    @OrgId() orgId: string,
    @Query("brandId", ParseUUIDPipe) brandId: string,
  ) {
    return this.topics.latestSuggestionRequest(orgId, brandId);
  }

  @Get("suggestions/history")
  suggestionHistory(
    @OrgId() orgId: string,
    @Query("brandId", ParseUUIDPipe) brandId: string,
    @Query(new ZodValidationPipe(topicSuggestionHistoryQuerySchema))
    query: TopicSuggestionHistoryQuery,
  ) {
    return this.topics.suggestionHistory(orgId, brandId, query);
  }

  @Get("suggestions/scan-decisions")
  suggestionScanDecisions(
    @OrgId() orgId: string,
    @Query("brandId", ParseUUIDPipe) brandId: string,
  ) {
    return this.topics.suggestionScanDecisions(orgId, brandId);
  }

  @Post("suggestions")
  @EditorialCapability("author")
  requestSuggestions(@OrgId() orgId: string, @Query("brandId", ParseUUIDPipe) brandId: string) {
    return this.topics.requestSuggestions(orgId, brandId);
  }

  @Post("from-news/:newsItemId")
  @EditorialCapability("author")
  fromNews(
    @OrgId() orgId: string,
    @Query("brandId", ParseUUIDPipe) brandId: string,
    @Param("newsItemId", ParseUUIDPipe) newsItemId: string,
  ) {
    return this.topics.fromNews(orgId, brandId, newsItemId);
  }

  @Patch("news/:newsItemId/feedback")
  @EditorialCapability("author")
  feedback(
    @OrgId() orgId: string,
    @Query("brandId", ParseUUIDPipe) brandId: string,
    @Param("newsItemId", ParseUUIDPipe) newsItemId: string,
    @Body(new ZodValidationPipe(newsFeedbackSchema)) body: NewsFeedback,
  ) {
    return this.topics.feedback(orgId, brandId, newsItemId, body);
  }

  @Patch(":id")
  @EditorialCapability("author")
  update(
    @OrgId() orgId: string,
    @Query("brandId", ParseUUIDPipe) brandId: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(topicUpdateSchema)) body: TopicUpdate,
  ) {
    return this.topics.update(orgId, brandId, id, body);
  }

  @Post(":id/block")
  @EditorialCapability("author")
  block(
    @OrgId() orgId: string,
    @Query("brandId", ParseUUIDPipe) brandId: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(topicBlockSchema)) body: TopicBlock,
  ) {
    return this.topics.block(orgId, brandId, id, body);
  }

  @Post(":id/unblock")
  @EditorialCapability("author")
  unblock(
    @OrgId() orgId: string,
    @Query("brandId", ParseUUIDPipe) brandId: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.topics.unblock(orgId, brandId, id);
  }

  @Delete(":id")
  @EditorialCapability("author")
  delete(
    @OrgId() orgId: string,
    @Query("brandId", ParseUUIDPipe) brandId: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.topics.delete(orgId, brandId, id);
  }

  @Post(":id/run")
  @EditorialCapability("author")
  run(
    @OrgId() orgId: string,
    @Query("brandId", ParseUUIDPipe) brandId: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(topicRunSchema)) body: TopicRun,
  ) {
    return this.topics.run(orgId, brandId, id, body);
  }
}
