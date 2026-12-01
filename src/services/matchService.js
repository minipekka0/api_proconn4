/**
 * Recording a finished match (POST /matches) — the heart of the API.
 *
 *   1. Deduplication: the game server re-sends a result after a timeout/5xx (it has an outbox),
 *      so a known matchId is answered with the ORIGINAL answer + "duplicate": true and nothing changes.
 *   2. Unknown players are created with rating 1000.
 *   3. Anti-farming decides whether the match is rated.
 *   4. ELO for both players (rated matches only), counters for statistics.
 *   5. Events: player.rank_changed for every player whose rank changed, leaderboard.new_leader when
 *      the first place changed. They are only queued here; they are sent AFTER the HTTP answer.
 *
 * The input is already validated (middleware/validation.js → validateMatchInput).
 */
import { calculateNewRatings } from './eloService.js';
import { getRank } from './rankService.js';
import { checkMatchRated } from './antiFarmingService.js';
import { getLeaderId } from './leaderboardService.js';
import { EventType } from '../webhooks/events.js';

export class MatchService {
  /**
   * @param {object} options
   * @param {import('../storage/database.js').Database} options.database
   * @param {{ publish: (type: string, data: object) => void }} options.eventPublisher  the webhook dispatcher
   * @param {object} options.eloSettings         config.elo
   * @param {object} options.antiFarmingSettings config.antiFarming
   */
  constructor({ database, eventPublisher, eloSettings, antiFarmingSettings, now = Date.now, logger = console }) {
    this.database = database;
    this.eventPublisher = eventPublisher;
    this.eloSettings = eloSettings;
    this.antiFarmingSettings = antiFarmingSettings;
    this.now = now;
    this.logger = logger;
  }

  /**
   * @param {object} input validated POST /matches body
   * @returns {Promise<{ httpStatus: 200|201, body: object }>} saved to disk when it resolves
   */
  async recordMatch(input) {
    const existingMatch = this.database.matches.get(input.matchId);
    if (existingMatch) {
      this.logger.info(`[matches] ${input.matchId} already recorded, answering the original result`);
      return { httpStatus: 200, body: { ...existingMatch.response, duplicate: true } };
    }

    const players = this.database.players;
    const oldLeaderId = getLeaderId(players.values());
    const playerA = this.getOrCreatePlayer(input.playerA);
    const playerB = this.getOrCreatePlayer(input.playerB);
    const ratingsBefore = { [playerA.playerId]: playerA.rating, [playerB.playerId]: playerB.rating };

    const previousPairMatches = this.database.getMatchesOfPlayer(playerA.playerId)
      .filter((match) => match.playerA === playerB.playerId || match.playerB === playerB.playerId);
    const { rated, matchesInWindow } = checkMatchRated({ previousPairMatches, endedAt: input.endedAt, settings: this.antiFarmingSettings });

    let ratingChanges = { [playerA.playerId]: 0, [playerB.playerId]: 0 };
    if (rated) {
      const { newRatingA, newRatingB, changeA, changeB } = calculateNewRatings({
        ratingA: playerA.rating,
        ratingB: playerB.rating,
        ratedGamesA: playerA.ratedGames,
        ratedGamesB: playerB.ratedGames,
        result: input.result,
      }, this.eloSettings);
      this.applyRating(playerA, newRatingA);
      this.applyRating(playerB, newRatingB);
      ratingChanges = { [playerA.playerId]: changeA, [playerB.playerId]: changeB };
    } else {
      this.logger.info(`[matches] ${input.matchId} is UNRATED (anti-farming: ${matchesInWindow} matches of ${playerA.playerId} vs ${playerB.playerId} in the last ${this.antiFarmingSettings.windowMinutes} min)`);
    }
    this.countResult(playerA, input.result === 'A_WIN' ? 'wins' : input.result === 'B_WIN' ? 'losses' : 'draws', input.endedAt);
    this.countResult(playerB, input.result === 'B_WIN' ? 'wins' : input.result === 'A_WIN' ? 'losses' : 'draws', input.endedAt);

    const response = {
      matchId: input.matchId,
      ratings: { [playerA.playerId]: playerA.rating, [playerB.playerId]: playerB.rating },
      ratingChanges,
      rated,
    };
    this.database.addMatch({
      ...input,
      rated,
      ratingsBefore,
      ratingsAfter: response.ratings,
      ratingChanges,
      receivedAt: new Date(this.now()).toISOString(),
      response,
    });

    this.publishEvents({ playerA, playerB, ratingsBefore, oldLeaderId });
    await this.database.save();

    this.logger.info(`[matches] ${input.matchId}: ${playerA.playerId} ${ratingsBefore[playerA.playerId]}→${playerA.rating}, `
      + `${playerB.playerId} ${ratingsBefore[playerB.playerId]}→${playerB.rating}${rated ? '' : ' (unrated)'}`);
    return { httpStatus: 201, body: response };
  }

  getOrCreatePlayer(playerId) {
    let player = this.database.players.get(playerId);
    if (!player) {
      const defaultRating = this.eloSettings.defaultRating;
      player = {
        playerId,
        rating: defaultRating,
        peakRating: defaultRating,
        gamesPlayed: 0,
        ratedGames: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        createdAt: new Date(this.now()).toISOString(),
        lastMatchAt: null,
      };
      this.database.players.set(playerId, player);
    }
    return player;
  }

  applyRating(player, newRating) {
    player.rating = newRating;
    player.peakRating = Math.max(player.peakRating, newRating);
    player.ratedGames += 1;
  }

  countResult(player, counterName, endedAt) {
    player[counterName] += 1;
    player.gamesPlayed += 1;
    if (player.lastMatchAt === null || Date.parse(endedAt) > Date.parse(player.lastMatchAt)) {
      player.lastMatchAt = endedAt;
    }
  }

  publishEvents({ playerA, playerB, ratingsBefore, oldLeaderId }) {
    for (const player of [playerA, playerB]) {
      const oldRank = getRank(ratingsBefore[player.playerId]);
      const newRank = getRank(player.rating);
      if (oldRank !== newRank) {
        this.eventPublisher.publish(EventType.RANK_CHANGED, { playerId: player.playerId, oldRank, newRank, rating: player.rating });
      }
    }
    const newLeaderId = getLeaderId(this.database.players.values());
    if (newLeaderId !== null && newLeaderId !== oldLeaderId) {
      this.eventPublisher.publish(EventType.NEW_LEADER, { playerId: newLeaderId, rating: this.database.players.get(newLeaderId).rating });
    }
  }
}
