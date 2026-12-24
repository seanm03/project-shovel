import { describe, expect, it } from 'vitest';
import { AXE_OPTIONS, AXE_TAGS } from '../helpers/axe-options';

describe('axe helper options', () => {
  it('keeps both the tag scope and the target-size rule', () => {
    expect(AXE_OPTIONS.runOnly.type).toBe('tag');
    expect(AXE_OPTIONS.runOnly.values).toEqual(AXE_TAGS);
    expect(AXE_OPTIONS.runOnly.values).toEqual(
      expect.arrayContaining(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa', 'best-practice']),
    );
    expect(AXE_OPTIONS.rules['target-size'].enabled).toBe(true);
  });
});
