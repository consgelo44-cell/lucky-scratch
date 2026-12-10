function escapePdfText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/[^\x20-\x7E]/g, '?');
}

function truncateCell(val: unknown, maxLen: number): string {
  const str = val === null || val === undefined ? '' : String(val);
  // Replace Philippine Peso sign with PHP in standard PDF Type1 Helvetica encoding
  const normalized = str.replace(/₱/g, 'PHP ');
  return normalized.length > maxLen ? `${normalized.slice(0, maxLen - 1)}~` : normalized;
}

export function buildPdfReportBuffer(params: {
  title: string;
  subtitle: string;
  headers: string[];
  rows: unknown[][];
}): Buffer {
  const linesPerPage = 42;
  const colWidth = Math.max(10, Math.floor(92 / Math.max(1, params.headers.length)));

  const formatRow = (cells: unknown[]) =>
    cells.map((c) => truncateCell(c, colWidth - 1).padEnd(colWidth, ' ')).join(' ');

  const allBodyLines: string[] = [];
  allBodyLines.push(formatRow(params.headers));
  allBodyLines.push('-'.repeat(Math.min(105, params.headers.length * (colWidth + 1))));
  for (const row of params.rows) {
    allBodyLines.push(formatRow(row));
  }

  const pageChunks: string[][] = [];
  for (let i = 0; i < allBodyLines.length; i += linesPerPage) {
    pageChunks.push(allBodyLines.slice(i, i + linesPerPage));
  }
  if (pageChunks.length === 0) {
    pageChunks.push(['No records matched the selected filter criteria.']);
  }

  const objects: string[] = [];
  // 1: Catalog, 2: Pages, 3: Font (Courier for crisp aligned tabular columns)
  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj');

  const pageObjectIds: number[] = [];
  const nextObjStart = 4;

  // Placeholder for Pages object (index 1 -> obj 2)
  objects.push('');
  objects.push(
    '3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>\nendobj'
  );

  let currentObjId = nextObjStart;
  for (let p = 0; p < pageChunks.length; p++) {
    const pageObjId = currentObjId++;
    const contentObjId = currentObjId++;
    pageObjectIds.push(pageObjId);

    const streamLines: string[] = [
      'BT',
      '/F1 11 Tf',
      '40 755 Td',
      `(${escapePdfText(params.title)}) Tj`,
      '0 -15 Td',
      '/F1 8 Tf',
      `(${escapePdfText(`${params.subtitle} | Page ${p + 1} of ${pageChunks.length}`)}) Tj`,
      '0 -20 Td',
      '/F1 7.5 Tf',
    ];

    for (const line of pageChunks[p]) {
      streamLines.push(`(${escapePdfText(line)}) Tj`);
      streamLines.push('0 -15 Td');
    }
    streamLines.push('ET');
    const stream = streamLines.join('\n');

    objects.push(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj`
    );
    objects.push(
      `${contentObjId} 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream\nendobj`
    );
  }

  objects[1] = `2 0 obj\n<< /Type /Pages /Kids [${pageObjectIds
    .map((id) => `${id} 0 R`)
    .join(' ')}] /Count ${pageObjectIds.length} >>\nendobj`;

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += `${obj}\n`;
  }

  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'utf8');
}
