/**
 * Player statistics computed from the stored data (pure functions).
 *
 * Counters (wins, losses, draws, gamesPlayed) live on the player and count ALL recorded matches,
 * including unrated ones (anti-farming) — the games really happened. ELO counts only rated matches.
 * Win streaks depend on the order of the games, so they are computed from the history sorted by endedAt
 * (a match result can arrive late, e.g. from the game server's outbox after an outage).
 */
export const PlayerResult = Object.freeze({ WIN: 'WIN', LOSS: 'LOSS', DRAW: 'DRAW' });

/** Result of a stored match from the point of view of one player. */
export function getResultForPlayer(match, playerId) {
  if (match.result === 'DRAW') return PlayerResult.DRAW;
  const winnerId = match.result === 'A_WIN' ? match.playerA : match.playerB;
  return winnerId === playerId ? PlayerResult.WIN : PlayerResult.LOSS;
}

/** Share of wins, 0–1 rounded to 3 decimals; 0 for a player without games. */
export function getWinrate(player) {
  return player.gamesPlayed === 0 ? 0 : Math.round((player.wins / player.gamesPlayed) * 1000) / 1000;
}

/** Oldest first; matches that ended at the same time keep the order in which they were recorded. */
export function sortByEndedAt(matches) {
  return matches
    .map((match, index) => ({ match, index }))
    .sort((first, second) => Date.parse(first.match.endedAt) - Date.parse(second.match.endedAt) || first.index - second.index)
    .map(({ match }) => match);
}

/** @returns {{ current: number, longest: number }} consecutive wins */
export function getWinStreaks(matches, playerId) {
  let current = 0;
  let longest = 0;
  for (const match of sortByEndedAt(matches)) {
    current = getResultForPlayer(match, playerId) === PlayerResult.WIN ? current + 1 : 0;
    longest = Math.max(longest, current);
  }
  return { current, longest };
}

export function computePlayerStats(player, matches) {
  const streaks = getWinStreaks(matches, player.playerId);
  return {
    gamesPlayed: player.gamesPlayed,
    ratedGames: player.ratedGames,
    wins: player.wins,
    losses: player.losses,
    draws: player.draws,
    winrate: getWinrate(player),
    currentWinStreak: streaks.current,
    longestWinStreak: streaks.longest,
    peakRating: player.peakRating,
  };
}
