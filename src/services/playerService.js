/**
 * Read side for players: rating (contract), profile with statistics, match history, leaderboard.
 */
import { playerNotFound } from '../errors.js';
import { getRank } from './rankService.js';
import { computePlayerStats, getResultForPlayer, sortByEndedAt } from './statsService.js';
import { buildLeaderboard, getRatingPosition } from './leaderboardService.js';
import { paginate } from './pagination.js';

export class PlayerService {
  constructor({ database }) {
    this.database = database;
  }

  getPlayer(playerId) {
    const player = this.database.players.get(playerId);
    if (!player) throw playerNotFound();
    return player;
  }

  /** GET /players/{playerId}/rating — the contract with the game server. */
  getRating(playerId) {
    const player = this.getPlayer(playerId);
    return { playerId: player.playerId, rating: player.rating, rank: getRank(player.rating) };
  }

  /** GET /players/{playerId} */
  getProfile(playerId) {
    const player = this.getPlayer(playerId);
    return {
      playerId: player.playerId,
      rating: player.rating,
      rank: getRank(player.rating),
      position: getRatingPosition(this.database.players.values(), playerId),
      stats: computePlayerStats(player, this.database.getMatchesOfPlayer(playerId)),
      createdAt: player.createdAt,
      lastMatchAt: player.lastMatchAt,
    };
  }

  /** GET /players/{playerId}/matches — newest first, optionally only WIN / LOSS / DRAW. */
  getMatchHistory(playerId, { page, limit, result }) {
    this.getPlayer(playerId);
    const history = sortByEndedAt(this.database.getMatchesOfPlayer(playerId))
      .reverse()
      .map((match) => toHistoryItem(match, playerId))
      .filter((item) => !result || item.result === result);
    return paginate(history, { page, limit });
  }

  /** GET /leaderboard */
  getLeaderboard({ page, limit, sort, rank }) {
    const entries = buildLeaderboard(this.database.players.values(), sort)
      .filter((entry) => !rank || entry.rank === rank);
    return paginate(entries, { page, limit });
  }
}

function toHistoryItem(match, playerId) {
  const opponentId = match.playerA === playerId ? match.playerB : match.playerA;
  return {
    matchId: match.matchId,
    opponentId,
    result: getResultForPlayer(match, playerId),
    playedFirst: match.playerA === playerId,
    rated: match.rated,
    ratingBefore: match.ratingsBefore[playerId],
    ratingAfter: match.ratingsAfter[playerId],
    ratingChange: match.ratingChanges[playerId],
    endReason: match.endReason ?? null,
    moveCount: match.moveCount ?? null,
    startedAt: match.startedAt ?? null,
    endedAt: match.endedAt,
  };
}
