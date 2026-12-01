/**
 * Entry point: `npm start`. Configuration from .env (see .env.example).
 */
import { loadConfig, findConfigProblems, findConfigWarnings } from './config.js';
import { createStatsApi } from './app.js';

const config = loadConfig();

const problems = findConfigProblems(config);
if (problems.length > 0) {
  console.error('Cannot start, the configuration is incomplete:');
  problems.forEach((problem) => console.error(`  - ${problem}`));
  console.error('Copy .env.example to .env (Windows: copy .env.example .env) and fill it in.');
  process.exit(1);
}
findConfigWarnings(config).forEach((warning) => console.warn(`[config] ${warning}`));

const statsApi = createStatsApi(config);
try {
  await statsApi.start();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

let isStopping = false;
async function shutDown(signal) {
  if (isStopping) return;
  isStopping = true;
  console.log(`\n${signal} received, saving data and stopping...`);
  await statsApi.stop();
  process.exit(0);
}
process.on('SIGINT', () => shutDown('SIGINT'));
process.on('SIGTERM', () => shutDown('SIGTERM'));
