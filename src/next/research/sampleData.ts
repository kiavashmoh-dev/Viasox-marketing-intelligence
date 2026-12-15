/**
 * Daily Ad Research Agent: three built-in sample references, so the review
 * can be seen and tried before the TrendTrack key exists. The brands are
 * made up. Samples carry sample: true, go through the same review as real
 * references, are never stored in the Reference Library and are never sent
 * to the model.
 */

import type { AdFormatId } from '../core/adFormats';
import type { AdBreakdown, AdStats, Candidate, LibraryEntry, ResearchAd } from './researchTypes';

// Small public files (MDN's CC0 examples) so the player has something to load.
const SAMPLE_VIDEO_URL = 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4';
const SAMPLE_IMAGE_URL = 'https://interactive-examples.mdn.mozilla.net/media/cc0-images/grapefruit-slice-332-332.jpg';

function stats(partial: Partial<AdStats>): AdStats {
  return {
    rank: null,
    rankDelta: null,
    rankWindow: null,
    daysRunning: null,
    startDate: null,
    active: null,
    reach: null,
    estimatedSpend: null,
    duplicates: null,
    ...partial,
  };
}

function sampleAd(fields: Omit<ResearchAd, 'key' | 'collationId' | 'advertiserLogoUrl' | 'sourceTool' | 'raw'>): ResearchAd {
  return {
    key: fields.adId,
    collationId: null,
    advertiserLogoUrl: null,
    sourceTool: 'sample',
    raw: null,
    ...fields,
  };
}

