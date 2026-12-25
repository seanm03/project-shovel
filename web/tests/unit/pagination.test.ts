import { describe, expect, it } from 'vitest';
import {
  GROUP_TABLE_PAGE_SIZE,
  GROUP_TABLE_PAGINATION_THRESHOLD,
  clampGroupPage,
  groupPageCount,
  groupPageRange,
  shouldPaginate,
} from '../../src/lib/pagination';

describe('group table pagination', () => {
  it('paginates only above the threshold and uses a bounded page size', () => {
    expect(GROUP_TABLE_PAGINATION_THRESHOLD).toBe(1000);
    expect(GROUP_TABLE_PAGE_SIZE).toBe(500);
    expect(shouldPaginate(0)).toBe(false);
    expect(shouldPaginate(1000)).toBe(false);
    expect(shouldPaginate(1001)).toBe(true);
    expect(shouldPaginate(10_000)).toBe(true);
  });

  it('computes page counts for pinned tables and paginated tables', () => {
    expect(groupPageCount(0)).toBe(1);
    expect(groupPageCount(1000)).toBe(1);
    expect(groupPageCount(1001)).toBe(3);
    expect(groupPageCount(4000)).toBe(8);
    expect(groupPageCount(10_000)).toBe(20);
  });

  it('clamps out-of-range and invalid page numbers', () => {
    expect(clampGroupPage(0, 1203)).toBe(1);
    expect(clampGroupPage(-4, 1203)).toBe(1);
    expect(clampGroupPage(Number.NaN, 1203)).toBe(1);
    expect(clampGroupPage(2, 1203)).toBe(2);
    expect(clampGroupPage(99, 1203)).toBe(3);
  });

  it('returns the full range for tables at or below the threshold', () => {
    expect(groupPageRange(1, 0)).toEqual({ start: 0, end: 0, page: 1, pageCount: 1 });
    expect(groupPageRange(3, 1000)).toEqual({ start: 0, end: 1000, page: 1, pageCount: 1 });
  });

  it('slices large tables into 500-row pages and clamps the final page', () => {
    expect(groupPageRange(1, 1203)).toEqual({ start: 0, end: 500, page: 1, pageCount: 3 });
    expect(groupPageRange(2, 1203)).toEqual({ start: 500, end: 1000, page: 2, pageCount: 3 });
    expect(groupPageRange(3, 1203)).toEqual({ start: 1000, end: 1203, page: 3, pageCount: 3 });
    expect(groupPageRange(99, 1203)).toEqual({ start: 1000, end: 1203, page: 3, pageCount: 3 });
    expect(groupPageRange(0, 1203)).toEqual({ start: 0, end: 500, page: 1, pageCount: 3 });
  });
});
