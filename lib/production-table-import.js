import { isProductionShipmentDate, validateBatches } from './production-records.js';
import { getProductionNameColumn, rowsToProductionUnits } from './production-import.js';
import { checkSpreadsheetZip, readWordDocumentXml } from './office-zip.js';

const maxRows = 4000;
const maxColumns = 150;
const maxCells = 60000;

function checkDimensions(rows, columns) {
  if (rows > maxRows || columns > maxColumns || rows * columns > maxCells) {
    throw new Error('表格范围过大，请将清单分成较小的工作表后重试。');
  }
}

export function spreadsheetTable(sheet, title, utils) {
  if (!sheet['!ref']) return null;
  const range = utils.decode_range(sheet['!ref']);
  const rowCount = range.e.r - range.s.r + 1;
  const columnCount = range.e.c - range.s.c + 1;
  checkDimensions(rowCount, columnCount);

  const covered = new Set();
  const merges = new Map();
  const key = (row, column) => row * columnCount + column;
  for (const { s, e } of sheet['!merges'] || []) {
    if (s.r < range.s.r || s.c < range.s.c || e.r > range.e.r || e.c > range.e.c) {
      throw new Error('表格的合并单元格范围无效。');
    }
    const rowSpan = e.r - s.r + 1;
    const colSpan = e.c - s.c + 1;
    merges.set(key(s.r - range.s.r, s.c - range.s.c), { rowSpan, colSpan });
    for (let row = s.r; row <= e.r; row += 1) {
      for (let column = s.c; column <= e.c; column += 1) {
        if (row !== s.r || column !== s.c) covered.add(key(row - range.s.r, column - range.s.c));
      }
    }
  }

  const omittedColumns = new Set();
  const rows = Array.from({ length: rowCount }, (_, row) => {
    const cells = [];
    let nameColumn;
    for (let column = 0; column < columnCount; column += 1) {
      const coordinate = key(row, column);
      const address = utils.encode_cell({ r: range.s.r + row, c: range.s.c + column });
      const cell = sheet[address];
      if (cell?.c?.some(comment => comment.a === 'iERP' && comment.t === '设备名称列')) nameColumn = column;
      if (cell?.c?.some(comment => comment.a === 'iERP' && comment.t === '已略过技术参数列')) omittedColumns.add(column);
      if (covered.has(coordinate)) continue;
      const excel = cell && (cell.f || ['n', 'b', 'e'].includes(cell.t))
        ? { excel: { t: cell.t || 'n', v: cell.v, ...(cell.f ? { f: cell.f } : {}), ...(cell.z ? { z: cell.z } : {}) } }
        : {};
      const inStock = cell?.c?.some(comment => comment.a === 'iERP' && comment.t === '生产进度：已入库');
      cells.push({ ...excel, ...(inStock ? { inStock: true } : {}), column, text: cell?.w ?? String(cell?.v ?? (cell?.f ? '=' + cell.f : '')), ...merges.get(coordinate) });
    }
    return { cells, ...(nameColumn === undefined ? {} : { nameColumn }) };
  });
  return { title, columnCount, rows, origin: range.s, ...(omittedColumns.size ? { omittedColumns: [...omittedColumns] } : {}) };
}

const children = (node, name) => Array.from(node?.children || []).filter(child =>
  child.localName === name && child.namespaceURI === node.namespaceURI
);
const first = (node, name) => children(node, name)[0];
const attribute = (node, name) => node?.getAttributeNS(node.namespaceURI, name);

function wordCellText(cell) {
  // 以段落和软换行为单位保留原文字，格式化文本在界面上作为纯文本显示。
  const paragraphs = Array.from(cell.getElementsByTagNameNS(cell.namespaceURI, 'p'));
  return paragraphs.map(paragraph => {
    const parts = [];
    const walk = node => {
      if (node.namespaceURI === cell.namespaceURI) {
        if (node.localName === 't') { parts.push(node.textContent || ''); return; }
        if (node.localName === 'tab') { parts.push('\t'); return; }
        if (node.localName === 'br' || node.localName === 'cr') { parts.push('\n'); return; }
        if (node.localName === 'p' && node !== paragraph) return;
      }
      Array.from(node.children).forEach(walk);
    };
    walk(paragraph);
    return parts.join('');
  }).join('\n');
}

