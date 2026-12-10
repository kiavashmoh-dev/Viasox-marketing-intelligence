/**
 * A reference's video or image, shown in place. Only one reference video
 * plays at a time. A link that no longer loads gets a plain state with the
 * landing page link. Shared with the Reference Library.
 */

import { useEffect, useRef, useState } from 'react';
import type { ResearchAd } from '../../research/researchTypes';
import { REFERENCE_VIDEO_ATTR, isVideoAd, pauseOtherVideos } from './adResearchFormat';

interface Props {
  ad: ResearchAd;
  /** Start playing as soon as it is shown (it was opened with Watch). */
  autoPlay?: boolean;
}

function Unavailable({ ad, text }: { ad: ResearchAd; text: string }) {
  return (
    <div className="flex min-h-[180px] flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-cream-border bg-cream/60 px-6 py-8 text-center text-sm text-slate-600">
      <p>{text}</p>
      {ad.landingPageUrl ? (
        <a
          href={ad.landingPageUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs font-medium text-navy underline underline-offset-2 hover:text-navy-deep"
        >
          Open the landing page
        </a>
      ) : (
        <p className="text-xs text-slate-500">TrendTrack gave no landing page for this ad.</p>
      )}
    </div>
  );
}

export default function MediaBox({ ad, autoPlay = false }: Props) {
  const [failed, setFailed] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const url = ad.mediaUrl;
  const video = isVideoAd(ad);

  useEffect(() => {
    const v = videoRef.current;
    if (!autoPlay || !v) return;
    pauseOtherVideos(v);
    v.play().catch(() => {
      // The browser refused autoplay or the link is broken: onError shows the broken state.
    });
  }, [autoPlay]);

  if (!url) return <Unavailable ad={ad} text="TrendTrack returned no video or image for this ad." />;
  if (failed) return <Unavailable ad={ad} text={`The ${video ? 'video' : 'image'} link no longer loads.`} />;

  if (video) {
    return (
      <div className="overflow-hidden rounded-lg bg-[#0f1b2d]">
        <video
          ref={videoRef}
          {...{ [REFERENCE_VIDEO_ATTR]: '' }}
          src={url}
          poster={ad.thumbnailUrl ?? undefined}
          controls
          preload="none"
          playsInline
          onPlay={(e) => pauseOtherVideos(e.currentTarget)}
          onError={() => setFailed(true)}
          className="mx-auto block max-h-[70vh] w-full bg-[#0f1b2d] object-contain"
        />
      </div>
    );
  }
  return (
    <div className="flex min-h-[180px] items-center justify-center overflow-hidden rounded-lg border border-cream-border bg-cream/60">
      <img
        src={url}
        alt={ad.title ?? `Ad from ${ad.brand}`}
        onError={() => setFailed(true)}
        className="mx-auto block max-h-[70vh] w-auto max-w-full object-contain"
      />
    </div>
  );
}
