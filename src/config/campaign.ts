// The products of the CURRENT ad campaign, in the order of the ad (Meta carousel "10 Products Carousel", December 2026).
// Used by the campaign page (#/campaign) and the "from the ad" rail on the home page. Only ids: name, photo, price and
// stock always come from the live catalogue (a sold-out / removed product simply disappears from the list).
// Changing the campaign = changing this list (and a deploy). An empty list hides the rail and the page shows the shop link.

export const CAMPAIGN = {
  id: 'dec-2026',
  titleAr: 'هدايا الإعلان',
  titleEn: 'From our ad',
  subtitleAr: 'الألعاب التي شاهدتها في إعلاننا — اختر واطلب مباشرة، الدفع عند الاستلام.',
  subtitleEn: 'The toys from our ad — pick one and order, pay on delivery.',
  productIds: [
    'p-1789312431399-268', // squishy
    'p-1773490878986-297', // building table + chair
    'p-1773712578243-60', // cash register
    'p-1774164033443-326', // pottery wheel
    'p-1785176194455-978', // red push car
    'p-1785176944966-597', // slide
    'p-1774171205131-144', // magnetic light-up blocks
    'p-1774163103607-359', // baby kitchen
    'p-1773709289331-165', // fishing game
    'p-1787496012788-297', // 220-piece art case
  ] as readonly string[],
};

/** the campaign's products found in the catalogue, in the ad's order (missing ids are skipped) */
export function campaignProducts<T extends { id: string }>(catalogue: readonly T[] | null | undefined, ids: readonly string[] = CAMPAIGN.productIds): T[] {
  const byId = new Map((catalogue || []).map((p) => [String(p.id), p] as const));
  return ids.map((id) => byId.get(id)).filter((p): p is T => !!p);
}

/** the address of the campaign page, e.g. for the ad: https://dairsharaf.com/#/campaign */
export const CAMPAIGN_PATH = '/campaign';
