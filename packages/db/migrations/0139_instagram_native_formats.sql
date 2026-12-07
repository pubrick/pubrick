-- A CHECK cannot unnest an array directly. Both write boundaries use the same
-- immutable validator so that only ordered media identities reach retained evidence.
CREATE FUNCTION public.pubrick_valid_instagram_publication(selection jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE
  asset jsonb;
  ids text[] := '{}';
  size_limit integer;
BEGIN
  IF jsonb_typeof(selection) IS DISTINCT FROM 'object'
    OR NOT (selection ?& ARRAY['format','revision','assets'])
    OR (selection - ARRAY['format','revision','assets']) <> '{}'::jsonb
    OR jsonb_typeof(selection->'revision') IS DISTINCT FROM 'number'
    OR selection->>'revision' !~ '^[1-9][0-9]{0,9}$'
    OR jsonb_typeof(selection->'assets') IS DISTINCT FROM 'array'
  THEN RETURN false; END IF;
  IF (selection->>'revision')::bigint > 2147483647 THEN RETURN false; END IF;
  IF selection->>'format' = 'carousel' AND jsonb_array_length(selection->'assets') BETWEEN 2 AND 10 THEN
    size_limit := 8000000;
  ELSIF selection->>'format' = 'reel' AND jsonb_array_length(selection->'assets') = 1 THEN
    size_limit := 100663296;
  ELSE RETURN false; END IF;

  FOR asset IN SELECT value FROM jsonb_array_elements(selection->'assets') LOOP
    IF jsonb_typeof(asset) IS DISTINCT FROM 'object'
      OR NOT (asset ?& ARRAY['mediaId','sha256','mimeType','width','height','byteSize'])
      OR (asset - ARRAY['mediaId','sha256','mimeType','width','height','byteSize']) <> '{}'::jsonb
      OR jsonb_typeof(asset->'mediaId') IS DISTINCT FROM 'string'
      OR asset->>'mediaId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      OR asset->>'mediaId' = ANY(ids)
      OR jsonb_typeof(asset->'sha256') IS DISTINCT FROM 'string'
      OR asset->>'sha256' !~ '^[a-f0-9]{64}$'
      OR jsonb_typeof(asset->'byteSize') IS DISTINCT FROM 'number'
      OR asset->>'byteSize' !~ '^[1-9][0-9]{0,8}$'
    THEN RETURN false; END IF;
    IF (asset->>'byteSize')::integer > size_limit THEN RETURN false; END IF;
    IF selection->>'format' = 'carousel' THEN
      IF NOT (asset @> '{"mimeType":"image/jpeg","width":1080,"height":1350}') THEN RETURN false; END IF;
    ELSIF NOT (asset @> '{"mimeType":"video/mp4","width":720,"height":1280}') THEN RETURN false;
    END IF;
    ids := array_append(ids, asset->>'mediaId');
  END LOOP;
  RETURN true;
END;
$$;
--> statement-breakpoint
ALTER TABLE "meta_publication_stages" DROP CONSTRAINT "meta_publication_stages_input_check";--> statement-breakpoint
ALTER TABLE "adaptations" ADD COLUMN "instagram_publication" jsonb;--> statement-breakpoint
ALTER TABLE "adaptations" ADD CONSTRAINT "adaptations_instagram_publication_check" CHECK ("adaptations"."instagram_publication" is null or public.pubrick_valid_instagram_publication("adaptations"."instagram_publication"));--> statement-breakpoint
ALTER TABLE "meta_publication_stages" ADD CONSTRAINT "meta_publication_stages_input_check" CHECK (coalesce(
        jsonb_typeof("meta_publication_stages"."frozen_input") = 'object'
        and "meta_publication_stages"."frozen_input" ?& array['version','platform','text']
        and "meta_publication_stages"."frozen_input"->'version' = '1'::jsonb
        and "meta_publication_stages"."frozen_input"->>'platform' = "meta_publication_stages"."platform"
        and jsonb_typeof("meta_publication_stages"."frozen_input"->'text') = 'string'
        and length("meta_publication_stages"."frozen_input"->>'text') <= 4096
        and ("meta_publication_stages"."frozen_input" - array['version','platform','text','image','instagramPublication']::text[]) = '{}'::jsonb
        and (
          ("meta_publication_stages"."platform" = 'threads' and not ("meta_publication_stages"."frozen_input" ?| array['image','instagramPublication']))
          or (
            "meta_publication_stages"."platform" = 'instagram_native' and not ("meta_publication_stages"."frozen_input" ? 'image')
            and "meta_publication_stages"."frozen_input" ? 'instagramPublication'
            and public.pubrick_valid_instagram_publication("meta_publication_stages"."frozen_input"->'instagramPublication')
          )
          or (
            "meta_publication_stages"."platform" = 'instagram_native'
            and not ("meta_publication_stages"."frozen_input" ? 'instagramPublication')
            and jsonb_typeof("meta_publication_stages"."frozen_input"->'image') = 'object'
            and ("meta_publication_stages"."frozen_input"->'image') ?& array['mediaId','sha256','mimeType','width','height','byteSize']
            and (("meta_publication_stages"."frozen_input"->'image') - array['mediaId','sha256','mimeType','width','height','byteSize']::text[]) = '{}'::jsonb
            and jsonb_typeof("meta_publication_stages"."frozen_input"->'image'->'mediaId') = 'string'
            and "meta_publication_stages"."frozen_input"->'image'->>'mediaId' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
            and jsonb_typeof("meta_publication_stages"."frozen_input"->'image'->'sha256') = 'string'
            and "meta_publication_stages"."frozen_input"->'image'->>'sha256' ~ '^[a-f0-9]{64}$'
            and "meta_publication_stages"."frozen_input"->'image'->>'mimeType' = 'image/jpeg'
            and jsonb_typeof("meta_publication_stages"."frozen_input"->'image'->'width') = 'number'
            and case when "meta_publication_stages"."frozen_input"->'image'->>'width' ~ '^[1-9][0-9]{0,4}$' then ("meta_publication_stages"."frozen_input"->'image'->>'width')::integer <= 20000 else false end
            and jsonb_typeof("meta_publication_stages"."frozen_input"->'image'->'height') = 'number'
            and case when "meta_publication_stages"."frozen_input"->'image'->>'height' ~ '^[1-9][0-9]{0,4}$' then ("meta_publication_stages"."frozen_input"->'image'->>'height')::integer <= 20000 else false end
            and jsonb_typeof("meta_publication_stages"."frozen_input"->'image'->'byteSize') = 'number'
            and case when "meta_publication_stages"."frozen_input"->'image'->>'byteSize' ~ '^[1-9][0-9]{0,7}$' then ("meta_publication_stages"."frozen_input"->'image'->>'byteSize')::integer <= 10485760 else false end
          )
        ), false));