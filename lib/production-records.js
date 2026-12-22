export const MAX_PRODUCTION_RECORD_BYTES = 8 * 1024 * 1024;

export function normalizeProductionRecord(record) {
  const stableId = record?.id || record?.projectId;
  if (typeof stableId !== 'string' || !stableId.trim()) {
    throw new Error('Production record requires a stable id');
  }

  return {
    ...record,
    id: stableId
  };
}

export function getProductionWriteRequest(existingRecords, nextRecord) {
  const existing = existingRecords.some(record =>
    record?.id === nextRecord.id ||
    (
      typeof record?.projectId === 'string' &&
      record.projectId === nextRecord.projectId
    )
  );

  return existing
    ? { method: 'PUT', id: nextRecord.id }
    : { method: 'POST', id: undefined };
}

const isValidSourceOrder = value =>
  Number.isSafeInteger(value) && value >= 0;

export function sortProductionUnitsBySourceOrder(items) {
  return items
    .map((item, index) => ({
      item,
      index,
      order: isValidSourceOrder(item?.sourceOrder) ? item.sourceOrder : index
    }))
    .sort((left, right) =>
      left.order - right.order ||
      left.index - right.index
    )
    .map(entry => entry.item);
}

export function appendProductionUnitsInSourceOrder(existingItems, newItems) {
  const normalizedExisting = existingItems.map((item, index) => ({
    ...item,
    sourceOrder: isValidSourceOrder(item?.sourceOrder)
      ? item.sourceOrder
      : index
  }));
  const nextSourceOrder = normalizedExisting.reduce(
    (maximum, item) => Math.max(maximum, item.sourceOrder),
    -1
  ) + 1;

  return [
    ...normalizedExisting,
    ...newItems.map((item, index) => ({
      ...item,
      sourceOrder: nextSourceOrder + index,
      actualProductionSpec:
        typeof item.actualProductionSpec === 'string'
          ? item.actualProductionSpec
          : item.model || ''
    }))
  ];
}

export function changeProductionShipment(record, itemId, shipped, date) {
  const item = record.items.find(entry => entry.id === itemId);
  if (!item) return record;
  const details = record.itemDetails?.[itemId] || {};
  const nextDetails = { ...details };
  if (!shipped) delete nextDetails.shipmentBatches;
  const status = shipped ? 'Shipped' :
    item.status === 'Shipped' ? details.statusBeforeShipment || 'Waiting' : item.status;
  if (shipped) {
    if (!isProductionShipmentDate(date)) throw new Error('请选择有效的发货日期。');
    nextDetails.shipmentDate = date;
    if (item.status !== 'Shipped') nextDetails.statusBeforeShipment = item.status;
  } else {
    delete nextDetails.shipmentDate;
    delete nextDetails.statusBeforeShipment;
  }
  return {
    ...record,
    items: record.items.map(entry => entry.id === itemId ? { ...entry, status } : entry),
    itemDetails: { ...record.itemDetails, [itemId]: nextDetails }
  };
}

export function isProductionShipmentDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// 旧数据按整行发货解释。部分发货保留余量原生产状态，避免把整行误报为已发齐。
export function shippedQuantity(item, details) {
  if (item.status === 'Shipped') return item.quantity || 0;
  return details?.shipmentBatches?.reduce((n,b) => n+b.quantity,0) || 0;
}

export function productionTotals(record, items = record.items) {
  const counts = { Waiting:0, InStock:0, Shipped:0 };
  for (const item of items) {
    const sent = shippedQuantity(item,record.itemDetails?.[item.id]);
    counts.Shipped += sent;
    if (item.status !== 'Shipped') counts[item.status] += (item.quantity||0)-sent;
  }
  return counts;
}

export function validateBatches(item, batches) {
  if (!Array.isArray(batches) || !batches.length || !Number.isSafeInteger(item.quantity) ||
      batches.some(b => !Number.isSafeInteger(b?.quantity) || b.quantity<=0 || !isProductionShipmentDate(b.date)))
    throw new Error('请核对发货日期及数量，分批发货使用正整数。');
  const total = batches.reduce((n,b)=>n+b.quantity,0);
  if (total > item.quantity || (total === item.quantity) !== (item.status === 'Shipped'))
    throw new Error('发货数量和清单状态不一致，请核对剩余数量。');
}

export function registerShipment(record,id,date,quantity) {
  const item=record.items.find(i=>i.id===id);
  if (!item) throw new Error('设备不存在，请刷新清单。');
  const details=record.itemDetails?.[id] || {};
  const batches=details.shipmentBatches || [];
  if (item.status==='Shipped') {
    if (batches.length>1) throw new Error('已分批发齐，请单独核对，勿重复发货。');
    return changeProductionShipment(record,id,true,date);
  }
  const remaining = item.quantity - shippedQuantity(item,details);
  if (!batches.length && (quantity===undefined || quantity===remaining))
    return changeProductionShipment(record,id,true,date);
  const append = [...batches,{quantity:quantity ?? remaining,date}];
  const complete = (quantity ?? remaining)===remaining;
  validateBatches({...item,status:complete?'Shipped':item.status},append);
  const next = complete ? changeProductionShipment(record,id,true,date) : record;
  return {...next,itemDetails:{...next.itemDetails,[id]:{...next.itemDetails?.[id],shipmentBatches:append}}};
}
