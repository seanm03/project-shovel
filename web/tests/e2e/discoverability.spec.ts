import { expect, test } from '@playwright/test';
import {
  expectCspMeta,
  expectNetworkClean,
  expectNoCspViolations,
  installCspMonitor,
  monitorNetwork,
} from '../helpers/a11y';

const basePath = process.env.VITE_BASE_PATH || '/';
const ROBOTS_TOKENS = [
  'Google-Extended',
  'GPTBot',
  'OAI-SearchBot',
  'ClaudeBot',
  'Claude-SearchBot',
  'PerplexityBot',
  'CCBot',
  'Applebot-Extended',
  '__usage_ai-training',
];

test.describe('Discoverability readiness', () => {
  test('serves robots.txt with AI crawler tokens and no Googlebot/Bingbot wildcard block', async ({
    page,
  }) => {
    await page.goto('./');
    const origin = new URL(page.url()).origin;
    const response = await page.request.get(`${origin}${basePath}robots.txt`);
    expect(response.status()).toBe(200);
    const robots = await response.text();
    expect(robots).not.toMatch(/User-agent:\s*Googlebot\s+Disallow:\s*\//i);
    expect(robots).not.toMatch(/User-agent:\s*Bingbot\s+Disallow:\s*\//i);
    for (const token of ROBOTS_TOKENS) {
      const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      expect(robots).toMatch(new RegExp(`User-agent:\\s*${escaped}\\s*\\r?\\nDisallow:\\s*/`, 'i'));
    }
  });

  test('all pages expose ordered discovery meta tags and base-path assets', async ({ page }) => {
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    for (const path of ['./', 'random/', 'group/', '404.html']) {
      await page.goto(path);
      // Let lazy WASM/app requests settle so navigating to the next page cannot abort them mid-flight.
      await page.waitForLoadState('networkidle');
      await page.evaluate(() => document.fonts.ready);
      await expectCspMeta(page);
      const order = await page.evaluate(() => {
        const metas = Array.from(document.head.querySelectorAll('meta'));
        const find = (name: string, content?: string) =>
          metas.findIndex(
            (meta) =>
              meta.getAttribute('name') === name &&
              (content === undefined || meta.getAttribute('content') === content),
          );
        const csp = document.head.querySelector<HTMLMetaElement>(
          'meta[http-equiv="Content-Security-Policy"]',
        );
        const firstAsset = document.head.querySelector('script, style, link[rel="stylesheet"]');
        return {
          csp: metas.indexOf(csp as HTMLMetaElement),
          robots: find('robots'),
          bingGrounding: find('Bingbot', 'ai-grounding:disallow'),
          bingTraining: find('Bingbot', 'ai-training:disallow'),
          referrer: find('referrer'),
          robotsContent: metas[find('robots')]?.getAttribute('content') ?? '',
          referrerContent: metas[find('referrer')]?.getAttribute('content') ?? '',
          cspBeforeAssets:
            !firstAsset ||
            Boolean(csp && csp.compareDocumentPosition(firstAsset) & Node.DOCUMENT_POSITION_FOLLOWING),
          assetUrls: [
            ...Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')).map(
              (link) => link.getAttribute('href') ?? '',
            ),
            ...Array.from(document.querySelectorAll<HTMLScriptElement>('script[src]')).map(
              (script) => script.getAttribute('src') ?? '',
            ),
          ],
        };
      });
      expect(order.robotsContent).toBe('noindex, nofollow');
      expect(order.referrerContent).toBe('no-referrer');
      expect(order.csp).toBeGreaterThanOrEqual(0);
      expect(order.csp).toBeLessThan(order.robots);
      expect(order.robots).toBeLessThan(order.bingGrounding);
      expect(order.bingGrounding).toBeLessThan(order.bingTraining);
      expect(order.bingTraining).toBeLessThan(order.referrer);
      expect(order.cspBeforeAssets).toBe(true);
      for (const asset of order.assetUrls) {
        expect(asset.startsWith(basePath), `${path} asset ${asset} should start with ${basePath}`).toBe(
          true,
        );
      }
    }
    await expectNoCspViolations(page);
    expectNetworkClean(monitor, { origin: new URL(page.url()).origin, basePath });
  });
});
