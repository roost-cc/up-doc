import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base } from '@playwright/test';
import MCR from 'monocart-coverage-reports';

export { expect } from '@playwright/test';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CDN_CACHE = path.join(REPO_ROOT, 'test-results/cdn-cache');

/**
 * The browser coverage of the viewer, as `reports/e2e.lcov`. Both hosts serve the repo's `web/`
 * at `/_/` on localhost, so a script there is the file of that name in `web/`, whatever the port.
 * The page itself, the CDN scripts and the fixtures' content are left out. `clean: false` keeps
 * the unit tier's reports, which share the directory.
 */
export const mcr = MCR({
  outputDir: path.join(REPO_ROOT, 'reports'),
  clean: false,
  reports: [['lcovonly', { file: 'e2e.lcov' }], 'console-summary'],
  entryFilter: (entry) => {
    const { hostname, pathname } = new URL(entry.url);
    return hostname === 'localhost' && pathname.startsWith('/_/') && pathname.endsWith('.js');
  },
  // monocart hands over the URL without its protocol, with the port's `:` as `-`:
  // `localhost-4181/_/index.js`. Called again on the path it returned, which then stays.
  sourcePath: (filePath) => filePath.replace(/^localhost-\d+\/_\//, 'web/'),
});

/**
 * Answer a CDN request from disk, fetching each URL once per run. Every test is a fresh browser
 * context with an empty cache, and the two hosts' projects together make enough real CDN requests
 * that the last ones stall until the test times out.
 *
 * @param {import("@playwright/test").Route} route
 */
async function fromCdnCache(route) {
  const key = createHash('sha256').update(route.request().url()).digest('hex');
  const file = path.join(CDN_CACHE, key);
  if (!fs.existsSync(file)) {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const entry = {
      status: response.status(),
      headers: response.headers(),
      body: (await response.body()).toString('base64'),
    };
    fs.mkdirSync(CDN_CACHE, { recursive: true });
    // Workers race for the same URL: the rename makes the last whole file win
    const partial = `${file}.${process.pid}`;
    fs.writeFileSync(partial, JSON.stringify(entry));
    fs.renameSync(partial, file);
  }
  const { status, headers, body } = JSON.parse(fs.readFileSync(file, 'utf8'));
  return route.fulfill({ status, headers, body: Buffer.from(body, 'base64') });
}

/** Tests that block a CDN URL use `page.route`, which is asked before this context route. */
export const test = base.extend({
  context: async ({ context }, use) => {
    await context.route((url) => url.hostname !== 'localhost', fromCdnCache);
    await use(context);
    // A test may end with a CDN request still in flight
    await context.unrouteAll({ behavior: 'ignoreErrors' });
  },
  // Every test collects the browser coverage of its page. Every project runs Chromium
  // (`playwright.config.js`), the one browser with `page.coverage`.
  coverage: [
    async ({ page }, use) => {
      await page.coverage.startJSCoverage({ resetOnNavigation: false });
      await use();
      const coverage = await page.coverage.stopJSCoverage();
      // monocart logs an error for an empty list: a test that opens no page has none.
      if (coverage.length) await mcr.add(coverage);
    },
    { auto: true },
  ],
});

/** The fixture roots under `test/fixtures/` and the port each one's `docserver.js` listens on. */
export const FIXTURES = {
  plain: 4181,
  site: 4182,
  search: 4183,
  'search-lunr': 4184,
  'search-major': 4185,
  'search-malformed': 4186,
};

/** What a fixture's `test/static-server.js` port adds to its `docserver.js` port. */
export const STATIC_PORT_OFFSET = 100;

/**
 * The URL on the host of the running project. Call it inside a test body.
 *
 * @param {keyof typeof FIXTURES} name
 * @param {string} pathname
 * @returns {string}
 */
export function url(name, pathname) {
  return `http://localhost:${FIXTURES[name] + test.info().project.metadata.portOffset}${pathname}`;
}

/**
 * Open `pathname` and wait until the page has rendered its content.
 *
 * @param {import("@playwright/test").Page} page
 * @param {keyof typeof FIXTURES} name
 * @param {string} pathname
 */
export async function open(page, name, pathname) {
  await page.goto(url(name, pathname));
  await page.locator('nav.breadcrumbs').waitFor();
}

/**
 * Whether the document is wider than the viewport (the page scrolls sideways).
 *
 * @param {import("@playwright/test").Page} page
 * @returns {Promise<boolean>}
 */
export function scrollsSideways(page) {
  return page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
}
