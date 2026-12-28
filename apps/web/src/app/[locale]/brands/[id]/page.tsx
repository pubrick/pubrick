"use client";

import {
  type BrandLinkPolicy,
  DEFAULT_CAMPAIGN_TEMPLATE,
  DEFAULT_UTM,
  hasInstagramCommentsScope,
  hasInstagramInsightsScope,
  hasOrganizationRole,
  isAvailablePlatform,
  isManualPlatform,
  isOrganizationManager,
  isPublishablePlatform,
  type LinkedInConnection,
  linkedinAuthorizationStartSchema,
  linkedinOrganizationIdSchema,
  type MetaConnectionProvider,
  metaAuthorizationStartSchema,
  NON_SECRET_FIELDS,
  PLATFORM_FIELDS,
  PLATFORM_IDS,
  PUBLISHABLE_PLATFORM_IDS,
} from "@pubrick/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { use, useCallback, useEffect, useRef, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { FeedSettings } from "@/components/feed-controls";
import {
  LinkedInConnectionActions,
  LinkedInConnectionSummary,
  LinkedInDestination,
} from "@/components/linkedin-connection";
import {
  InstagramPermissions,
  MetaConnectionActions,
  MetaConnectionSummary,
} from "@/components/meta-connection";
import { PostingScheduleSettings } from "@/components/posting-schedule-settings";
import { Advanced } from "@/components/ui/advanced";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { ListRow } from "@/components/ui/list-row";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api, errorMessage } from "@/lib/api";
import { authClient } from "@/lib/auth-client";
import { openLinkedInAuthorization } from "@/lib/linkedin";
import {
  isMetaConnectionProvider,
  openMetaAuthorization,
  readMetaConfiguration,
} from "@/lib/meta-connections";
import { channelLabel, credentialFieldLabel, platformName } from "@/lib/platform";
import { BrandImport } from "./brand-import";

type Channel = {
  id: string;
  platform: string;
  name: string;
  metricsAutoRefresh?: boolean;
  instagramActionsEnabled?: boolean;
  linkedinInsightsEnabled?: boolean;
  scheduledCount?: number;
  health?: { state: "ok" | "failed" | "unknown"; checkedAt: string | null };
  connectionTarget?: string | null;
  connection?: LinkedInConnection | null;
};
/**
 * Voice, audience and language shape generation. Description is used for
 * source relevance and topic suggestions, not generation instructions.
 */
type Brand = {
  id: string;
  name: string;
  description: string | null;
  voice: string | null;
  audience: string | null;
  contentLanguage: string;
  linkPolicy: BrandLinkPolicy | null;
  automaticClaimEvidence: boolean;
};
type VerifyResult = { ok: true; account: string; target: string } | { ok: false; reason: string };

type PlatformId = (typeof PLATFORM_IDS)[number];

// The add-channel form's id — the AppShell header's primary-action button
// lives outside the <form> element (constitution: submit is top-right in
// the toolbar, not at the bottom of the form) and is wired back to it via
// `form={FORM_ID}` on a real type="submit" button.
const FORM_ID = "channel-add-form";

// Explicit id (not Input's auto-generated one) so the empty state's action can
// focus the first field of the add form without lifting a ref just for that.
const NAME_INPUT_ID = "channel-name";

// The edit modal's form id: its Save button lives in the modal FOOTER, outside
// the <form>, and is wired back to it the same way the add form's header
// button is.
const EDIT_FORM_ID = "channel-edit-form";

// The brand-voice modal's form id — same arrangement, its Save is in the footer.
const VOICE_FORM_ID = "brand-voice-form";
const PROFILE_FORM_ID = "brand-profile-form";
const LINKS_FORM_ID = "brand-links-form";

// The language field's hint is a sibling paragraph rather than a placeholder:
// the field is always prefilled, so a placeholder would never be seen.
const LANGUAGE_HINT_ID = "brand-language-hint";

/**
 * The picker's two groups.
 *
 * Every platform this product names is still shown, and those with no
 * adapter are shown as what they are — `disabled`, under a heading that says
 * so — rather than hidden. Hiding them would answer "does Pubrick support this?"
 * with silence; the honest answer is "not yet", and this is a product whose
 * pitch is not overstating what it did. The browser will not let a disabled
 * option be selected, so nobody can reach the credential fields for one, and
 * `POST /api/channels` refuses the same set server-side (derived there from the
 * publisher registry) in case anything ever does.
 */
const OFFERED_PLATFORMS = PLATFORM_IDS.filter((p) => isAvailablePlatform(p));
const UNSUPPORTED_PLATFORMS = PLATFORM_IDS.filter((p) => !isAvailablePlatform(p));

/**
 * The picker's initial value, taken from the available set rather than
 * written down again: a hard-coded `"telegram"` would put an unselectable
 * platform in `platform` the day Telegram's adapter is the one that goes.
 */
const DEFAULT_PLATFORM: PlatformId = PUBLISHABLE_PLATFORM_IDS[0];

