/**
 * All data of the API, kept in memory and saved as a whole into one store (JSON file).
 * Services read and change the collections and then call save().
 *
 *   players        playerId -> { playerId, rating, peakRating, gamesPlayed, ratedGames, wins, losses, draws, createdAt, lastMatchAt }
 *   matches        matchId  -> stored match (request fields + rated, ratings before/after, original response)
 *   subscriptions  id       -> { subscriptionId, url, events, createdAt }
 *   deliveries     id       -> webhook delivery (see webhooks/deliveryStateMachine.js)
 *
 * Indexes (not saved, rebuilt on load): matchIdsByPlayer.
 */
const FORMAT_VERSION = 1;

export class Database {
  constructor(store) {
    this.store = store;
    this.players = new Map();
    this.matches = new Map();
    this.subscriptions = new Map();
    this.deliveries = new Map();
    /** playerId -> matchIds in the order they were recorded */
    this.matchIdsByPlayer = new Map();
  }

  async load() {
    const saved = await this.store.read();
    if (!saved) return;
    this.players = toMap(saved.players, 'playerId');
    this.subscriptions = toMap(saved.subscriptions, 'subscriptionId');
    this.deliveries = toMap(saved.deliveries, 'deliveryId');
    this.matches = new Map();
    this.matchIdsByPlayer = new Map();
    (saved.matches ?? []).forEach((match) => this.addMatch(match));
  }

  /** Writes everything. Resolves when it is on disk. */
  save() {
    return this.store.write({
      formatVersion: FORMAT_VERSION,
      savedAt: new Date().toISOString(),
      players: [...this.players.values()],
      matches: [...this.matches.values()],
      subscriptions: [...this.subscriptions.values()],
      deliveries: [...this.deliveries.values()],
    });
  }

  addMatch(match) {
    this.matches.set(match.matchId, match);
    for (const playerId of [match.playerA, match.playerB]) {
      if (!this.matchIdsByPlayer.has(playerId)) this.matchIdsByPlayer.set(playerId, []);
      this.matchIdsByPlayer.get(playerId).push(match.matchId);
    }
  }

  /** All matches of a player (any order). */
  getMatchesOfPlayer(playerId) {
    return (this.matchIdsByPlayer.get(playerId) ?? []).map((matchId) => this.matches.get(matchId));
  }
}

function toMap(items = [], idField) {
  return new Map(items.map((item) => [item[idField], item]));
}
