/**
 * Daily Ad Research Agent: pull ad records out of TrendTrack tool results.
 * Spec: docs/superpowers/specs/2026-12-10-daily-ad-research-agent.md
 *
 * TrendTrack does not document its structuredContent field names, so this
 * walks whatever came back and keeps every object that looks like an ad
 * (an id plus media, content or advertiser). It never throws: a result it
 * cannot read simply yields no ads, and the model still has the text.
 */

import type { AdStats, ResearchAd } from './researchTypes';

type Obj = Record<string, unknown>;

const MAX_DEPTH = 10;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function obj(v: unknown): Obj | null {
  return isObj(v) ? v : null;
}

function str(...vals: unknown[]): string | null {
  for (const v of vals) {
    if (typeof v === 'string') {
      const t = v.trim();
      if (t) return t;
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      return String(v);
    }
  }
  return null;
}

function num(...vals: unknown[]): number | null {
  for (const v of vals) {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string') {
      const cleaned = v.replace(/[,\s€$]/g, '');
      if (cleaned && /^-?\d+(\.\d+)?$/.test(cleaned)) return Number(cleaned);
    }
  }
  return null;
}

function bool(...vals: unknown[]): boolean | null {
  for (const v of vals) {
    if (typeof v === 'boolean') return v;
  }
  return null;
}

// Keys that, next to an id, mark an object as an ad rather than an advertiser
// or a filter value.
const AD_MARKERS = [
  'media',
  'content',
  'advertiser',
  'mediaUrl',
  'videoUrl',
  'media_url',
  'video_url',
  'thumbnailUrl',
  'transcript',
  'adLibraryUrl',
];

function adIdOf(o: Obj): string | null {
  return str(o.id, o.adId, o.ad_id);
}

function looksLikeAd(o: Obj): boolean {
  if (!adIdOf(o)) return false;
  return AD_MARKERS.some((k) => o[k] !== undefined && o[k] !== null);
}

function mediaTypeOf(declared: string | null, mediaUrl: string | null, explicitVideo: boolean): ResearchAd['mediaType'] {
  const d = (declared ?? '').toLowerCase();
  if (d.includes('video')) return 'video';
  if (d.includes('image') || d.includes('photo') || d.includes('carousel')) return 'image';
  if (explicitVideo) return 'video';
  const u = (mediaUrl ?? '').toLowerCase().split('?')[0];
  if (/\.(mp4|mov|webm|m4v|m3u8)$/.test(u)) return 'video';
  if (/\.(jpe?g|png|webp|gif|avif)$/.test(u)) return 'image';
  return 'unknown';
}

const WINDOWS = ['7d', '14d', '30d'] as const;

/** The first rank delta present: a plain one first, then 7d, 14d, 30d. */
function rankDeltaOf(sources: Obj[]): { delta: number | null; window: string | null } {
  for (const s of sources) {
    const plain = num(s.rankDelta, s.rank_delta);
    if (plain !== null) return { delta: plain, window: null };
  }
  for (const w of WINDOWS) {
    const days = w.replace('d', '');
    for (const s of sources) {
      const nested = obj(s.rankDeltas) ?? obj(s.rank_deltas);
      const v = num(
        s[`rankDelta${w}`],
        s[`rankDelta${days}D`],
        s[`rank_delta_${w}`],
        s[`rankDelta_${w}`],
        nested?.[w],
        nested?.[`d${days}`],
        nested?.[`last${w}`],
      );
      if (v !== null) return { delta: v, window: w };
    }
  }
  return { delta: null, window: null };
}

