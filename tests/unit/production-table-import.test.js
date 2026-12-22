import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import JSZip from 'jszip';
import { read, utils, write } from 'xlsx';
import { filterProductionSheetRows, getProductionDeviceItems, getProductionTableView, prepareProductionTable, readProductionTables, spreadsheetTable } from '../../lib/production-table-import.js';
import { changeProductionShipment, registerShipment } from '../../lib/production-records.js';
import { readWordDocumentXml } from '../../lib/office-zip.js';

test('Word 正文按 UTF-8 字节限制读取，保留中文表格', async () => {
  const xml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>设备名称</w:t></w:r></w:p></w:tc></w:tr>' +
    '<w:tr><w:tc><w:p><w:r><w:t>蒸饭柜</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>';
  const zip = new JSZip();
  zip.file('word/document.xml', xml);
  const buffer = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
  const byteLength = new TextEncoder().encode(xml).length;
  assert.equal(await readWordDocumentXml(buffer, byteLength), xml);
  await assert.rejects(readWordDocumentXml(buffer, byteLength - 1), /解压后的内容过大/);
});

const values = [
  ['项目设备供货清单'],
  ['房间', '编号', '品名', '品牌', '型号', '技术参数', '数量', '备注'],
  ['热加工区'],
  ['主厨房', 7, '蒸饭柜', '品牌甲', 'ZX-24', '380 V\n24 kW', 2, '核对门宽'],
  ['', '003', '工作台', '品牌乙', '', '304 不锈钢', 1, '待确认'],
  ['合计', '', '', '', '', '', 3]
];

function createWorkbook(bookType) {
  const book = utils.book_new();
  const sheet = utils.aoa_to_sheet(values);
  sheet.B4.z = '000';
  sheet['!merges'] = ['A1:H1', 'A3:H3', 'A4:A5'].map(utils.decode_range);
  utils.book_append_sheet(book, sheet, '供货清单');
  utils.book_append_sheet(book, utils.aoa_to_sheet([['附件说明']]), '备注页');
  return write(book, { type: 'buffer', bookType });
}

for (const type of ['xlsx', 'xls']) {
  test('读取 ' + type + ' 原表结构、文本和工作表顺序', async () => {
    const file = new File([createWorkbook(type)], '设备.' + type);
    const tables = await readProductionTables(file);
    assert.deepEqual(tables.map(table => table.title), ['供货清单', '备注页']);
    const [source] = tables;
    const { table, items } = prepareProductionTable(source);
    assert.deepEqual(table.omittedColumns, [5]);
    assert.deepEqual(table.rows.map(row => row.cells),
      source.rows.map(row => row.cells.filter(cell => cell.column !== 5 || (cell.colSpan || 1) > 1)));
    assert.equal(table.rows[0].cells[0].colSpan, 8);
    assert.equal(table.rows[2].cells[0].text, '热加工区');
    assert.equal(table.rows[3].cells[0].rowSpan, 2);
    assert.equal(table.rows[3].cells.find(cell => cell.column === 5), undefined);
    assert.equal(table.rows[3].cells.find(cell => cell.column === 4).text, 'ZX-24');
    assert.deepEqual(items.map(item => item.serialNumber), ['007', '003']);
    assert.deepEqual(items.map(item => item.name), ['蒸饭柜', '工作台']);
    assert.equal(table.rows[3].itemId, items[0].id);
    assert.equal(table.rows[4].itemId, items[1].id);
    assert.equal(table.rows[5].itemId, undefined);
    assert.equal(items[0].notes, '');
  });
}

test('预览能纠正识别和修改实际规格，保留原表单元格', () => {
  const workbook = read(createWorkbook('xlsx'));
  const source = { ...spreadsheetTable(workbook.Sheets.供货清单, '供货清单', utils), id: 'test' };
  const result = prepareProductionTable(source, {
    include: { 3: false }, actualSpecs: { 4: '1000×600×800' }
  });
  assert.equal(result.table.rows[3].itemId, undefined);
  assert.equal(result.table.rows[3].cells[2].text, '蒸饭柜');
  assert.equal(result.items[0].actualProductionSpec, '1000×600×800');
});

test('发货、补录日期以及取消发货保留已有生产状态和附加字段', () => {
  const record = {
    items: [{ id: '1', name: '工作台', status: 'InStock', batchDate: '2026-10-01' }],
    itemDetails: { '1': { sourcing: 'Outsourced', outsourcedInstallation: true } }
  };
  const first = changeProductionShipment(record, '1', true, '2026-11-06');
  assert.equal(first.items[0].status, 'Shipped');
  assert.equal(first.itemDetails['1'].shipmentDate, '2026-11-06');
  assert.equal(first.items[0].batchDate, '2026-10-01');
  assert.equal(record.items[0].status, 'InStock');
  const corrected = changeProductionShipment(first, '1', true, '2026-11-07');
  assert.equal(corrected.itemDetails['1'].shipmentDate, '2026-11-07');
  const reverted = changeProductionShipment(corrected, '1', false);
  assert.deepEqual(reverted, record);
  assert.throws(() => changeProductionShipment(record, '1', true, '2026-02-30'), /有效的发货日期/);
});

