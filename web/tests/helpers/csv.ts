export function generateCsv(rows: number, prefix = 'Synthetic'): string {
  const lines = ['Date,Name,Year,Letterboxd URI'];
  for (let i = 0; i < rows; i += 1) {
    const year = 1950 + (i % 76);
    lines.push(
      `2024-01-01,${prefix} Film ${i},${year},https://boxd.it/${prefix}${String(i).padStart(5, '0')}`,
    );
  }
  return `${lines.join('\n')}\n`;
}
