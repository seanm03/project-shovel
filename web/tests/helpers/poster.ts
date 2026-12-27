import { expect, type Locator } from '@playwright/test';

export async function expectPosterTextInset(poster: Locator) {
  const metrics = await poster.evaluate((element) => {
    const frame = element.querySelector('.film-poster__frame');
    const title = element.querySelector('.film-poster__title');
    if (!frame || !title) {
      throw new Error('Poster frame or title is missing.');
    }
    const year = element.querySelector('.film-poster__year');
    const text = year && getComputedStyle(year).display !== 'none' ? year : title;
    const frameRect = frame.getBoundingClientRect();
    const textRect = text.getBoundingClientRect();
    return {
      left: textRect.left - frameRect.left,
      right: frameRect.right - textRect.right,
      bottom: frameRect.bottom - textRect.bottom,
      hasKicker: Boolean(element.querySelector('.film-poster__kicker')),
    };
  });

  expect(metrics.hasKicker).toBe(false);
  expect(metrics.bottom).toBeGreaterThanOrEqual(1.5);
  expect(metrics.bottom).toBeLessThanOrEqual(2.5);
  expect(metrics.left).toBeGreaterThanOrEqual(3);
  expect(metrics.left).toBeLessThanOrEqual(10);
  expect(metrics.right).toBeGreaterThan(0);
  return metrics;
}