function normalize(o: Obj, row: Obj | null, toolName: string): ResearchAd | null {
  const adId = adIdOf(o);
  if (!adId) return null;
  const collationId = str(o.collationId, o.collation_id, row?.collationId, row?.collation_id);

  const advertiser = obj(o.advertiser);
  const media = obj(o.media);
  const content = obj(o.content);
  const metrics = obj(o.metrics) ?? {};
  const rowMetrics = obj(row?.metrics) ?? {};
  const rankObj = obj(o.rank) ?? {};
  const links = obj(o.links) ?? {};

  const brand =
    str(
      advertiser?.name,
      typeof o.advertiser === 'string' ? o.advertiser : null,
      o.advertiserName,
      o.advertiser_name,
      o.brand,
      o.pageName,
      o.page_name,
    ) ?? 'Unknown brand';

  const videoUrl = str(o.videoUrl, o.video_url, media?.videoUrl, media?.video_url);
  const mediaUrl = str(media?.mediaUrl, media?.media_url, media?.url, videoUrl, o.mediaUrl, o.media_url);
  const thumbnailUrl = str(
    media?.thumbnailUrl,
    media?.thumbnail_url,
    o.thumbnailUrl,
    o.thumbnail_url,
    o.imageUrl,
    o.image_url,
    o.posterUrl,
  );
  const declaredType = str(media?.type, o.mediaType, o.media_type);
  const transcriptObj = obj(o.transcript) ?? obj(content?.transcript);

  const { delta, window } = rankDeltaOf([rankObj, rowMetrics, metrics, o]);
  const status = str(o.status)?.toLowerCase() ?? null;

  const stats: AdStats = {
    rank: num(o.rank, rankObj.currentRank, rankObj.rank, rowMetrics.currentRank, o.currentRank, metrics.currentRank),
    rankDelta: delta,
    rankWindow: window,
    daysRunning: num(o.daysRunning, o.days_running, metrics.daysRunning, o.lifetimeDays),
    startDate: str(o.startDate, o.start_date, o.firstSeenAt, o.first_seen_at, o.startedAt, o.createdAt),
    active:
      bool(o.active, o.isActive, o.is_active) ??
      (status === 'active' ? true : status === 'inactive' ? false : null),
    reach: num(metrics.reach, o.reach, metrics.aggregatedReach),
    estimatedSpend: num(metrics.estimatedSpend, metrics.estimated_spend, o.estimatedSpend, o.estimated_spend),
    duplicates: num(metrics.duplicates, o.duplicates),
  };

  return {
    key: collationId ?? adId,
    adId,
    collationId,
    brand,
    advertiserLogoUrl: str(advertiser?.logoUrl, advertiser?.logo_url, o.advertiserLogoUrl),
    mediaType: mediaTypeOf(declaredType, mediaUrl, videoUrl !== null),
    mediaUrl,
    thumbnailUrl,
    title: str(content?.title, o.title),
    body: str(content?.body, o.body, o.adCopy, o.ad_copy),
    transcript: str(
      typeof content?.transcript === 'string' ? content.transcript : null,
      typeof o.transcript === 'string' ? o.transcript : null,
      transcriptObj?.fullText,
      transcriptObj?.text,
    ),
    cta: str(content?.cta, content?.callToAction, o.cta, o.callToAction),
    landingPageUrl: str(content?.landingPageUrl, links.landingPageUrl, o.landingPageUrl, o.landing_page_url),
    stats,
    sourceTool: toolName,
    raw: row ?? o,
  };
}

/** Fill the gaps of the first record with what a later copy knows. */
function merge(a: ResearchAd, b: ResearchAd): ResearchAd {
  const out: ResearchAd = { ...a, stats: { ...a.stats } };
  const fields = [
    'collationId',
    'advertiserLogoUrl',
    'mediaUrl',
    'thumbnailUrl',
    'title',
    'body',
    'transcript',
    'cta',
    'landingPageUrl',
  ] as const;
  for (const f of fields) {
    if (out[f] === null && b[f] !== null) out[f] = b[f];
  }
  if (out.brand === 'Unknown brand') out.brand = b.brand;
  if (out.mediaType === 'unknown') out.mediaType = b.mediaType;
  for (const k of Object.keys(out.stats) as (keyof AdStats)[]) {
    if (out.stats[k] === null && b.stats[k] !== null) {
      (out.stats as unknown as Record<string, unknown>)[k] = b.stats[k];
    }
  }
  return out;
}

function parseText(text: string): unknown {
  const t = (text ?? '').trim();
  if (!t) return null;
  try {
    return JSON.parse(t);
  } catch {
    // The text may carry JSON inside markdown; try the outermost braces.
    const start = t.search(/[[{]/);
    const end = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(t.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export function extractAds(toolName: string, structured: unknown, text: string): ResearchAd[] {
  try {
    const root = structured === null || structured === undefined ? parseText(text) : structured;
    if (root === null || typeof root !== 'object') return [];

    const found = new Map<string, ResearchAd>();
    const seen = new WeakSet<object>();
    const add = (ad: ResearchAd | null) => {
      if (!ad) return;
      const prev = found.get(ad.key);
      found.set(ad.key, prev ? merge(prev, ad) : ad);
    };

    const walk = (node: unknown, depth: number) => {
      if (depth > MAX_DEPTH || typeof node !== 'object' || node === null) return;
      if (seen.has(node)) return;
      seen.add(node);
      if (Array.isArray(node)) {
        for (const item of node) walk(item, depth + 1);
        return;
      }
      const o = node as Obj;
      // Scaling-ads rows wrap the ad under "ad" with rank metrics beside it.
      const inner = obj(o.ad);
      if (inner && looksLikeAd(inner)) {
        add(normalize(inner, o, toolName));
        return;
      }
      if (looksLikeAd(o)) {
        add(normalize(o, null, toolName));
        return;
      }
      for (const v of Object.values(o)) walk(v, depth + 1);
    };

    walk(root, 0);
    return [...found.values()];
  } catch {
    return [];
  }
}

/** Look an ad up by adId, collationId or key, with or without "facebook_". */
export function findAd(map: Map<string, ResearchAd>, id: string): ResearchAd | null {
  const raw = (id ?? '').trim();
  if (!raw) return null;
  const bare = raw.startsWith('facebook_') ? raw.slice('facebook_'.length) : raw;
  const candidates = new Set([raw, bare, `facebook_${bare}`]);
  for (const c of candidates) {
    const hit = map.get(c);
    if (hit) return hit;
  }
  for (const ad of map.values()) {
    if (candidates.has(ad.adId) || candidates.has(ad.key) || (ad.collationId !== null && candidates.has(ad.collationId))) {
      return ad;
    }
  }
  return null;
}
