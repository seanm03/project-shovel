import { expectAxeClean } from './a11y';
import type { Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type ManualCheckViewport = 'desktop-1280x800' | 'mobile-390x844' | 'narrow-320x640';

export const MANUAL_CHECK_VIEWPORTS: Record<
  ManualCheckViewport,
  { width: number; height: number }
> = {
  'desktop-1280x800': { width: 1280, height: 800 },
  'mobile-390x844': { width: 390, height: 844 },
  'narrow-320x640': { width: 320, height: 640 },
};

export interface AxeIncompleteEntry {
  state: string;
  id: string;
  impact: string | null;
  help: string;
  nodes: Array<{ target: string; failureSummary: string }>;
}

const entries: AxeIncompleteEntry[] = [];
const outputDir = fileURLToPath(new URL('../../test-results/manual-checks', import.meta.url));

function ensureDir(path: string): string {
  mkdirSync(path, { recursive: true });
  return path;
}

export function manualChecksDir(): string {
  return ensureDir(outputDir);
}

export async function captureScreenshot(
  page: Page,
  viewport: ManualCheckViewport,
  name: string,
): Promise<void> {
  const dir = ensureDir(join(manualChecksDir(), viewport));
  await page.screenshot({
    path: join(dir, `${name}.png`),
    fullPage: true,
    animations: 'disabled',
  });
}

function targetLabel(target: unknown): string {
  if (!Array.isArray(target)) {
    return String(target);
  }
  return target
    .map((part) => (Array.isArray(part) ? part.join(' ') : String(part)))
    .join(' ');
}

export async function recordAxe(page: Page, state: string): Promise<void> {
  const incomplete = await expectAxeClean(page);
  for (const item of incomplete) {
    entries.push({
      state,
      id: item.id,
      impact: item.impact ?? null,
      help: item.help,
      nodes: item.nodes.map((node) => ({
        target: targetLabel(node.target),
        failureSummary: node.failureSummary ?? '',
      })),
    });
  }
}

export function writeAxeIncompleteReport(): string {
  const path = join(manualChecksDir(), 'axe-incomplete.json');
  writeFileSync(path, `${JSON.stringify(entries, null, 2)}\n`, 'utf8');
  return path;
}
