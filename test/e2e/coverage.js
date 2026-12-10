import { mcr } from './fixtures.js';

/**
 * Playwright's global setup: clear the coverage a stopped run left behind, and return the
 * teardown that writes `reports/e2e.lcov` from every test's coverage when the run ends.
 */
export default async function coverageSetup() {
  await mcr.cleanCache();
  return () => mcr.generate();
}
