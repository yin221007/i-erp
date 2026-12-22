import type { ProjectProduction } from '../types';

export const MAX_PRODUCTION_RECORD_BYTES: number;

export function normalizeProductionRecord(
  record: Omit<ProjectProduction, 'id'> & { id?: string }
): ProjectProduction;

export function getProductionWriteRequest(
  existingRecords: ProjectProduction[],
  nextRecord: ProjectProduction
): { method: 'POST' | 'PUT'; id?: string };

export function sortProductionUnitsBySourceOrder(
  items: ProjectProduction['items']
): ProjectProduction['items'];

export function appendProductionUnitsInSourceOrder(
  existingItems: ProjectProduction['items'],
  newItems: ProjectProduction['items']
): ProjectProduction['items'];

export function changeProductionShipment(
  record: ProjectProduction,
  itemId: string,
  shipped: boolean,
  date?: string
): ProjectProduction;

export function isProductionShipmentDate(value: unknown): value is string;

import type { ProductionUnit, ProductionItemDetails, ProductionStatus } from '../types';
export function shippedQuantity(item: ProductionUnit, details?: ProductionItemDetails): number;
export function productionTotals(record: ProjectProduction, items?: ProductionUnit[]): Record<ProductionStatus, number>;
export function registerShipment(record: ProjectProduction, id:string, date:string, quantity?:number): ProjectProduction;
export function validateBatches(item:ProductionUnit,batches:ProductionItemDetails['shipmentBatches']):void;