test('原表和生产标记经过实际 XLSX 写入与读取后仍能继续使用', async () => {
  const source = await readFile(new URL('../../lib/production-sheet-export.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
  const { buildProductionWorkbook } = await import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64'));
  const sheet = utils.sheet_add_aoa({}, [
    ['设备名称', '型号', '数量', '小计'], ['工作台', 'A', 1, 50], ['', 'B', 2, 100],
    ['保温柜', 'C', 0], ['烟罩', 'D', '']
  ], { origin: 'B3' });
  sheet['!ref'] = 'B3:E7';
  sheet['!merges'] = [utils.decode_range('B4:B5')];
  sheet.E5 = { t: 'n', v: 100, f: 'D5*50', z: '0.00' };
  const original = prepareProductionTable({ ...spreadsheetTable(sheet, '备餐间', utils), id: 't' });
  assert.deepEqual(original.items.map(item => [item.name, item.quantity]), [['工作台', 1], ['工作台', 2], ['保温柜', 0], ['烟罩', 0]]);
  const [first, second, third] = original.items;
  const details = { sourcing: 'Outsourced', outsourcedInstallation: true, shipmentDate: '2026-11-27', statusBeforeShipment: 'InStock' };
  const record = { items: [{ ...first, status: 'Shipped', actualProductionSpec: '650-定制', notes: '靠墙' },
    { ...second, status: 'InStock' }, third], itemDetails: { [first.id]: details } };
  const book = buildProductionWorkbook(record, [original.table], utils);
  const buffer = write(book, { type: 'buffer', bookType: 'xlsx' });
  const exported = read(buffer, { cellNF: true }).Sheets.备餐间;
  assert.equal(exported.D5.t, 'n');
  assert.equal(exported.E5.f, 'D5*50');
  assert.equal(exported.E5.z, '0.00');
  assert.equal(exported['!ref'], 'B3:J7');
  const [table] = await readProductionTables(new File([buffer], '复核.xlsx'));
  const result = prepareProductionTable(table);
  assert.equal(result.table.columnCount, original.table.columnCount);
  assert.equal(result.table.rows.length, 5);
  assert.equal(result.table.rows.at(-1).removed, true);
  assert.deepEqual(result.items.map(item => item.status), ['Shipped', 'InStock', 'Waiting']);
  assert.equal(result.items[0].actualProductionSpec, '650-定制');
  assert.equal(result.items[0].notes, '靠墙');
  assert.deepEqual(result.itemDetails[result.items[0].id], details);

  const partial = registerShipment(record, second.id, '2026-12-20', 1);
  for (const current of [partial, registerShipment(partial,second.id,'2026-12-21',1)]) {
    const bytes = write(buildProductionWorkbook(current,[original.table],utils), { type:'buffer', bookType:'xlsx' });
    const [sheet] = await readProductionTables(new File([bytes], '分批复核.xlsx'));
    const restored = prepareProductionTable(sheet);
    const item = restored.items[1];
    assert.equal(item.status, current.items[1].status);
    assert.deepEqual(restored.itemDetails[item.id].shipmentBatches, current.itemDetails[second.id].shipmentBatches);
  }
  const raw = utils.aoa_to_sheet([['工作台', 5]]);
  raw.B1 = { t: 'n', v: 5, f: '2+3' };
  const noHeader = prepareProductionTable({ ...spreadsheetTable(raw, '明细', utils), id: 'manual' }, { include: { 0: true } });
  const headerlessBook = buildProductionWorkbook({ items: noHeader.items }, [noHeader.table], utils);
  assert.equal(headerlessBook.Sheets.明细.B1.f, '2+3');
  const headerless = prepareProductionTable({ ...spreadsheetTable(headerlessBook.Sheets.明细, '明细', utils), id: 'again' });
  assert.equal(headerless.table.rows.length, 1);
  assert.equal(headerless.items[0].name, '工作台');

  const parameters = utils.aoa_to_sheet([
    ['设备名称', '技术参数', '数量', '小计'], ['残渣台', '材质说明', 2, 50]
  ]);
  parameters.D2 = { t: 'n', v: 50, f: 'C2*25' };
  const parameterDraft = prepareProductionTable({ ...spreadsheetTable(parameters, '参数', utils), id: 'p' });
  const parameterBook = buildProductionWorkbook({ items: parameterDraft.items }, [parameterDraft.table], utils);
  const parameterBytes = write(parameterBook, { type: 'buffer', bookType: 'xlsx' });
  const parameterSheet = read(parameterBytes, { cellStyles: true }).Sheets.参数;
  assert.equal(parameterSheet['!cols'][1].hidden, true);
  assert.equal(parameterSheet.D2.f, 'C2*25');
  assert.equal(parameterSheet.B2.v, '');
  const [parameterTable] = await readProductionTables(new File([parameterBytes], '参数.xlsx'));
  assert.deepEqual(prepareProductionTable(parameterTable).table.omittedColumns, [1]);

  const custom = utils.aoa_to_sheet([['区域', '车间叫法'], ['主厨房', '油烟罩']]);
  const mapped = prepareProductionTable({ ...spreadsheetTable(custom, '配套', utils), id: 'custom' },
    { headerIndex: 0, nameColumn: 1 });
  const customBook = buildProductionWorkbook({ items: mapped.items }, [mapped.table], utils);
  const [customTable] = await readProductionTables(new File([write(customBook, { type: 'buffer', bookType: 'xlsx' })], '映射.xlsx'));
  assert.equal(prepareProductionTable(customTable).items[0].name, '油烟罩');
});

test('房间标题保留在原位，预览和历史设备统计都排除误识别条目', () => {
  const sheet = utils.aoa_to_sheet([
    ['序号', '设备名称', '参考尺寸', '数量', '技术参数', '型号'],
    ['一、', '粗加工间', '', '', '', '·'],
    ['a1', '残渣台', '1400*760*800', 1, '不应导入的材质说明', '定制'],
    ['二、', '水果冷菜间', '', '', '', '.'],
    ['b7', '上翻柜', '1200*500*1800', 0, '不应导入的技术说明', '定制'],
    ['c1', '冷藏库', '', 2, '', ''],
    ['4.', '蒸饭柜']
  ]);
  const table = { ...spreadsheetTable(sheet, '设备', utils), id: 't' };
  const result = prepareProductionTable(table, { include: { 1: true, 3: true } });
  assert.deepEqual(result.items.map(item => [item.name, item.quantity]), [['残渣台', 1], ['上翻柜', 0], ['冷藏库', 2], ['蒸饭柜', 0]]);
  assert.deepEqual(result.table.rows.flatMap(row => row.group ? [row.cells.find(cell => cell.column === 1).text] : []), ['粗加工间', '水果冷菜间']);
  assert.deepEqual(result.table.omittedColumns, [4]);
  assert.equal(result.table.rows[2].cells.find(cell => cell.column === 2).text, '1400*760*800');
  assert.doesNotMatch(JSON.stringify(result), /不应导入/);

  const oldTable = { ...table, rows: table.rows.map((row, index) => ({
    ...row, ...(index ? { itemId: 't:' + index } : { header: true })
  })) };
  const view = getProductionTableView(oldTable);
  assert.equal(view.rows[1].itemId, undefined);
  assert.equal(view.rows[3].itemId, undefined);
  assert.equal(oldTable.rows[1].itemId, 't:1');
  assert.deepEqual(getProductionDeviceItems({
    sourceTables: [oldTable], items: oldTable.rows.slice(1).map(row => ({ id: row.itemId }))
  }).map(item => item.id), ['t:2', 't:4', 't:5', 't:6']);

  const filtered = filterProductionSheetRows(view, new Set(['t:4']));
  assert.deepEqual(filtered.rows.map(row => row.cells.find(cell => cell.column === 1).text), [
    '设备名称', '水果冷菜间', '上翻柜'
  ]);
  assert.equal(filterProductionSheetRows(view, new Set()).rows.length, 0);
});

test('只筛中纵向合并单元格的第二行时，保留设备名称和房间', () => {
  const sheet = utils.aoa_to_sheet([
    ['房间', '设备名称', '型号', '数量'],
    ['热加工间', '炒灶', 'A', 1],
    ['', '', 'B', 2]
  ]);
  sheet['!merges'] = ['A2:A3', 'B2:B3'].map(utils.decode_range);
  const result = prepareProductionTable({ ...spreadsheetTable(sheet, '厨房', utils), id: 'merged' });
  assert.equal(result.items.length, 2);
  const filtered = filterProductionSheetRows(result.table, new Set([result.items[1].id]));
  assert.deepEqual(filtered.rows[1].cells.map(cell => [cell.text, cell.rowSpan]), [
    ['热加工间', 1], ['炒灶', 1], ['B', 1], ['2', 1]
  ]);
});

test('删除设备后仅在显示时去掉对应行，并把合并房间名保留给剩余设备', () => {
  const source = utils.aoa_to_sheet([
    ['房间', '设备名称', '数量'],
    ['主厨房', '工作台', 1],
    ['', '冷柜', 2],
    ['合计', '', 3]
  ]);
  source['!merges'] = [utils.decode_range('A2:A3')];
  const { table, items } = prepareProductionTable({ ...spreadsheetTable(source, '厨房', utils), id: 'delete' });
  assert.equal(items.length, 2);
  const view = filterProductionSheetRows(table, new Set([items[1].id]), { keepSourceRows: true });
  assert.deepEqual(view.rows.map(row => row.cells.map(cell => cell.text)), [
    ['房间', '设备名称', '数量'], ['主厨房', '冷柜', '2'], ['合计', '', '3']
  ]);
  assert.equal(view.rows[1].cells[0].rowSpan, 1);
  assert.equal(table.rows[1].cells[1].text, '工作台');
});
