import type { ProductionSourceTable, ProjectProduction, ProductionUnit } from '../types';

export const productionActionHeaders = ['生产备注', '设备来源', '外协安装', '发货状态'] as const;
export const productionSourcingLabels = { InHouse: '自产', Outsourced: '外协采购' } as const;
export const productionStatusLabels = { Waiting: '待生产', InStock: '已生产 / 已入库', Shipped: '已发货' } as const;

export function legacyProductionTable(items: ProductionUnit[]): ProductionSourceTable {
  const headers = ['编号', '设备名称', '清单规格 / 型号', '实际生产规格', '数量', '生产进度', '批次日期'];
  const cells = (values: string[]) => values.map((text, column) => ({ text, column }));
  return {
    id: 'legacy',
    title: '既有设备',
    fileName: '',
    columnCount: headers.length,
    rows: [
      { header: true, cells: cells(headers) },
      ...items.map(item => ({
        itemId: item.id,
        cells: cells([
          item.serialNumber || '', item.name, item.model || '',
          item.actualProductionSpec ?? item.model ?? '', String(item.quantity),
          productionStatusLabels[item.status], item.batchDate || ''
        ])
      }))
    ]
  };
}

export function buildProductionWorkbook(
  record: ProjectProduction, tables: ProductionSourceTable[], utils: typeof import('xlsx')['utils']
) {
  const workbook = utils.book_new();
  const items = new Map(record.items.map(item => [item.id, item]));
  for (const table of tables) {
    const needsHeader = !table.rows.some(row => row.header);
    const origin = table.origin || { r: 0, c: 0 };
    const actionHeaders = table.id === 'legacy' ? productionActionHeaders : [...productionActionHeaders, '实际生产规格'];
    const rows = table.rows.map(row => {
      const values = Array<string>(table.columnCount).fill('');
      for (const cell of row.cells) values[cell.column] = cell.text;
      if (row.header) return [...values, ...actionHeaders];
      const item = row.itemId && items.get(row.itemId);
      if (!item) return row.itemId || row.removed ? [...values, '', '', '', '已移除'] : values;
      const details = record.itemDetails?.[item.id];
      return [
        ...values,
        item.notes || '',
        details?.sourcing ? productionSourcingLabels[details.sourcing] : '待确认',
        details?.outsourcedInstallation ? '需外协安装' : '',
        details?.shipmentBatches?.length ?
          (item.status==='Shipped' ? '已发货 · '+details.shipmentDate : '部分发货') +
          ' · 批次[' + details.shipmentBatches.map(b=>b.date+'×'+b.quantity).join('，') + ']' :
        item.status === 'Shipped' ? ['已发货', details?.shipmentDate].filter(Boolean).join(' · ') : '未发货',
        ...(table.id === 'legacy' ? [] : [item.actualProductionSpec ?? item.model ?? ''])
      ];
    });
    // 无表头原表的附加栏目标题放在末尾，原公式引用的行号保持有效。
    if (needsHeader) rows.push([...Array<string>(table.columnCount).fill(''), ...actionHeaders]);
    const sheet = utils.sheet_add_aoa({}, rows, { origin });
    const range = utils.decode_range(sheet['!ref']!);
    sheet['!ref'] = utils.encode_range({ s: origin, e: range.e });
    table.rows.forEach((row, index) => {
      // 发货栏批注保存入库进度，撤销发货或重新导入时可恢复原状态。
      const item = row.itemId && items.get(row.itemId);
      if (item && (item.status === 'InStock' || record.itemDetails?.[item.id]?.statusBeforeShipment === 'InStock')) {
        const address = utils.encode_cell({ r: origin.r + index, c: origin.c + table.columnCount + 3 });
        sheet[address].c = [{ a: 'iERP', t: '生产进度：已入库' }];
      }
      for (const cell of row.cells) {
        if (cell.excel) sheet[utils.encode_cell({ r: origin.r + index, c: origin.c + cell.column })] = { ...cell.excel };
      }
      if (row.header && row.nameColumn !== undefined) {
        const address = utils.encode_cell({ r: origin.r + index, c: origin.c + row.nameColumn });
        if (sheet[address]) sheet[address].c = [{ a: 'iERP', t: '设备名称列' }];
      }
    });
    sheet['!merges'] = table.rows.flatMap((row, index) => row.cells.flatMap(cell => {
      if ((cell.colSpan || 1) < 2 && (cell.rowSpan || 1) < 2) return [];
      const startRow = origin.r + index;
      return [{
        s: { r: startRow, c: origin.c + cell.column },
        e: { r: startRow + (cell.rowSpan || 1) - 1, c: origin.c + cell.column + (cell.colSpan || 1) - 1 }
      }];
    }));
    if (table.omittedColumns?.length) {
      const markerRow = Math.max(0, table.rows.findIndex(row => row.header));
      const columns = Array.from({ length: origin.c + table.columnCount }, () => ({}));
      for (const column of table.omittedColumns) {
        const position = origin.c + column;
        columns[position] = { hidden: true };
        const address = utils.encode_cell({ r: origin.r + markerRow, c: position });
        const cell = sheet[address] || { v: '', t: 's' };
        cell.c = [...(cell.c || []), { a: 'iERP', t: '已略过技术参数列' }];
        sheet[address] = cell;
      }
      // 保留原坐标，避免规格、数量、金额等保留列中的公式因移列而断开引用。
      sheet['!cols'] = columns;
    }
    const title = table.title.replace(/[\\/?*\[\]:]/g, ' ').trim().slice(0, 31) || '清单';
    utils.book_append_sheet(workbook, sheet, title, true);
  }
  return workbook;
}

export async function exportProductionWorkbook(record: ProjectProduction, tables: ProductionSourceTable[]) {
  const { utils, writeFileXLSX } = await import('xlsx');
  const workbook = buildProductionWorkbook(record, tables, utils);
  writeFileXLSX(workbook, record.projectName + '_生产清单.xlsx');
}