function wordTable(node, title) {
  const tableRows = children(node, 'tr');
  // Word 可将行放在内容控件中。
  const rowsInOrder = Array.from(node.children).flatMap(child =>
    child.localName === 'sdt' ? children(first(child, 'sdtContent'), 'tr') :
      tableRows.includes(child) ? [child] : []
  );
  let columnCount = children(first(node, 'tblGrid'), 'gridCol').length;
  let verticalMerges = new Map();
  const rows = rowsInOrder.map(row => {
    let column = Number(attribute(first(first(row, 'trPr'), 'gridBefore'), 'val')) || 0;
    if (!Number.isSafeInteger(column) || column < 0 || column > maxColumns) {
      throw new Error('Word 表格包含无效的起始列。');
    }
    const cells = Array.from({ length: column }, (_, index) => ({ column: index, text: '' }));
    const nextMerges = new Map();
    for (const cell of children(row, 'tc')) {
      const props = first(cell, 'tcPr');
      const colSpan = Number(attribute(first(props, 'gridSpan'), 'val')) || 1;
      const merge = first(props, 'vMerge');
      const anchor = verticalMerges.get(column);
      if (!Number.isSafeInteger(colSpan) || colSpan < 1 || column + colSpan > maxColumns) {
        throw new Error('Word 表格包含无效的列范围。');
      }
      if (merge && attribute(merge, 'val') !== 'restart' && anchor?.colSpan === colSpan) {
        anchor.rowSpan += 1;
        nextMerges.set(column, anchor);
      } else {
        const sourceCell = { column, text: wordCellText(cell), colSpan, rowSpan: 1 };
        cells.push(sourceCell);
        if (merge) nextMerges.set(column, sourceCell);
      }
      column += colSpan;
    }
    columnCount = Math.max(columnCount, column);
    verticalMerges = nextMerges;
    return { cells, ...(first(first(row, 'trPr'), 'tblHeader') ? { header: true } : {}) };
  });
  checkDimensions(rows.length, columnCount);
  return { title, columnCount, rows };
}

export function parseWordTables(xml, parser = new DOMParser()) {
  const document = parser.parseFromString(xml, 'application/xml');
  const root = document.documentElement;
  if (root?.localName !== 'document' || document.getElementsByTagName('parsererror').length) {
    throw new Error('Word 文件的表格内容无法读取。');
  }
  return Array.from(root.getElementsByTagNameNS(root.namespaceURI, 'tbl'))
    .filter(table => {
      for (let parent = table.parentElement; parent; parent = parent.parentElement) {
        if (parent.namespaceURI === root.namespaceURI && parent.localName === 'tbl') return false;
      }
      return true;
    })
    .map((table, index) => wordTable(table, '表格 ' + (index + 1)))
    .filter(table => table.rows.length && table.columnCount);
}

export async function readProductionTables(file) {
  if (file.size > 10 * 1024 * 1024) throw new Error('单个导入文件需小于 10 MB。');
  const buffer = await file.arrayBuffer();
  let tables;
  if (/\.docx$/i.test(file.name)) {
    tables = parseWordTables(await readWordDocumentXml(buffer));
  } else if (/\.(xlsx|xls|csv|txt)$/i.test(file.name)) {
    await checkSpreadsheetZip(buffer);
    const { read, utils } = await import('xlsx');
    const workbook = read(buffer, { type: 'array', raw: true, cellHTML: false, cellNF: true });
    tables = workbook.SheetNames.map(title => spreadsheetTable(workbook.Sheets[title], title, utils)).filter(Boolean);
  } else {
    throw new Error('请选择 Excel、Word 表格或 CSV 文件。旧版 Word 请另存为 .docx。');
  }
  if (!tables.length) throw new Error('文件中没有可导入的表格。');
  return tables.map(table => ({
    ...table,
    id: globalThis.crypto?.randomUUID?.() || 'table-' + Date.now() + '-' + Math.random().toString(36).slice(2),
    fileName: file.name
  }));
}

