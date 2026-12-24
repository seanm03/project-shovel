export const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

export const AXE_OPTIONS = {
  runOnly: { type: 'tag' as const, values: AXE_TAGS },
  rules: { 'target-size': { enabled: true } },
};
