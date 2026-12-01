/**
 * Anti-farming: two friends could play dozens of quick games against each other just to move
 * ELO from one account to the other. So when the SAME two players have already played
 * `maxMatches` matches within `windowMinutes` before this match ended, the match is still stored
 * (history, wins/losses), but it is UNRATED: nobody's ELO changes.
 *
 * Pure function — the caller gives it the earlier matches of the pair.
 */

/**
 * @param {object} options
 * @param {Array<{ endedAt: string }>} options.previousPairMatches  earlier matches of the same two players (any order)
 * @param {string} options.endedAt  end of the new match (ISO)
 * @param {{ maxMatches: number, windowMinutes: number }} options.settings
 * @returns {{ rated: boolean, matchesInWindow: number }}
 */
export function checkMatchRated({ previousPairMatches, endedAt, settings }) {
  const endedAtMs = Date.parse(endedAt);
  const windowStartMs = endedAtMs - settings.windowMinutes * 60_000;

  const matchesInWindow = previousPairMatches.filter((match) => {
    const matchEndedAtMs = Date.parse(match.endedAt);
    return matchEndedAtMs >= windowStartMs && matchEndedAtMs <= endedAtMs;
  }).length;

  return { rated: matchesInWindow < settings.maxMatches, matchesInWindow };
}