export default function BrandPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const t = useTranslations("Channels");
  const tb = useTranslations("Brands");
  /**
   * The refusals' own namespace. This screen renders a failure in FIVE places —
   * the sentence at the top, the one under the channel list, one inside each of
   * the two modals, and the verdict beside a channel's Test button — and they
   * are fed by exactly two calls into `errorMessage`: `describeError` and
   * `testConnection`. Both take this, or four of the five stay English.
   */
  const te = useTranslations("Errors");
  const tp = useTranslations("PostingSchedule");
  const tl = useTranslations("LinkedIn");
  const tm = useTranslations("MetaConnections");
  const locale = useLocale();
  const ti = useTranslations("Inbox");
  const router = useRouter();
  const { data: session } = authClient.useSession();
  const { data: organization } = authClient.useActiveOrganization();
  const activeMembers = organization?.members?.filter(
    (member) => member.userId === session?.user.id || member.user?.id === session?.user.id,
  );
  const activeRole = activeMembers?.map((member) => member.role).join(",");
  const canManageAccess = isOrganizationManager(activeRole);
  // Legacy members retain channel access; brand writes require a manager.
  const canEditBrandSettings = canManageAccess || hasOrganizationRole(activeRole, ["member"]);
  const canEditPostingTimes = canEditBrandSettings || hasOrganizationRole(activeRole, ["editor"]);
  const [brand, setBrand] = useState<Brand | null>(null);
  const [claimEvidenceBusy, setClaimEvidenceBusy] = useState(false);
  const [claimEvidenceError, setClaimEvidenceError] = useState<string | null>(null);
  const [brandRemovalOpen, setBrandRemovalOpen] = useState(false);
  const [brandRemovalName, setBrandRemovalName] = useState("");
  const [brandRemovalError, setBrandRemovalError] = useState<string | null>(null);
  const [brandRemovalBusy, setBrandRemovalBusy] = useState(false);
  const brandRemovalBusyRef = useRef(false);
  const closeBrandRemoval = useCallback(() => {
    if (brandRemovalBusyRef.current) return;
    setBrandRemovalOpen(false);
    setBrandRemovalName("");
    setBrandRemovalError(null);
  }, []);
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileName, setProfileName] = useState("");
  const [profileDescription, setProfileDescription] = useState("");
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileBusy, setProfileBusy] = useState(false);
  const closeProfileEditor = useCallback(() => setProfileOpen(false), []);
  const [linksOpen, setLinksOpen] = useState(false);
  const [websiteDraft, setWebsiteDraft] = useState("");
  const [campaignDraft, setCampaignDraft] = useState(DEFAULT_CAMPAIGN_TEMPLATE);
  const [platformDraft, setPlatformDraft] = useState<BrandLinkPolicy["platforms"]>({});
  const [linksError, setLinksError] = useState<string | null>(null);
  const [linksBusy, setLinksBusy] = useState(false);
  // `null` is "not asked yet / could not ask", never "none" — the same
  // distinction the title skeleton below already draws, and the one the
  // channels list was missing.
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [channelsError, setChannelsError] = useState<string | null>(null);
  const [platform, setPlatform] = useState<PlatformId>(DEFAULT_PLATFORM);
  const [linkedinPage, setLinkedinPage] = useState<{ brandId: string; id: string } | null>(null);
  const pageId = linkedinPage?.brandId === id ? linkedinPage.id : null;
  const validPageId =
    pageId === null || linkedinOrganizationIdSchema.safeParse(pageId.trim()).success;
  const [linkedinAvailable, setLinkedinAvailable] = useState<boolean | null>(null);
  const linkedinBlocked =
    platform === "linkedin" && (!canManageAccess || linkedinAvailable !== true || !validPageId);
  const [linkedinConfigurationError, setLinkedinConfigurationError] = useState<string | null>(null);
  const [linkedinConfigurationRetry, setLinkedinConfigurationRetry] = useState(0);
  const [insightsBrandId, setInsightsBrandId] = useState<string | null>(null);
  const [commentsBrandId, setCommentsBrandId] = useState<string | null>(null);
  const requestComments = platform === "instagram_native" && commentsBrandId === id;
  const requestInsights = platform === "instagram_native" && insightsBrandId === id;
  const [metaConfiguration, setMetaConfiguration] = useState<{
    brandId: string;
    providers: Record<MetaConnectionProvider, boolean>;
  } | null>(null);
  const [metaConfigurationError, setMetaConfigurationError] = useState<string | null>(null);
  const [metaConfigurationRetry, setMetaConfigurationRetry] = useState(0);
  const metaSelected = isMetaConnectionProvider(platform);
  const metaAvailable =
    metaConfiguration?.brandId === id
      ? metaConfiguration.providers[platform as MetaConnectionProvider] === true
      : false;
  const [name, setName] = useState("");
  const [creds, setCreds] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, VerifyResult | "loading">>({});
  const [settingBusy, setSettingBusy] = useState<Record<string, boolean>>({});
  const [settingError, setSettingError] = useState<Record<string, string>>({});
  // POST /api/channels is not idempotent: the same credentials submitted twice
  // make two channels, and every future post goes out twice. A click is a
  // discrete React event, so `disabled` is on the button in the DOM before an
  // impatient second click can be dispatched — and a disabled submit takes
  // Enter-in-the-field with it.
  const [busy, setBusy] = useState(false);
  const addBusyRef = useRef(false);
  const metaEntryMounted = useRef(true);
  const metaEntryScope = `${id}/${platform}`;
  const currentMetaEntryScope = useRef(metaEntryScope);
  currentMetaEntryScope.current = metaEntryScope;
  useEffect(() => {
    metaEntryMounted.current = true;
    return () => {
      metaEntryMounted.current = false;
    };
  }, []);
  // Removing a channel destroys credentials that are encrypted at rest and
  // never returned by any endpoint: nothing on this screen, and nothing in the
  // database, can put them back. Hence a confirmation — and a `Modal` rather
  // than `confirm()`, which the constitution bans.
  const [pendingRemoval, setPendingRemoval] = useState<Channel | null>(null);
  // Editing a channel is what makes rotating a revoked token something other
  // than deleting the channel and losing every scheduled post with it. The
  // credential fields open EMPTY, always: no endpoint returns the stored bag,
  // so there is nothing to prefill and a placeholder pretending otherwise would
  // be a lie the Save button would then act on.
  const [editing, setEditing] = useState<Channel | null>(null);
  const [postingChannel, setPostingChannel] = useState<Channel | null>(null);
  const [editName, setEditName] = useState("");
  const [editCreds, setEditCreds] = useState<Record<string, string>>({});
  const [editError, setEditError] = useState<string | null>(null);
  const [editBusy, setEditBusy] = useState(false);
  // The brand's own settings — the three fields every generation prompt
  // interpolates. Unlike the channel credentials above these ARE readable, so
  // the modal opens prefilled with what is stored and Save sends all three:
  // clearing a field is a deliberate act with a meaning (the prompt omits the
  // line rather than telling the model the voice is empty).
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [voiceDraft, setVoiceDraft] = useState("");
  const [audienceDraft, setAudienceDraft] = useState("");
  const [languageDraft, setLanguageDraft] = useState("");
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceBusy, setVoiceBusy] = useState(false);

  // A 403 from ActiveOrgGuard means the account has no organization yet — that is
  // an onboarding step, not an error to show the user. Every other failure
  // (including a network failure, which api() now wraps as ApiError(0, ...))
  // renders through errorMessage() so nobody sees a raw browser error string.
  // Returns the sentence to show, or null when it has been handled by
  // navigating away.
  const describeError = useCallback(
    (err: unknown): string | null => {
      if (err instanceof ApiError && err.noActiveOrg) {
        router.replace(`/${locale}/onboarding`);
        return null;
      }
      return errorMessage(err, t("genericError"), te);
    },
    [router, locale, t, te],
  );

  const channelRead = useRef(0);
  const loadChannels = useCallback(() => {
    const read = ++channelRead.current;
    setChannelsError(null);
    api<Channel[]>(`/api/channels?brandId=${id}`)
      .then((rows) => {
        if (read === channelRead.current) setChannels(rows);
      })
      .catch((err) => {
        if (read !== channelRead.current) return;
        // This used to be `.catch(() => {})`. A 500 or a dead network then
        // rendered the brand name, the "Channels" heading and the add form
        // with no list — which is precisely what a brand with no channels
        // looks like, so the reader concluded there were none and started
        // adding a duplicate of one that already exists.
        const message = describeError(err);
        if (message === null) return;
        setChannels(null);
        setChannelsError(message);
      });
  }, [id, describeError]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: The retry counter repeats a failed read without changing the selected platform.
  useEffect(() => {
    if (platform !== "linkedin" || !canManageAccess) return;
    let active = true;
    setLinkedinAvailable(null);
    setLinkedinConfigurationError(null);
    api<{ available: boolean }>(`/api/channels/linkedin/configuration?brandId=${id}`)
      .then((result) => {
        if (active) setLinkedinAvailable(result.available === true);
      })
      .catch((caught) => {
        if (active) setLinkedinConfigurationError(describeError(caught));
      });
    return () => {
      active = false;
    };
  }, [platform, canManageAccess, id, describeError, linkedinConfigurationRetry]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: A deliberate retry repeats the selected provider's configuration read.
  useEffect(() => {
    if (!metaSelected || !canManageAccess) return;
    let active = true;
    setMetaConfiguration(null);
    setMetaConfigurationError(null);
    api<unknown>(`/api/channels/meta/configuration?brandId=${id}`)
      .then((value) => {
        const providers = readMetaConfiguration(value);
        if (active) setMetaConfiguration({ brandId: id, providers });
      })
      .catch((caught) => {
        if (active) setMetaConfigurationError(describeError(caught));
      });
    return () => {
      active = false;
    };
  }, [platform, metaSelected, canManageAccess, id, describeError, metaConfigurationRetry]);

  const load = useCallback(() => {
    api<Brand>(`/api/brands/${id}`)
      .then(setBrand)
      .catch((err) => setError(describeError(err)));
    loadChannels();
  }, [id, describeError, loadChannels]);

  useEffect(load, [load]);
  useEffect(() => {
    // Read the cache while this screen stays open; the GET never tests a token.
    const timer = window.setInterval(loadChannels, 5 * 60_000);
    return () => {
      channelRead.current++;
      window.clearInterval(timer);
    };
  }, [loadChannels]);

  function startProfileEditing() {
    if (!brand) return;
    setProfileName(brand.name);
    setProfileDescription(brand.description ?? "");
    setProfileError(null);
    setProfileOpen(true);
  }

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    setProfileError(null);
    setProfileBusy(true);
    try {
      const updated = await api<Brand>(`/api/brands/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ name: profileName.trim(), description: profileDescription.trim() }),
      });
      setBrand(updated);
      setProfileOpen(false);
    } catch (err) {
      setProfileError(describeError(err));
    } finally {
      setProfileBusy(false);
    }
  }

  async function removeBrand() {
    if (
      !brand ||
      !canManageAccess ||
      brandRemovalName !== brand.name ||
      brandRemovalBusyRef.current
    )
      return;
    brandRemovalBusyRef.current = true;
    setBrandRemovalBusy(true);
    setBrandRemovalError(null);
    try {
      await api(`/api/brands/${id}`, { method: "DELETE" });
      router.replace(`/${locale}/brands`);
      router.refresh();
    } catch (err) {
      setBrandRemovalError(describeError(err));
    } finally {
      brandRemovalBusyRef.current = false;
      setBrandRemovalBusy(false);
    }
  }

  async function addChannel(e: React.FormEvent) {
    e.preventDefault();
    if (
      addBusyRef.current ||
      linkedinBlocked ||
      (metaSelected && (!canManageAccess || !metaAvailable))
    )
      return;
    addBusyRef.current = true;
    setError(null);
    setBusy(true);
    try {
      if (isMetaConnectionProvider(platform)) {
        const body = metaAuthorizationStartSchema.parse({
          provider: platform,
          ...(requestComments && { requestComments }),
          ...(requestInsights && { requestInsights }),
          brandId: id,
          name,
          locale,
        });
        const result = await api("/api/channels/meta/authorize", {
          method: "POST",
          body: JSON.stringify(body),
        });
        if (metaEntryMounted.current && currentMetaEntryScope.current === metaEntryScope)
          openMetaAuthorization(platform, result);
        return;
      }
      if (platform === "linkedin") {
        const body = linkedinAuthorizationStartSchema.parse({
          brandId: id,
          name,
          locale,
          ...(pageId !== null && { organizationId: pageId.trim() }),
        });
        openLinkedInAuthorization(
          await api("/api/channels/linkedin/authorize", {
            method: "POST",
            body: JSON.stringify(body),
          }),
        );
        return;
      }
      await api("/api/channels", {
        method: "POST",
        body: JSON.stringify({
          brandId: id,
          platform,
          name,
          ...(isManualPlatform(platform) ? {} : { credentials: creds }),
        }),
      });
      setName("");
      setCreds({});
      load();
    } catch (err) {
      setError(describeError(err));
    } finally {
      addBusyRef.current = false;
      setBusy(false);
    }
  }

  async function remove(channelId: string) {
    setError(null);
    setPendingRemoval(null);
    try {
      await api(`/api/channels/${channelId}`, { method: "DELETE" });
      load();
    } catch (err) {
      setError(describeError(err));
    }
  }

  /**
   * STABLE, and that is load-bearing rather than tidiness. `Modal`'s focus-trap
   * effect depends on `[open, onClose]`, and its body focuses the dialog: a new
   * closure here on every render re-runs that effect on every keystroke and
   * pulls focus out of whatever field is being typed into. The symptom is a
   * credential field that accepts exactly one character — which is how this was
   * found, by the rotation test above. The removal modal never noticed because
   * it has nothing to type into.
   */
  const closeEditor = useCallback(() => setEditing(null), []);

  function startEditing(channel: Channel) {
    setEditing(channel);
    setEditName(channel.name);
    setEditCreds({});
    setEditError(null);
  }

  async function saveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (editing === null) return;
    const fields = PLATFORM_FIELDS[editing.platform as PlatformId] ?? [];
    const filled = fields.filter((f) => (editCreds[f] ?? "").trim() !== "");
    // ALL OR NOTHING, and refused here rather than sent. `PATCH /channels/:id`
    // REPLACES the stored bag — it cannot merge, because no endpoint returns
    // what is already there to merge into. A half-filled form would therefore
    // install a chatId with no botToken beside it, and the channel would fail
    // at the one moment that matters, the next send.
    if (filled.length > 0 && filled.length < fields.length) {
      setEditError(t("editCredsPartial"));
      return;
    }
    setEditError(null);
    setEditBusy(true);
    try {
      await api(`/api/channels/${editing.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: editName,
          ...(filled.length === 0 ? {} : { credentials: editCreds }),
        }),
      });
      setEditing(null);
      // A rotation invalidates whatever the last connection test said about
      // this channel, so the verdict beside it is dropped rather than left to
      // describe a token that is gone.
      setTestResults((prev) => {
        const next = { ...prev };
        delete next[editing.id];
        return next;
      });
      if (filled.length > 0) {
        setChannels(
          (current) =>
            current?.map((channel) =>
              channel.id === editing.id
                ? { ...channel, health: { state: "unknown", checkedAt: null } }
                : channel,
            ) ?? null,
        );
      }
      load();
    } catch (err) {
      setEditError(describeError(err));
    } finally {
      setEditBusy(false);
    }
  }

  /**
   * STABLE for the same reason `closeEditor` is: `Modal`'s focus-trap effect
   * depends on `[open, onClose]`, and a new closure on every render re-runs it
   * on every keystroke, pulling focus out of the field being typed into. The
   * symptom is a textarea that accepts exactly one character.
   */
  const closeVoiceEditor = useCallback(() => setVoiceOpen(false), []);
  const closeLinksEditor = useCallback(() => setLinksOpen(false), []);

  function startLinksEditing() {
    if (!brand) return;
    setWebsiteDraft(brand.linkPolicy?.website ?? "");
    setCampaignDraft(brand.linkPolicy?.campaignTemplate ?? DEFAULT_CAMPAIGN_TEMPLATE);
    setPlatformDraft(brand.linkPolicy?.platforms ?? {});
    setLinksError(null);
    setLinksOpen(true);
  }

  async function saveLinks(e: React.FormEvent) {
    e.preventDefault();
    setLinksError(null);
    setLinksBusy(true);
    try {
      const linkPolicy = websiteDraft.trim()
        ? {
            website: websiteDraft.trim(),
            campaignTemplate: campaignDraft.trim(),
            platforms: platformDraft,
          }
        : null;
      const updated = await api<Brand>(`/api/brands/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ linkPolicy }),
      });
      setBrand(updated);
      setLinksOpen(false);
    } catch (err) {
      setLinksError(describeError(err));
    } finally {
      setLinksBusy(false);
    }
  }

  function startVoiceEditing() {
    if (brand === null) return;
    setVoiceDraft(brand.voice ?? "");
    setAudienceDraft(brand.audience ?? "");
    setLanguageDraft(brand.contentLanguage);
    setVoiceError(null);
    setVoiceOpen(true);
  }

  /**
   * Writes the three fields the model is instructed with.
   *
   * All three go in one PATCH, including the ones that did not change: this is
   * a form, not a diff, and `brandUpdateSchema` accepts each independently. An
   * empty voice or audience is sent as `""` on purpose — that is how a person
   * un-sets one, and the prompt builder omits an empty line rather than telling
   * the model the brand's voice is nothing.
   */
  async function saveVoice(e: React.FormEvent) {
    e.preventDefault();
    setVoiceError(null);
    setVoiceBusy(true);
    try {
      const updated = await api<Brand>(`/api/brands/${id}`, {
        method: "PATCH",
        body: JSON.stringify({
          voice: voiceDraft,
          audience: audienceDraft,
          contentLanguage: languageDraft,
        }),
      });
      // The server's row, not the draft: `contentLanguage` has a default and
      // every field is bounded there, so the card must show what was stored.
      setBrand(updated);
      setVoiceOpen(false);
    } catch (err) {
      setVoiceError(describeError(err));
    } finally {
      setVoiceBusy(false);
    }
  }

  async function toggleAutomaticClaimEvidence() {
    if (!brand || claimEvidenceBusy || !canManageAccess) return;
    setClaimEvidenceBusy(true);
    setClaimEvidenceError(null);
    try {
      const updated = await api<Brand>(`/api/brands/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ automaticClaimEvidence: !brand.automaticClaimEvidence }),
      });
      setBrand(updated);
    } catch (err) {
      setClaimEvidenceError(describeError(err));
    } finally {
      setClaimEvidenceBusy(false);
    }
  }

  async function testConnection(channelId: string) {
    setTestResults((prev) => ({ ...prev, [channelId]: "loading" }));
    try {
      const result = await api<VerifyResult>(`/api/channels/${channelId}/test`, { method: "POST" });
      setTestResults((prev) => ({ ...prev, [channelId]: result }));
      // Read the persisted CAS result. A concurrent token rotation can make
      // this Test answer true for an older token without making it current.
      loadChannels();
    } catch (err) {
      // errorMessage() keeps a specific 4xx verdict from the verify endpoint
      // ("wrong bot token", etc.) but swaps a network/5xx failure for the
      // translated generic text instead of a raw browser error string.
      setTestResults((prev) => ({
        ...prev,
        [channelId]: { ok: false, reason: errorMessage(err, t("genericError"), te) },
      }));
    }
  }

  async function toggleSetting(
    channel: Channel,
    setting:
      | "metricsAutoRefresh"
      | "linkedinInsightsEnabled"
      | "instagramActionsEnabled" = "metricsAutoRefresh",
  ) {
    const isCurrentBrand = () =>
      metaEntryMounted.current && currentMetaEntryScope.current.startsWith(`${id}/`);
    setSettingBusy((previous) => ({ ...previous, [channel.id]: true }));
    setSettingError((previous) => ({ ...previous, [channel.id]: "" }));
    try {
      const updated = await api<Channel>(`/api/channels/${channel.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          [setting]: !channel[setting],
          ...(setting === "instagramActionsEnabled" && {
            expectedGeneration: channel.connection?.generation,
          }),
        }),
      });
      if (!isCurrentBrand()) return;
      // A poll started before the PATCH may still carry the previous permission.
      channelRead.current++;
      setChannels(
        (previous) => previous?.map((item) => (item.id === channel.id ? updated : item)) ?? null,
      );
    } catch (err) {
      if (!isCurrentBrand()) return;
      if (setting === "instagramActionsEnabled") {
        // A lost response can mean a successful write. Reconcile before offering another toggle.
        setChannels(null);
        loadChannels();
      }
      const message = describeError(err);
      if (message) setSettingError((previous) => ({ ...previous, [channel.id]: message }));
    } finally {
      setSettingBusy((previous) => ({ ...previous, [channel.id]: false }));
    }
  }

  const fields = PLATFORM_FIELDS[platform];

  return (
    <AppShell
      title={brand ? brand.name : <Skeleton lines={1} className="w-40" />}
      primaryAction={
        canEditBrandSettings && (
          <Button
            className="min-h-11"
            type="submit"
            form={FORM_ID}
            disabled={
              busy || linkedinBlocked || (metaSelected && (!canManageAccess || !metaAvailable))
            }
          >
            {metaSelected ? tm("connect") : platform === "linkedin" ? tl("connect") : t("add")}
          </Button>
        )
      }
    >
      {postingChannel && (
        <PostingScheduleSettings
          channelId={postingChannel.id}
          channelName={postingChannel.name}
          onClose={() => setPostingChannel(null)}
        />
      )}
      <div className="mb-5 flex flex-wrap gap-4 text-sm font-medium">
        <Link href={`/${locale}/brands/${id}/sources`} className="text-accent underline">
          {tb("sourcesLink")}
        </Link>
        <Link href={`/${locale}/brands/${id}/calendar`} className="text-accent underline">
          {tb("calendarLink")}
        </Link>
        <Link href={`/${locale}/brands/${id}/topics`} className="text-accent underline">
          {tb("topicsLink")}
        </Link>
        <Link href={`/${locale}/brands/${id}/autopilot`} className="text-accent underline">
          {tb("autopilotLink")}
        </Link>
        <Link href={`/${locale}/brands/${id}/media`} className="text-accent underline">
          {tb("mediaLink")}
        </Link>
        <Link href={`/${locale}/brands/${id}/analytics`} className="text-accent underline">
          {tb("analyticsLink")}
        </Link>
        <Link href={`/${locale}/brands/${id}/publications`} className="text-accent underline">
          {tb("publicationsLink")}
        </Link>
        <Link
          href={`/${locale}/brands/${id}/inbox`}
          className="inline-flex min-h-11 items-center text-accent underline"
        >
          {ti("title")}
        </Link>
        {canManageAccess && (
          <Link href={`/${locale}/brands/${id}/access`} className="text-accent underline">
            {tb("accessLink")}
          </Link>
        )}
      </div>
      {error && (
        <p role="alert" className="mb-4 text-sm text-danger">
          {error}
        </p>
      )}

      <Card className="mb-6">
        <div className="mb-2 flex items-start justify-between gap-3">
          <h2 className="text-lg font-semibold text-fg">{tb("profileTitle")}</h2>
          {canManageAccess && (
            <>
              <Button
                size="sm"
                variant="secondary"
                type="button"
                onClick={startProfileEditing}
                disabled={!brand}
              >
                {tb("profileEdit")}
              </Button>
              {brand && <BrandImport brandId={id} onApplied={load} />}
            </>
          )}
        </div>
        <p className="mb-4 text-sm text-fg-secondary">{tb("descriptionHint")}</p>
        {brand === null ? (
          <div aria-busy="true">
            <Skeleton lines={2} />
          </div>
        ) : (
          <dl className="grid gap-4 sm:grid-cols-2">
            <div>
              <dt className="text-sm font-medium text-fg-secondary">{tb("nameLabel")}</dt>
              <dd className="mt-1 break-words text-sm text-fg">{brand.name}</dd>
            </div>
            <div>
              <dt className="text-sm font-medium text-fg-secondary">{tb("descriptionLabel")}</dt>
              <dd
                className={
                  brand.description?.trim()
                    ? "mt-1 whitespace-pre-wrap text-sm text-fg"
                    : "mt-1 text-sm text-fg-tertiary"
                }
              >
                {brand.description?.trim() ? brand.description : tb("descriptionUnset")}
              </dd>
            </div>
          </dl>
        )}
      </Card>

      {/* Voice, audience and content language are interpolated into generation
          instructions. Description above has a separate targeting purpose. */}
      <Card className="mb-6">
        <div className="mb-2 flex items-start justify-between gap-3">
          <h2 className="text-lg font-semibold text-fg">{tb("voiceTitle")}</h2>
          {canManageAccess && (
            <Button
              size="sm"
              variant="secondary"
              type="button"
              onClick={startVoiceEditing}
              disabled={brand === null}
            >
              {tb("voiceEdit")}
            </Button>
          )}
        </div>
        <p className="mb-4 text-sm text-fg-secondary">{tb("voiceHint")}</p>
        {brand === null ? (
          <div aria-busy="true">
            <Skeleton lines={3} />
          </div>
        ) : (
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {[
              { key: "voice", label: tb("voiceLabel"), value: brand.voice },
              { key: "audience", label: tb("audienceLabel"), value: brand.audience },
              { key: "language", label: tb("languageLabel"), value: brand.contentLanguage },
            ].map((field) => (
              <div key={field.key} className="flex min-w-0 flex-col gap-1">
                <dt className="text-sm font-medium text-fg-secondary">{field.label}</dt>
                <dd
                  className={
                    (field.value ?? "").trim() === ""
                      ? "text-sm text-fg-tertiary"
                      : "whitespace-pre-wrap text-sm text-fg"
                  }
                >
                  {(field.value ?? "").trim() === "" ? tb("voiceUnset") : field.value}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </Card>

      <Card className="mb-6">
        <div className="mb-2 flex items-start justify-between gap-3">
          <h2 className="text-lg font-semibold text-fg">{tb("linksTitle")}</h2>
          {canManageAccess && (
            <Button
              size="sm"
              variant="secondary"
              type="button"
              onClick={startLinksEditing}
              disabled={!brand}
            >
              {tb("linksEdit")}
            </Button>
          )}
        </div>
        <p className="text-sm text-fg-secondary">{tb("linksHint")}</p>
        {brand?.linkPolicy ? (
          <p className="mt-3 break-all text-sm font-medium text-fg">{brand.linkPolicy.website}</p>
        ) : (
          <p className="mt-3 text-sm text-fg-tertiary">{tb("linksUnset")}</p>
        )}
      </Card>

      <Card className="mb-6">
        <h2 className="text-lg font-semibold text-fg">{tb("knowledgeTitle")}</h2>
        <p className="mt-2 text-sm text-fg-secondary">{tb("knowledgeHint")}</p>
        <Link
          href={`/${locale}/brands/${id}/knowledge`}
          className="mt-3 inline-block text-sm font-semibold text-accent underline-offset-2 hover:underline"
        >
          {tb("knowledgeOpen")}
        </Link>
      </Card>

      <Advanced
        className="mb-6"
        label={tb("automaticClaimEvidenceTitle")}
        dirty={brand?.automaticClaimEvidence ?? false}
      >
        <div className="flex items-start justify-end gap-3">
          {canManageAccess && (
            <Button
              size="sm"
              variant="secondary"
              type="button"
              disabled={!brand || claimEvidenceBusy}
              onClick={() => void toggleAutomaticClaimEvidence()}
              aria-label={`${tb("automaticClaimEvidenceTitle")}: ${brand?.automaticClaimEvidence ? tb("automaticClaimEvidenceDisable") : tb("automaticClaimEvidenceEnable")}`}
            >
              {brand?.automaticClaimEvidence
                ? tb("automaticClaimEvidenceDisable")
                : tb("automaticClaimEvidenceEnable")}
            </Button>
          )}
        </div>
        <p className="mt-2 text-sm text-fg-secondary">{tb("automaticClaimEvidenceHint")}</p>
        <p className="mt-2 text-sm text-fg-secondary">{tb("automaticClaimEvidenceCost")}</p>
        {claimEvidenceError && (
          <p role="alert" className="mt-2 text-sm text-danger">
            {claimEvidenceError}
          </p>
        )}
      </Advanced>

      <h2 id="channels" className="mb-3 scroll-mt-6 text-lg font-semibold text-fg">
        {t("title")}
      </h2>

      {/* Failed / not answered yet / genuinely none — three different things
          to say, where there used to be one silence for all three. */}
      {channelsError !== null ? (
        <Card padded={false} className="mb-6">
          <EmptyState
            title={t("listError")}
            action={
              <Button variant="secondary" size="sm" type="button" onClick={load}>
                {t("retry")}
              </Button>
            }
          />
          <p role="alert" className="px-6 pb-6 text-center text-sm text-danger">
            {channelsError}
          </p>
        </Card>
      ) : channels === null ? (
        <div aria-busy="true" className="mb-6 rounded-card border border-border bg-panel px-4 py-3">
          <Skeleton lines={2} />
        </div>
      ) : channels.length === 0 ? (
        <Card padded={false} className="mb-6">
          <EmptyState
            title={t("empty")}
            action={
              canEditBrandSettings && (
                <Button
                  variant="secondary"
                  size="sm"
                  type="button"
                  onClick={() => document.getElementById(NAME_INPUT_ID)?.focus()}
                >
                  {t("emptyAddAction")}
                </Button>
              )
            }
          />
        </Card>
      ) : (
        <div className="mb-6 overflow-hidden rounded-card border border-border bg-panel">
          {channels.map((c) => {
            const result = testResults[c.id];
            const health = c.health?.state ?? "unknown";
            const instagramActions =
              canManageAccess &&
              c.platform === "instagram_native" &&
              c.connection?.generation !== undefined &&
              (c.instagramActionsEnabled ||
                (c.connection.state === "connected" &&
                  !!c.connection.account &&
                  hasInstagramCommentsScope(c.connection.scopes)));
            const instagramMetrics =
              canManageAccess &&
              c.platform === "instagram_native" &&
              (c.metricsAutoRefresh ||
                (c.connection?.state === "connected" &&
                  hasInstagramInsightsScope(c.connection.scopes)));
            const linkedinPage =
              canManageAccess &&
              c.platform === "linkedin" &&
              c.connectionTarget?.startsWith("urn:li:organization:");
            const linkedinMetrics = linkedinPage && c.linkedinInsightsEnabled;
            const metricsLabel = instagramMetrics ? tm : linkedinMetrics ? tl : t;
            return (
              <ListRow
                key={c.id}
                actionsBelow
                title={channelLabel(c.platform, c.name)}
                meta={
                  // Plain strings for the loading/ok cases — NOT wrapped in an
                  // extra <span> — because ListRow already wraps `meta` in one
                  // span of its own; a redundant inner span would give the ok
                  // case's exact-text test two elements with identical
                  // textContent and RTL's getByText would refuse to pick one.
                  // The failure case needs a real element for role="alert", so
                  // it stays an element — that test matches by role, not text,
                  // so the double wrapper there is harmless.
                  settingError[c.id] ? (
                    <span role="alert" className="text-danger">
                      {settingError[c.id]}
                    </span>
                  ) : isManualPlatform(c.platform) ? (
                    t("manualMeta")
                  ) : (
                    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                      {c.platform === "linkedin" && (
                        <LinkedInConnectionSummary
                          connection={c.connection}
                          target={c.connectionTarget}
                        />
                      )}
                      {isMetaConnectionProvider(c.platform) && (
                        <MetaConnectionSummary provider={c.platform} connection={c.connection} />
                      )}
                      {c.platform !== "linkedin" && !isMetaConnectionProvider(c.platform) && (
                        <StatusBadge
                          status={
                            health === "ok" ? "published" : health === "failed" ? "review" : "draft"
                          }
                        >
                          {t(`health.${health}`)}
                        </StatusBadge>
                      )}
                      {c.connectionTarget && c.platform !== "linkedin" && (
                        <span className="break-all">
                          {t("connectedTarget", { target: c.connectionTarget })}
                        </span>
                      )}
                      {result === "loading" ? (
                        "…"
                      ) : result && !result.ok ? (
                        <span role="alert" className="text-danger">
                          {result.reason}
                        </span>
                      ) : result?.ok ? (
                        t("testOk", { account: result.account, target: result.target })
                      ) : null}
                      {(c.scheduledCount ?? 0) > 0 &&
                        t("scheduledDependents", { count: c.scheduledCount ?? 0 })}
                    </span>
                  )
                }
                metaClassName="whitespace-normal"
                trailing={
                  <>
                    {canEditPostingTimes && isPublishablePlatform(c.platform) && (
                      <Button size="sm" variant="secondary" onClick={() => setPostingChannel(c)}>
                        {tp("settingsAction")}
                      </Button>
                    )}
                    {canEditBrandSettings && (
                      <>
                        {canManageAccess && c.platform === "linkedin" && (
                          <LinkedInConnectionActions
                            brandId={id}
                            channel={c}
                            onChanged={loadChannels}
                          />
                        )}
                        {canManageAccess && isMetaConnectionProvider(c.platform) && (
                          <MetaConnectionActions
                            brandId={id}
                            provider={c.platform}
                            channel={c}
                            onChanged={loadChannels}
                          />
                        )}
                        {instagramActions && (
                          <span className="flex min-w-0 max-w-sm flex-col items-start gap-1">
                            <Button
                              className="min-h-11 h-auto py-2"
                              variant="secondary"
                              size="sm"
                              disabled={settingBusy[c.id]}
                              aria-describedby={`instagram-actions-${c.id}`}
                              onClick={() => toggleSetting(c, "instagramActionsEnabled")}
                            >
                              {tm(c.instagramActionsEnabled ? "disableActions" : "allowActions")}
                            </Button>
                            <span
                              className="text-xs text-fg-secondary"
                              id={`instagram-actions-${c.id}`}
                            >
                              {tm("actionsHint")}
                            </span>
                          </span>
                        )}
                        {linkedinPage && (
                          <div className="flex flex-col items-start gap-1">
                            <Button
                              className="min-h-11"
                              variant="secondary"
                              size="sm"
                              disabled={
                                settingBusy[c.id] ||
                                (!linkedinMetrics && c.connection?.state !== "connected")
                              }
                              aria-describedby={`linkedin-metrics-${c.id}`}
                              onClick={() => toggleSetting(c, "linkedinInsightsEnabled")}
                            >
                              {linkedinMetrics ? tl("disableInsights") : tl("enableInsights")}
                            </Button>
                            <span
                              className="max-w-sm text-xs text-fg-secondary"
                              id={`linkedin-metrics-${c.id}`}
                            >
                              {tl("insightsHelp")}
                            </span>
                          </div>
                        )}
                        {(c.platform === "vk" || instagramMetrics || linkedinMetrics) && (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={settingBusy[c.id]}
                            onClick={() => toggleSetting(c)}
                            aria-label={
                              c.metricsAutoRefresh
                                ? metricsLabel("autoMetricsDisable")
                                : metricsLabel("autoMetricsEnable")
                            }
                            title={metricsLabel("autoMetricsHint")}
                          >
                            {linkedinMetrics
                              ? tl(
                                  c.metricsAutoRefresh ? "autoMetricsDisable" : "autoMetricsEnable",
                                )
                              : c.metricsAutoRefresh
                                ? t("autoMetricsOn")
                                : t("autoMetricsOff")}
                          </Button>
                        )}
                        {!isManualPlatform(c.platform) && (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => testConnection(c.id)}
                          >
                            {t("test")}
                          </Button>
                        )}
                        <Button size="sm" variant="secondary" onClick={() => startEditing(c)}>
                          {t("edit")}
                        </Button>
                        {/* Deliberately a plain visible Button, not tucked behind
                        the Menu component: a page test looks this up directly
                        via getByRole("button", { name: /remove/i }) with no
                        prior click to open anything — putting it in a Menu
                        (whose items render role="menuitem", not "button",
                        and stay hidden until the trigger opens) would break
                        that lookup. It opens the confirmation below; it is not
                        the delete. */}
                        <Button size="sm" variant="danger" onClick={() => setPendingRemoval(c)}>
                          {t("remove")}
                        </Button>
                      </>
                    )}
                  </>
                }
              />
            );
          })}
        </div>
      )}

      {canEditBrandSettings && (
        <Card>
          <form id={FORM_ID} onSubmit={addChannel} className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-3">
              <Select
                label={t("platformLabel")}
                disabled={busy}
                value={platform}
                onChange={(e) => {
                  setPlatform(e.target.value as PlatformId);
                  setLinkedinPage(null);
                  setInsightsBrandId(null);
                  setCommentsBrandId(null);
                  // Drop the previous platform's values: leftover keys would be
                  // submitted and encrypted alongside (or instead of) the ones
                  // this platform needs.
                  setCreds({});
                  setMetaConfiguration(null);
                  setMetaConfigurationError(null);
                }}
                className="min-h-11 min-w-[160px]"
              >
                {OFFERED_PLATFORMS.map((p) => (
                  <option
                    key={p}
                    value={p}
                    disabled={(p === "linkedin" || isMetaConnectionProvider(p)) && !canManageAccess}
                  >
                    {isMetaConnectionProvider(p) ? tm(`providers.${p}`) : platformName(p)}
                  </option>
                ))}
                {/* Named, and plainly marked as not yet deliverable. Disabled
                  rather than hidden: hiding them answers "does Pubrick support
                  a platform?" with silence, and this is the product that refuses to
                  overstate what it can do. The browser will not select a
                  disabled option, so the credential fields for one are
                  unreachable — and `POST /api/channels` refuses the same set
                  anyway, derived from the publisher registry. */}
                {UNSUPPORTED_PLATFORMS.length > 0 && (
                  <optgroup label={t("platformUnsupported")}>
                    {UNSUPPORTED_PLATFORMS.map((p) => (
                      <option key={p} value={p} disabled>
                        {platformName(p)}
                      </option>
                    ))}
                  </optgroup>
                )}
              </Select>
              <Input
                id={NAME_INPUT_ID}
                value={name}
                disabled={busy}
                onChange={(e) => setName(e.target.value)}
                label={t("namePlaceholder")}
                required
                className="min-h-11 min-w-[200px] flex-1"
              />
            </div>
            <div className="flex flex-wrap gap-3">
              {fields.map((f) => (
                <Input
                  key={f}
                  type={NON_SECRET_FIELDS.has(f) ? "text" : "password"}
                  autoComplete="off"
                  value={creds[f] ?? ""}
                  onChange={(e) => setCreds({ ...creds, [f]: e.target.value })}
                  label={credentialFieldLabel(f)}
                  required
                  className="min-w-[200px] flex-1"
                />
              ))}
            </div>
            {platform === "vk" && <p className="text-sm text-fg-secondary">{t("vkTokenHint")}</p>}
            {platform === "max" && <p className="text-sm text-fg-secondary">{t("maxTokenHint")}</p>}
            {platform === "bluesky" && (
              <p className="text-sm text-fg-secondary">{t("blueskyAppPasswordHint")}</p>
            )}
            {platform === "mastodon" && (
              <p className="text-sm text-fg-secondary">{t("mastodonTokenHint")}</p>
            )}
            {platform === "wordpress" && (
              <p className="text-sm text-fg-secondary">{t("wordpressHint")}</p>
            )}
            {platform === "linkedin" && (
              <div className="text-sm text-fg-secondary">
                <LinkedInDestination
                  pageId={pageId}
                  invalid={!validPageId}
                  disabled={busy}
                  onChange={(value) => {
                    setLinkedinPage(value === null ? null : { brandId: id, id: value });
                    setError(null);
                  }}
                />
                {linkedinConfigurationError ? (
                  <>
                    <p role="alert" className="mt-2 text-danger">
                      {linkedinConfigurationError}
                    </p>
                    <Button
                      className="mt-2 min-h-11"
                      variant="secondary"
                      onClick={() => setLinkedinConfigurationRetry((value) => value + 1)}
                    >
                      {tl("retry")}
                    </Button>
                  </>
                ) : linkedinAvailable === null ? (
                  <p role="status" className="mt-2">
                    {tl("configurationPending")}
                  </p>
                ) : !linkedinAvailable ? (
                  <p className="mt-2">{tl("configurationUnavailable")}</p>
                ) : null}
              </div>
            )}
            {metaSelected && (
              <div className="text-sm text-fg-secondary">
                <p>{tm("personalOnly")}</p>
                <p className="mt-2">{tm(`capability.${platform as MetaConnectionProvider}`)}</p>
                {metaConfigurationError ? (
                  <>
                    <p role="alert" className="mt-2 text-danger">
                      {metaConfigurationError}
                    </p>
                    <Button
                      className="mt-2 min-h-11"
                      variant="secondary"
                      onClick={() => setMetaConfigurationRetry((value) => value + 1)}
                    >
                      {tm("retry")}
                    </Button>
                  </>
                ) : metaConfiguration?.brandId !== id ? (
                  <p role="status" className="mt-2">
                    {tm("checking")}
                  </p>
                ) : !metaAvailable ? (
                  <p className="mt-2">{tm("unavailable")}</p>
                ) : null}
              </div>
            )}
            {platform === "instagram_native" && canManageAccess && metaAvailable && (
              <InstagramPermissions
                checked={requestInsights}
                comments={requestComments}
                onComments={(enabled) => setCommentsBrandId(enabled ? id : null)}
                disabled={busy}
                onChange={(enabled) => setInsightsBrandId(enabled ? id : null)}
              />
            )}
            {isManualPlatform(platform) && (
              <p className="text-sm text-fg-secondary">
                {t("manualHint", { platform: platformName(platform) })}
              </p>
            )}
          </form>
        </Card>
      )}

      {canEditBrandSettings && <FeedSettings brandId={id} />}

      {canManageAccess && brand && (
        <Card className="mt-6">
          <h2 className="text-lg font-semibold text-fg">{tb("removeTitle")}</h2>
          <p className="mt-2 text-sm text-fg-secondary">{tb("removeHint")}</p>
          <Button
            className="mt-4"
            type="button"
            variant="danger"
            aria-label={tb("removeTitle")}
            onClick={() => {
              setBrandRemovalName("");
              setBrandRemovalError(null);
              setBrandRemovalOpen(true);
            }}
          >
            {tb("remove")}
          </Button>
        </Card>
      )}

      <Modal
        open={canManageAccess && brandRemovalOpen}
        onClose={closeBrandRemoval}
        title={tb("removeTitle")}
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              disabled={brandRemovalBusy}
              onClick={closeBrandRemoval}
            >
              {tb("removeCancel")}
            </Button>
            <Button
              type="button"
              variant="danger"
              aria-label={tb("removeTitle")}
              disabled={brandRemovalBusy || !brand || brandRemovalName !== brand.name}
              onClick={() => void removeBrand()}
            >
              {tb("remove")}
            </Button>
          </>
        }
      >
        <p className="mb-3 text-sm text-fg-secondary">{tb("removeHint")}</p>
        <p className="mb-4 text-sm text-fg-secondary">
          {tb("removeConfirmHint", { name: brand?.name ?? "", id: id.slice(0, 8) })}
        </p>
        <Input
          value={brandRemovalName}
          onChange={(event) => setBrandRemovalName(event.target.value)}
          label={tb("removeConfirmLabel", { name: brand?.name ?? "" })}
          autoComplete="off"
          disabled={brandRemovalBusy}
        />
        {brandRemovalError && (
          <p role="alert" className="mt-3 text-sm text-danger">
            {brandRemovalError}
          </p>
        )}
      </Modal>

      <Modal
        open={canEditBrandSettings && editing !== null}
        onClose={closeEditor}
        title={t("editTitle")}
        footer={
          <>
            <Button variant="secondary" onClick={closeEditor}>
              {t("editCancel")}
            </Button>
            <Button type="submit" form={EDIT_FORM_ID} disabled={editBusy}>
              {t("editSave")}
            </Button>
          </>
        }
      >
        <form id={EDIT_FORM_ID} onSubmit={saveEdit} className="flex flex-col gap-3">
          {editError && (
            <p role="alert" className="text-sm text-danger">
              {editError}
            </p>
          )}
          <Input
            value={editName}
            onChange={(e) => setEditName(e.target.value)}
            label={t("namePlaceholder")}
            required
          />
          {editing?.platform === "linkedin" ? (
            <p className="text-sm text-fg-secondary">{tl("editHint")}</p>
          ) : editing && isMetaConnectionProvider(editing.platform) ? (
            <p className="text-sm text-fg-secondary">{tm("editHint")}</p>
          ) : editing && isManualPlatform(editing.platform) ? (
            <p className="text-sm text-fg-secondary">
              {t("manualHint", { platform: platformName(editing.platform) })}
            </p>
          ) : (
            <p className="text-sm text-fg-secondary">{t("editCredsHint")}</p>
          )}
          {editing?.platform === "vk" && (
            <p className="text-sm text-fg-secondary">{t("vkTokenHint")}</p>
          )}
          {editing?.platform === "max" && (
            <p className="text-sm text-fg-secondary">{t("maxTokenHint")}</p>
          )}
          {editing?.platform === "bluesky" && (
            <p className="text-sm text-fg-secondary">{t("blueskyAppPasswordHint")}</p>
          )}
          {editing?.platform === "mastodon" && (
            <p className="text-sm text-fg-secondary">{t("mastodonTokenHint")}</p>
          )}
          {editing?.platform === "wordpress" && (
            <p className="text-sm text-fg-secondary">{t("wordpressHint")}</p>
          )}
          {(editing === null ? [] : (PLATFORM_FIELDS[editing.platform as PlatformId] ?? [])).map(
            (f) => (
              <Input
                key={f}
                type={NON_SECRET_FIELDS.has(f) ? "text" : "password"}
                autoComplete="off"
                value={editCreds[f] ?? ""}
                onChange={(e) => setEditCreds({ ...editCreds, [f]: e.target.value })}
                label={credentialFieldLabel(f)}
              />
            ),
          )}
        </form>
      </Modal>

      <Modal
        open={canManageAccess && profileOpen}
        onClose={closeProfileEditor}
        title={tb("profileTitle")}
        footer={
          <>
            <Button variant="secondary" onClick={closeProfileEditor}>
              {tb("voiceCancel")}
            </Button>
            <Button type="submit" form={PROFILE_FORM_ID} disabled={profileBusy}>
              {tb("voiceSave")}
            </Button>
          </>
        }
      >
        <form id={PROFILE_FORM_ID} onSubmit={saveProfile} className="flex flex-col gap-3">
          {profileError && (
            <p role="alert" className="text-sm text-danger">
              {profileError}
            </p>
          )}
          <Input
            value={profileName}
            onChange={(e) => setProfileName(e.target.value)}
            label={tb("nameLabel")}
            required
            maxLength={200}
          />
          <Textarea
            value={profileDescription}
            onChange={(e) => setProfileDescription(e.target.value)}
            label={tb("descriptionLabel")}
            maxLength={2000}
          />
          <p className="text-sm text-fg-secondary">{tb("descriptionHint")}</p>
        </form>
      </Modal>

      <Modal
        open={canManageAccess && voiceOpen}
        onClose={closeVoiceEditor}
        title={tb("voiceTitle")}
        footer={
          <>
            <Button variant="secondary" onClick={closeVoiceEditor}>
              {tb("voiceCancel")}
            </Button>
            <Button type="submit" form={VOICE_FORM_ID} disabled={voiceBusy}>
              {tb("voiceSave")}
            </Button>
          </>
        }
      >
        <form id={VOICE_FORM_ID} onSubmit={saveVoice} className="flex flex-col gap-3">
          {voiceError && (
            <p role="alert" className="text-sm text-danger">
              {voiceError}
            </p>
          )}
          <Textarea
            value={voiceDraft}
            onChange={(e) => setVoiceDraft(e.target.value)}
            label={tb("voiceLabel")}
            placeholder={tb("voicePlaceholder")}
            maxLength={2000}
            showCount
          />
          <Textarea
            value={audienceDraft}
            onChange={(e) => setAudienceDraft(e.target.value)}
            label={tb("audienceLabel")}
            placeholder={tb("audiencePlaceholder")}
            maxLength={2000}
            showCount
          />
          {/* A free-text code, bounded exactly as `brandCreateSchema` bounds it
              (2–10 characters). Not a fixed menu: the prompt says "write in the
              language with code X" and a self-hoster writing in a language no
              menu of ours would list must be able to say so. */}
          <div className="flex flex-col gap-1.5">
            <Input
              value={languageDraft}
              onChange={(e) => setLanguageDraft(e.target.value)}
              label={tb("languageLabel")}
              aria-describedby={LANGUAGE_HINT_ID}
              minLength={2}
              maxLength={10}
              required
            />
            <p id={LANGUAGE_HINT_ID} className="text-xs text-fg-tertiary">
              {tb("languageHint")}
            </p>
          </div>
        </form>
      </Modal>

      <Modal
        open={canManageAccess && linksOpen}
        onClose={closeLinksEditor}
        title={tb("linksTitle")}
        footer={
          <>
            <Button variant="secondary" onClick={closeLinksEditor}>
              {tb("voiceCancel")}
            </Button>
            <Button type="submit" form={LINKS_FORM_ID} disabled={linksBusy}>
              {tb("voiceSave")}
            </Button>
          </>
        }
      >
        <form id={LINKS_FORM_ID} onSubmit={saveLinks} className="flex flex-col gap-3">
          {linksError && (
            <p role="alert" className="text-sm text-danger">
              {linksError}
            </p>
          )}
          <p className="text-sm text-fg-secondary">{tb("linksFormHint")}</p>
          <Input
            type="url"
            value={websiteDraft}
            onChange={(e) => setWebsiteDraft(e.target.value)}
            label={tb("linksWebsite")}
            placeholder="https://example.com"
          />
          <Advanced
            dirty={
              campaignDraft !== DEFAULT_CAMPAIGN_TEMPLATE || Object.keys(platformDraft).length > 0
            }
          >
            <div className="flex flex-col gap-3">
              <Input
                value={campaignDraft}
                onChange={(e) => setCampaignDraft(e.target.value)}
                label={tb("linksCampaign", {
                  YYYY_MM: "{YYYY_MM}",
                  content_type: "{content_type}",
                })}
              />
              <p className="text-sm text-fg-secondary">{tb("linksPlatformsHint")}</p>
              {PLATFORM_IDS.map((p) => {
                const mapping = platformDraft[p] ?? DEFAULT_UTM[p];
                return (
                  <div key={p} className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <span className="text-sm font-medium text-fg">{platformName(p)}</span>
                    <Input
                      value={mapping.source}
                      onChange={(e) =>
                        setPlatformDraft({
                          ...platformDraft,
                          [p]: { ...mapping, source: e.target.value },
                        })
                      }
                      label={`${platformName(p)} ${tb("linksSource")}`}
                    />
                    <Input
                      value={mapping.medium}
                      onChange={(e) =>
                        setPlatformDraft({
                          ...platformDraft,
                          [p]: { ...mapping, medium: e.target.value },
                        })
                      }
                      label={`${platformName(p)} ${tb("linksMedium")}`}
                    />
                  </div>
                );
              })}
            </div>
          </Advanced>
        </form>
      </Modal>

      <Modal
        open={canEditBrandSettings && pendingRemoval !== null}
        onClose={() => setPendingRemoval(null)}
        title={t("removeTitle")}
        footer={
          <>
            <Button variant="secondary" onClick={() => setPendingRemoval(null)}>
              {t("removeCancel")}
            </Button>
            {/* Same one word as the row's button: the act has one verb. */}
            <Button variant="danger" onClick={() => pendingRemoval && remove(pendingRemoval.id)}>
              {t("remove")}
            </Button>
          </>
        }
      >
        <p className="text-sm text-fg-secondary">
          {t(
            pendingRemoval && isManualPlatform(pendingRemoval.platform)
              ? "removeManualBody"
              : "removeBody",
            {
              channel:
                pendingRemoval === null
                  ? ""
                  : channelLabel(pendingRemoval.platform, pendingRemoval.name),
            },
          )}
        </p>
      </Modal>
    </AppShell>
  );
}
