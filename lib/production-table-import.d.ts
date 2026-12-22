import type { ProductionItemDetails, ProjectProduction, ProductionSourceTable, ProductionUnit } from '../types';

export function readProductionTables(file: File): Promise<ProductionSourceTable[]>;

export function detectProductionHeaders(table: ProductionSourceTable): {
  index: number;
  nameColumn: number;
}[];

export function getProductionTableView(table: ProductionSourceTable): ProductionSourceTable;

export function getProductionDeviceItems(record: ProjectProduction): ProductionUnit[];

export function filterProductionSheetRows(
  table: ProductionSourceTable, itemIds: ReadonlySet<string>, options?: { keepSourceRows?: boolean }
): ProductionSourceTable;

export function prepareProductionTable(
  table: ProductionSourceTable,
  options?: {
    headerIndex?: number;
    nameColumn?: number;
    include?: Record<number, boolean>;
    actualSpecs?: Record<number, string>;
  }
): { table: ProductionSourceTable; items: ProductionUnit[]; itemDetails: Record<string, ProductionItemDetails> };
