export const GROUP_TABLE_PAGINATION_THRESHOLD = 1000;
export const GROUP_TABLE_PAGE_SIZE = 500;

export function shouldPaginate(rowCount: number): boolean {
  return rowCount > GROUP_TABLE_PAGINATION_THRESHOLD;
}

export function groupPageCount(rowCount: number): number {
  if (!shouldPaginate(rowCount)) {
    return 1;
  }
  return Math.max(1, Math.ceil(rowCount / GROUP_TABLE_PAGE_SIZE));
}

export function clampGroupPage(page: number, rowCount: number): number {
  const total = groupPageCount(rowCount);
  if (!Number.isFinite(page)) {
    return 1;
  }
  return Math.min(Math.max(Math.trunc(page), 1), total);
}

export function groupPageRange(
  page: number,
  rowCount: number,
): { start: number; end: number; page: number; pageCount: number } {
  if (!shouldPaginate(rowCount)) {
    return { start: 0, end: rowCount, page: 1, pageCount: 1 };
  }
  const total = groupPageCount(rowCount);
  const current = clampGroupPage(page, rowCount);
  const start = (current - 1) * GROUP_TABLE_PAGE_SIZE;
  return {
    start,
    end: Math.min(rowCount, start + GROUP_TABLE_PAGE_SIZE),
    page: current,
    pageCount: total,
  };
}