function tableTextRows(table) {
  return table.rows.map(row => {
    const columns = Array(table.columnCount).fill('');
    for (const cell of row.cells) columns[cell.column] = cell.text;
    return columns;
  });
}

export function detectProductionHeaders(table) {
  return tableTextRows(table)
    .map((columns, index) => ({ index, nameColumn: table.rows[index].nameColumn ?? getProductionNameColumn(columns) }))
    .filter(header => header.nameColumn >= 0);
}

const isSummary = text => /^(?:合计|总计|小计|汇总|备注)(?:[：:\s（(]|$)/u.test(text.trim());

const headingNumber = /^[一二三四五六七八九十百]+[、．.：:]$/u;
const roomLabel = /(?:房间|区域|区|厨房|[备配洗消库藏加工菜冷热饭餐清洁物料][间室]|库)$/u;
const parameterHeader = /^(?:技术参数(?:[（(].+[）)])?|技术参数及要求|技术规格参数|technicalparameters)$/iu;

function isRoomGroup(row, nameColumn, hasHeader = true) {
  if (row.group) return true;
  const meaningful = row.cells.filter(cell => /[\p{L}\p{N}]/u.test(cell.text));
  if (meaningful.length === 1 && (meaningful[0].colSpan || 1) > 1) return true;
  if (!hasHeader) return false;

  const nameCell = meaningful.find(cell => cell.column === nameColumn);
  if (meaningful.length === 2) {
    const ordinal = meaningful.find(cell => {
      const label = cell.text.normalize('NFKC').replace(/\s+/g, '');
      return headingNumber.test(label) || (/^\d+[、.:]$/u.test(label) && roomLabel.test(nameCell?.text.trim() || ''));
    });
    const title = meaningful.find(cell => cell !== ordinal)?.text || '';
    if (ordinal && /[\p{L}]/u.test(title)) return true;
  }
  if (meaningful.length !== 1) return false;
  return roomLabel.test((nameCell || meaningful[0]).text.trim());
}

function parameterColumns(table, headers) {
  const omitted = new Set(table.omittedColumns || []);
  for (const index of headers) {
    for (const cell of table.rows[index].cells) {
      if (!parameterHeader.test(cell.text.replace(/\s+/g, ''))) continue;
      if ((cell.colSpan || 1) === 1) omitted.add(cell.column);
    }
  }
  return omitted;
}

function withoutParameterCells(row, omitted) {
  if (!omitted.size) return row;
  const cells = row.cells.filter(cell => {
    const end = cell.column + (cell.colSpan || 1);
    for (let column = cell.column; column < end; column += 1) {
      if (!omitted.has(column)) return true;
    }
    return false;
  });
  return { ...row, cells };
}

// 旧清单只在读取时纠正分类和显示，原保存记录仍可随旧版使用。
export function getProductionTableView(table) {
  const headers = detectProductionHeaders(table);
  const omitted = parameterColumns(table, [
    ...headers.map(header => header.index),
    ...table.rows.flatMap((row, index) => row.header ? [index] : [])
  ]);
  const headerColumns = new Map(headers.map(header => [header.index, header.nameColumn]));
  let nameColumn = headers[0]?.nameColumn ?? 0;
  const hasHeader = headers.length > 0 || table.rows.some(row => row.header);
  const rows = table.rows.map((row, index) => {
    const trimmed = withoutParameterCells(row, omitted);
    if (row.header || headerColumns.has(index)) {
      nameColumn = row.nameColumn ?? headerColumns.get(index) ?? nameColumn;
      return trimmed;
    }
    if (!isRoomGroup(trimmed, nameColumn, hasHeader)) return trimmed;
    const { itemId, removed, ...group } = trimmed;
    return { ...group, group: true };
  });
  return { ...table, rows, ...(omitted.size ? { omittedColumns: [...omitted] } : {}) };
}

export function getProductionDeviceItems(record) {
  const groupIds = new Set();
  for (const table of record.sourceTables || []) {
    const view = getProductionTableView(table);
    table.rows.forEach((row, index) => {
      if (row.itemId && view.rows[index].group) groupIds.add(row.itemId);
    });
  }
  return groupIds.size ? record.items.filter(item => !groupIds.has(item.id)) : record.items;
}

export function filterProductionSheetRows(table, itemIds, { keepSourceRows = false } = {}) {
  const keep = new Set();
  let headerIndex = -1;
  let groupIndex = -1;
  table.rows.forEach((row, index) => {
    if (keepSourceRows && !row.itemId && !row.removed) keep.add(index);
    if (row.header) {
      headerIndex = index;
      groupIndex = -1;
    } else if (row.group) {
      groupIndex = index;
    } else if (row.itemId && itemIds.has(row.itemId)) {
      keep.add(index);
      if (headerIndex >= 0) keep.add(headerIndex);
      if (groupIndex >= 0) keep.add(groupIndex);
    }
  });
  if (!keep.size) return { ...table, rows: [] };

  const rows = [];
  const retainedBefore = [0];
  table.rows.forEach((row, index) => {
    if (keep.has(index)) rows.push({ ...row, cells: [] });
    retainedBefore.push(rows.length);
  });

  // Excel 和 Word 的纵向合并如果从隐藏行开始，将锚点移到第一条可见行。
  table.rows.forEach((row, index) => {
    for (const cell of row.cells) {
      const end = Math.min(index + (cell.rowSpan || 1), table.rows.length);
      const keptSpan = retainedBefore[end] - retainedBefore[index];
      if (keptSpan) rows[retainedBefore[index]].cells.push({ ...cell, rowSpan: keptSpan });
    }
  });
  for (const row of rows) row.cells.sort((a, b) => a.column - b.column);
  return { ...table, rows };
}

export function prepareProductionTable(table, { headerIndex, nameColumn, include = {}, actualSpecs = {} } = {}) {
  const textRows = tableTextRows(table);
  const headers = detectProductionHeaders(table);
  const chosen = headerIndex === undefined ? headers[0] : { index: headerIndex, nameColumn };
  const recognizedHeaders = chosen
    ? new Map([[chosen.index, chosen.nameColumn], ...headers.filter(header => header.index > chosen.index)
        .map(header => [header.index, header.nameColumn])])
    : new Map();
  let currentHeader = chosen?.index ?? 0;
  let currentNameColumn = chosen?.nameColumn ?? 0;
  // 识别本系统导出时追加的一组栏目，原始报价表里同名的备注列仍按原样保留。
  const actionNames = ['生产备注', '设备来源', '外协安装', '发货状态'];
  const firstHeader = textRows.find(columns => columns.some((text, index) => text === actionNames[0] &&
    actionNames.every((name, offset) => columns[index + offset] === name) &&
    (index + 4 === columns.length || (index + 5 === columns.length && columns.at(-1) === '实际生产规格'))));
  const actionStart = firstHeader ? firstHeader.length - (firstHeader.at(-1) === '实际生产规格' ? 5 : 4) : table.columnCount;
  const syntheticFooter = firstHeader && firstHeader === textRows.at(-1) &&
    firstHeader.slice(0, actionStart).every(value => !value.trim());
  const omitted = parameterColumns(table, [...recognizedHeaders.keys()]);
  const itemDetails = {};
  const mergedColumns = new Map();
  const items = [];

  const rows = table.rows.map((original, index) => {
    const row = withoutParameterCells({
      ...original,
      cells: original.cells.filter(cell => cell.column < actionStart)
    }, omitted);
    for (const [column, merge] of mergedColumns) {
      if (merge.end <= index) mergedColumns.delete(column);
    }
    const actionHeader = firstHeader && textRows[index].slice(actionStart).every((v, n) => v === firstHeader[actionStart + n]);
    if (firstHeader ? actionHeader && !(syntheticFooter && index === textRows.length - 1) : recognizedHeaders.has(index)) {
      currentHeader = index;
      currentNameColumn = recognizedHeaders.get(index) ?? currentNameColumn;
      mergedColumns.clear();
      return { ...row, header: true, nameColumn: currentNameColumn };
    }
    if (isRoomGroup(row, currentNameColumn, Boolean(chosen))) {
      mergedColumns.delete(currentNameColumn);
      return { ...row, group: true };
    }
    for (const cell of row.cells) {
      if ((cell.rowSpan || 1) > 1) mergedColumns.set(cell.column, { end: index + cell.rowSpan, text: cell.text });
    }
    const values = textRows[index];
    const text = (values[currentNameColumn] || mergedColumns.get(currentNameColumn)?.text || '').trim();
    const [note, source, install, shipment, actualSpec] = values.slice(actionStart);
    if (shipment === '已移除') return { ...row, removed: true };
    const nonEmptyCells = row.cells.filter(cell => cell.text.trim());
    const firstValue = nonEmptyCells[0]?.text || '';
    const device = Boolean(chosen && index > currentHeader && nonEmptyCells.length && text && !isSummary(firstValue));
    const exportedDevice = shipment?.startsWith('部分发货') || shipment === '未发货' || shipment?.startsWith('已发货');
    if (!(include[index] ?? (firstHeader ? exportedDevice : device))) return row;
    const name = text || firstValue.trim();
    if (!name) return row;

    // 旧页面仍从 items 读取设备，其余原表单元格保留在表格中。
    const headerRow = chosen ? textRows[currentHeader].slice(0, actionStart) : Array(actionStart).fill('');
    // 固定预览中确认的名称列，附加栏目也不参与原表参数的推断。
    headerRow[currentNameColumn] = '设备名称';
    const itemValues = values.slice(0, actionStart);
    for (const column of omitted) {
      headerRow[column] = '';
      itemValues[column] = '';
    }
    itemValues[currentNameColumn] = name;
    for (const [column, merge] of mergedColumns) {
      if (!itemValues[column]) itemValues[column] = merge.text;
    }
    const [parsed] = rowsToProductionUnits([headerRow, itemValues], 'Waiting', { statusFromNotes: false, nameColumn: currentNameColumn });
    const id = table.id + ':' + index;
    const inStock = firstHeader && original.cells.some(cell => cell.column === actionStart + 3 && cell.inStock);
    const item = {
      ...parsed,
      id,
      name,
      sourceOrder: index,
      model: parsed?.model || '',
      quantity: parsed?.quantity ?? 0,
      status: shipment?.startsWith('已发货') ? 'Shipped' : inStock ? 'InStock' : parsed?.status || 'Waiting',
      notes: note || ''
    };
    if (actionStart < table.columnCount) {
      const details = {};
      if (item.status === 'Shipped' && inStock) details.statusBeforeShipment = 'InStock';
      if (source === '自产') details.sourcing = 'InHouse';
      if (source === '外协采购') details.sourcing = 'Outsourced';
      if (install === '需外协安装') details.outsourcedInstallation = true;
      if (shipment?.includes('批次[')) {
        const parts=shipment.match(/批次\[([^\]]+)\]/)?.[1]?.split('，') || [];
        details.shipmentBatches=parts.map(part=>{
          const [date,count]=part.split('×');
          return {date,quantity:Number(count)};
        });
        validateBatches(item,details.shipmentBatches);
      }
      const date = shipment?.match(/\d{4}-\d{2}-\d{2}/)?.[0];
      if (item.status === 'Shipped' && isProductionShipmentDate(date)) details.shipmentDate = date;
      if (Object.keys(details).length) itemDetails[id] = details;
      if (actualSpec !== undefined) item.actualProductionSpec = actualSpec;
    }
    if (Object.hasOwn(actualSpecs, index)) item.actualProductionSpec = actualSpecs[index];
    items.push(item);
    return { ...row, itemId: id };
  });
  const omittedColumns = [...omitted].filter(column => column < actionStart);
  return {
    table: {
      ...table,
      columnCount: actionStart,
      rows: syntheticFooter ? rows.slice(0, -1) : rows,
      ...(omittedColumns.length ? { omittedColumns } : {})
    },
    items,
    itemDetails
  };
}
