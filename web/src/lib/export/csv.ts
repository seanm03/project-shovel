import type { GroupMatch, ResultFilm } from '../core/client';

export const RANDOM_EXPORT_FILENAME = 'project-shovel-random-picks.csv';
export const GROUP_EXPORT_FILENAME = 'project-shovel-group-common-films.csv';
export const RANDOM_CSV_HEADER = 'Title,Year,Letterboxd URI';
export const GROUP_CSV_HEADER = 'Title,Year,Letterboxd URI,Overlap Count,Participants';

const CRLF = '\r\n';
const FORMULA_LEADING = /^\s*[=+\-@＝＋－＠]/u;
const CONTROL_LEADING = /^[\t\r\n]/;

function sanitizeCell(value: string): string {
  let text = value;
  if (CONTROL_LEADING.test(text)) {
    text = `'${text}`;
  } else if (FORMULA_LEADING.test(text)) {
    text = `\t${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

function formatRow(cells: string[]): string {
  return cells.map(sanitizeCell).join(',');
}

function yearCell(year: number | null | undefined): string {
  return year === null || year === undefined ? '' : String(year);
}

export function buildRandomCsv(results: ResultFilm[]): string {
  const rows = [
    RANDOM_CSV_HEADER,
    ...results.map((result) =>
      formatRow([result.title, yearCell(result.year), result.letterboxd_uri ?? '']),
    ),
  ];
  return `${rows.join(CRLF)}${CRLF}`;
}

export function buildGroupCsv(matches: GroupMatch[]): string {
  const rows = [
    GROUP_CSV_HEADER,
    ...matches.map((match) =>
      formatRow([
        match.title,
        yearCell(match.year),
        match.letterboxd_uri ?? '',
        String(match.overlap_count),
        match.participants.join('; '),
      ]),
    ),
  ];
  return `${rows.join(CRLF)}${CRLF}`;
}

export interface CsvDownloadEnvironment {
  document?: Document;
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
  schedule?: (callback: () => void) => void;
}

export function downloadCsv(
  filename: string,
  csv: string,
  environment: CsvDownloadEnvironment = {},
): void {
  const doc = environment.document ?? document;
  const createObjectURL =
    environment.createObjectURL ?? ((blob: Blob) => URL.createObjectURL(blob));
  const revokeObjectURL =
    environment.revokeObjectURL ?? ((url: string) => URL.revokeObjectURL(url));
  const schedule = environment.schedule ?? ((callback: () => void) => setTimeout(callback, 0));

  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = createObjectURL(blob);
  const anchor = doc.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  doc.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  schedule(() => revokeObjectURL(url));
}
