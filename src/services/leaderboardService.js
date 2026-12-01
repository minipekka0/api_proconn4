/**
 * Leaderboard: sorting with deterministic tie-breaks and positions (pure functions).
 *
 * The position is the place in the WHOLE leaderboard for the chosen sort, so a filtered list
 * (e.g. only GOLD players) still shows the real places (4, 5, 9, …).
 */
import { getRank } from './rankService.js';
import { getWinrate } from './statsService.js';

export const LeaderboardSort = Object.freeze({ RATING: 'rating', WINRATE: 'winrate', WINS: 'wins' });

const byPlayerId = (first, second) => (first.playerId < second.playerId ? -1 : first.playerId > second.playerId ? 1 : 0);

const COMPARATORS = {
  [LeaderboardSort.RATING]: (first, second) => second.rating - first.rating || second.wins - first.wins || byPlayerId(first, second),
  [LeaderboardSort.WINRATE]: (first, second) => getWinrate(second) - getWinrate(first)
    || second.gamesPlayed - first.gamesPlayed || second.rating - first.rating || byPlayerId(first, second),
  [LeaderboardSort.WINS]: (first, second) => second.wins - first.wins || second.rating - first.rating || byPlayerId(first, second),
};

/** @returns {Array<object>} every player as a leaderboard entry with `position`, best first */
export function buildLeaderboard(players, sort = LeaderboardSort.RATING) {
  return [...players]
    .sort(COMPARATORS[sort])
    .map((player, index) => toLeaderboardEntry(player, index + 1));
}

export function toLeaderboardEntry(player, position) {
  return {
    position,
    playerId: player.playerId,
    rating: player.rating,
    rank: getRank(player.rating),
    gamesPlayed: player.gamesPlayed,
    wins: player.wins,
    losses: player.losses,
    draws: player.draws,
    winrate: getWinrate(player),
  };
}

/** Player on the first place by rating, or null when there are no players. */
export function getLeaderId(players) {
  let leader = null;
  for (const player of players) {
    if (leader === null || COMPARATORS[LeaderboardSort.RATING](player, leader) < 0) {
      leader = player;
    }
  }
  return leader?.playerId ?? null;
}

/** Place of one player in the leaderboard by rating (1 = leader). */
export function getRatingPosition(players, playerId) {
  return buildLeaderboard(players, LeaderboardSort.RATING).find((entry) => entry.playerId === playerId)?.position ?? null;
}