export function buildSampleCandidates(now: number): Candidate[] {
  const ads: ResearchAd[] = [
    sampleAd({
      adId: 'sample_ad_1',
      brand: 'Sample Brand Cozyfoot (fictional)',
      mediaType: 'video',
      mediaUrl: SAMPLE_VIDEO_URL,
      thumbnailUrl: null,
      title: 'The sock my nurse told me about',
      body: 'My feet ached by the end of every shift until I changed one thing.',
      transcript:
        'Twelve hours on my feet and my ankles used to look like balloons. I tried bigger shoes, I tried sitting more. Then a nurse on my floor showed me her socks.',
      cta: 'Shop now',
      landingPageUrl: null,
      stats: stats({ rank: 2, rankDelta: 5, rankWindow: '7d', daysRunning: 41, active: true, reach: 184000, estimatedSpend: 1650, duplicates: 6 }),
    }),
    sampleAd({
      adId: 'sample_ad_2',
      brand: 'Sample Brand Stridewell (fictional)',
      mediaType: 'video',
      mediaUrl: SAMPLE_VIDEO_URL,
      thumbnailUrl: null,
      title: 'Three things I wish I knew about neuropathy',
      body: 'If your feet tingle at night, read this before you buy another pair of socks.',
      transcript:
        'Number one: tight socks cut off what little feeling you have left. Number two: seams rub blisters you will not feel. Number three: you do not need a prescription sock to fix either.',
      cta: 'Learn more',
      landingPageUrl: null,
      stats: stats({ rank: 1, daysRunning: 88, active: true, reach: 412000, estimatedSpend: 3700, duplicates: 14 }),
    }),
    sampleAd({
      adId: 'sample_ad_3',
      brand: 'Sample Brand Legwise (fictional)',
      mediaType: 'image',
      mediaUrl: SAMPLE_IMAGE_URL,
      thumbnailUrl: SAMPLE_IMAGE_URL,
      title: 'Grandma can put them on by herself',
      body: 'No more asking for help with compression stockings. These slide on in seconds.',
      transcript: null,
      cta: 'Shop now',
      landingPageUrl: null,
      stats: stats({ rank: 7, rankDelta: -2, rankWindow: '30d', startDate: '2026-10-02', active: true, reach: 56000 }),
    }),
  ];

  const breakdowns: AdBreakdown[] = [
    {
      adId: 'sample_ad_1',
      brand: ads[0].brand,
      label: 'Nurse shift swelling fix',
      market: 'Relief from swollen, aching feet and ankles after long shifts.',
      angle: 'The fix comes from someone who stands all day for a living, so it must work.',
      angleEvidence: 'Then a nurse on my floor showed me her socks.',
      persona: 'Women 40 to 60 in standing jobs: nurses, retail, hospitality.',
      framework: 'Problem to solution, told as a testimonial.',
      format: 'Selfie UGC in scrubs, talking to camera in a break room.',
      theirHypothesis:
        'For women in standing jobs who want their feet to stop aching by the end of a shift, they bet that a fix passed on by a nurse would land as a problem to solution testimonial told through break room selfie UGC, because "a nurse on my floor showed me her socks" borrows peer authority, and they would know it worked when shift workers comment with their own jobs.',
      ourHypothesis:
        'For women in standing jobs who want the swelling and heaviness gone by the end of a shift, we bet that a fix passed on by a nurse would land as a problem to solution testimonial told through break room selfie UGC, with Compression and its graduated 12 to 15 mmHg as the reason it works.',
      ourProduct: 'COMP',
      changedParameter: 'none',
      adName: 'SOX-TBD_COMP_LegSwelling_NurseFix_StandingWorkWomen_ProblemSolution_SelfieUGC_Mid_ProblemAware_Evergreen_na_Competitor_TBD_TBD',
      notes: 'Sample reference. Not from TrendTrack.',
    },
    {
      adId: 'sample_ad_2',
      brand: ads[1].brand,
      label: 'Three neuropathy sock mistakes',
      market: 'Protecting numb, tingling feet from harm they cannot feel.',
      angle: 'Your socks are hurting feet you can no longer feel.',
      angleEvidence: 'Seams rub blisters you will not feel.',
      persona: 'Adults 55 and over living with diabetic neuropathy, and their adult children.',
      framework: 'Listicle.',
      format: 'Talking head with large on-screen numbers.',
      theirHypothesis:
        'For older adults with neuropathy who want to keep their feet safe, they bet that socks quietly causing harm would land as a listicle told through a talking head with on-screen numbers, because "seams rub blisters you will not feel" turns a small detail into a real danger, and they would know it worked when viewers save and share it with family.',
      ourHypothesis:
        'For older adults with neuropathy who want to keep their feet safe, we bet that socks quietly causing harm would land as a listicle told through AI animation, with EasyStretch and its seamless toe and band-free top as the answer to each mistake.',
      ourProduct: 'ES',
      changedParameter: 'format',
      adName: 'SOX-TBD_ES_Neuropathy_UnfeltBlister_NeuropathySeniors_Listicle_AIAnimation_Mid_ProblemAware_Evergreen_na_Competitor_TBD_TBD',
      notes: 'Sample reference. Not from TrendTrack.',
    },
    {
      adId: 'sample_ad_3',
      brand: ads[2].brand,
      label: 'Independence with no help needed',
      market: 'Staying independent when bending and pulling on socks gets hard.',
      angle: 'Needing help with your socks is the real cost, not the swelling.',
      angleEvidence: 'No more asking for help with compression stockings.',
      persona: 'Adult daughters 40 to 60 buying for an aging parent.',
      framework: 'Us vs. them.',
      format: 'Static image: a grandmother seated, sock half on, with a headline.',
      theirHypothesis:
        'For adult daughters who want their parent to stay independent, they bet that needing help is the real cost would land as an us vs. them static told through a seated grandmother photo, because "no more asking for help" names the shame, and they would know it worked when the ad converts as a gift purchase.',
      ourHypothesis:
        'For older adults who want to keep dressing themselves, we bet that needing help is the real cost would land as an us vs. them static told through a seated grandmother photo, with Ankle Compression and its heel pull tab as the reason she can do it alone.',
      ourProduct: 'ACS',
      changedParameter: 'persona',
      adName: 'SOX-TBD_ACS_Independence_NoHelpNeeded_IndependentSeniors_UsVsThem_StaticPhoto_Short_ProblemAware_Evergreen_na_Competitor_TBD_TBD',
      notes: 'Sample reference. Not from TrendTrack.',
    },
  ];

  return ads.map((ad, i) => ({
    key: ad.key,
    ad,
    breakdown: breakdowns[i],
    bucket: 'unsorted',
    foundAt: now + i,
    inLibrary: false,
    sample: true,
  }));
}

/**
 * Dev harness only (?m=library&seed=1): the three samples as library
 * entries, two with a format tag and one without (the second, whose ad name
 * makes the menu suggest AI animation), so the tag, the suggestion and the
 * Ad format filter can be tried. Keys start with
 * "sample_lib_"; Remove in the library deletes them.
 */
export function buildSampleLibraryEntries(now: number): LibraryEntry[] {
  const tags: (AdFormatId | null)[] = ['ugc', null, 'editing'];
  return buildSampleCandidates(now).map((c, i) => ({
    key: `sample_lib_${i + 1}`,
    ad: c.ad,
    breakdown: c.breakdown,
    note: i === 0 ? 'Sample entry seeded by the dev harness.' : '',
    adFormat: tags[i],
    runId: 'sample',
    savedAt: now - i * 86_400_000,
    updatedAt: now,
  }));
}
