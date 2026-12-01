/**
 * ELO rating (pure functions, no I/O).
 *
 *   E_A  = 1 / (1 + 10^((R_B − R_A) / 400))        expected score of player A
 *   R_A' = R_A + K · (S_A − E_A)                     S = 1 win, 0.5 draw, 0 loss
 *
 * K = 40 for a player's first 10 RATED games (new players move faster), then K = 20.
 * Each player uses their own K, so the changes of A and B do not have to be equal.
 * The new rating is rounded to a whole number (Math.round).
 */

/** Score of player A for each result of POST /matches. */
export const ScoreOfPlayerA = Object.freeze({ A_WIN: 1, DRAW: 0.5, B_WIN: 0 });

export function expectedScore(rating, opponentRating) {
  return 1 / (1 + 10 ** ((opponentRating - rating) / 400));
}

export function getKFactor(ratedGames, settings) {
  return ratedGames < settings.provisionalGames ? settings.provisionalKFactor : settings.kFactor;
}

/**
 * @param {{ ratingA: number, ratingB: number, ratedGamesA: number, ratedGamesB: number, result: 'A_WIN'|'B_WIN'|'DRAW' }} match
 * @param {{ provisionalKFactor: number, kFactor: number, provisionalGames: number }} settings
 * @returns {{ newRatingA: number, newRatingB: number, changeA: number, changeB: number }}
 */
export function calculateNewRatings({ ratingA, ratingB, ratedGamesA, ratedGamesB, result }, settings) {
  const scoreA = ScoreOfPlayerA[result];
  if (scoreA === undefined) {
    throw new Error(`Unknown match result "${result}".`);
  }
  const newRatingA = Math.round(ratingA + getKFactor(ratedGamesA, settings) * (scoreA - expectedScore(ratingA, ratingB)));
  const newRatingB = Math.round(ratingB + getKFactor(ratedGamesB, settings) * ((1 - scoreA) - expectedScore(ratingB, ratingA)));
  return { newRatingA, newRatingB, changeA: newRatingA - ratingA, changeB: newRatingB - ratingB };
}
