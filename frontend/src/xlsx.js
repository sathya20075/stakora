// A small Excel (.xlsx) writer: one sheet, bold header row, text and number
// cells. An .xlsx file is a zip of XML files; they are stored uncompressed.

const enc = new TextEncoder();
const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (b) => {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i += 1) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

function zip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  let centralSize = 0;
  for (const [path, text] of files) {
    const name = enc.encode(path);
    const data = enc.encode(text);
    // Shared by the local and central headers: version, flags, method, time, date (1 Jan 1980), crc, sizes, name length, extra length.
    const common = new DataView(new ArrayBuffer(26));
    common.setUint16(0, 20, true);
    common.setUint16(8, 0x21, true);
    common.setUint32(10, crc32(data), true);
    common.setUint32(14, data.length, true);
    common.setUint32(18, data.length, true);
    common.setUint16(22, name.length, true);
    const tail = new DataView(new ArrayBuffer(14)); // comment length, disk, attributes, offset of the local header
    tail.setUint32(10, offset, true);
    parts.push(new Uint8Array([0x50, 0x4b, 3, 4]), common, name, data);
    central.push(new Uint8Array([0x50, 0x4b, 1, 2, 20, 0]), common, tail, name);
    offset += 30 + name.length + data.length;
    centralSize += 46 + name.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return [...parts, ...central, end];
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org';
const esc = (v) => String(v ?? '')
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Excel keeps 15 significant digits; a longer number is written as text so it stays exact.
const isNumber = (v) => /^-?\d+(\.\d+)?$/.test(v) && v.replace(/^-?0*\.?0*|\./g, '').length <= 15;

const row = (cells, numeric, style = '') => `<row>${cells.map((v, i) => (
  numeric.includes(i) && isNumber(String(v ?? ''))
    ? `<c${style}><v>${v}</v></c>`
    : `<c t="inlineStr"${style}><is><t xml:space="preserve">${esc(v)}</t></is></c>`)).join('')}</row>`;

// header: titles; rows: arrays of values; numeric: indexes of the number columns.
export function xlsxBlob(header, rows, numeric = []) {
  const sheet = `${XML}<worksheet xmlns="${NS}/spreadsheetml/2006/main">`
    + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    + `<cols><col min="1" max="${header.length}" width="20" customWidth="1"/></cols>`
    + `<sheetData>${row(header, [], ' s="1"')}${rows.map((r) => row(r, numeric)).join('')}</sheetData></worksheet>`;
  const rel = (id, type, target) => `<Relationship Id="${id}" Type="${NS}/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
  const rels = (inner) => `${XML}<Relationships xmlns="${NS}/package/2006/relationships">${inner}</Relationships>`;
  const type = (part, t) => `<Override PartName="${part}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${t}+xml"/>`;
  return new Blob(zip([
    ['[Content_Types].xml', `${XML}<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
      + `${type('/xl/workbook.xml', 'sheet.main')}${type('/xl/worksheets/sheet1.xml', 'worksheet')}${type('/xl/styles.xml', 'styles')}</Types>`],
    ['_rels/.rels', rels(rel('rId1', 'officeDocument', 'xl/workbook.xml'))],
    ['xl/workbook.xml', `${XML}<workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><sheets><sheet name="Report" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', rels(rel('rId1', 'worksheet', 'worksheets/sheet1.xml') + rel('rId2', 'styles', 'styles.xml'))],
    ['xl/styles.xml', `${XML}<styleSheet xmlns="${NS}/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>`
      + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders>'
      + '<cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf xfId="0"/><xf fontId="1" applyFont="1" xfId="0"/></cellXfs></styleSheet>'],
    ['xl/worksheets/sheet1.xml', sheet],
  ]), { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
