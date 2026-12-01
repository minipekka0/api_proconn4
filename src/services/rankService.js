/**
 * Ranks by rating:  BRONZE < 1000 ≤ SILVER < 1200 ≤ GOLD < 1400 ≤ DIAMOND
 */
export const Rank = Object.freeze({
  BRONZE: 'BRONZE',
  SILVER: 'SILVER',
  GOLD: 'GOLD',
  DIAMOND: 'DIAMOND',
});

/** Lowest rank first. */
export const RANK_ORDER = Object.freeze([Rank.BRONZE, Rank.SILVER, Rank.GOLD, Rank.DIAMOND]);

/** Minimal rating of each rank. */
export const RANK_MIN_RATING = Object.freeze({
  [Rank.BRONZE]: -Infinity,
  [Rank.SILVER]: 1000,
  [Rank.GOLD]: 1200,
  [Rank.DIAMOND]: 1400,
});

export function getRank(rating) {
  for (let index = RANK_ORDER.length - 1; index >= 0; index--) {
    if (rating >= RANK_MIN_RATING[RANK_ORDER[index]]) {
      return RANK_ORDER[index];
    }
  }
  return Rank.BRONZE;
}
