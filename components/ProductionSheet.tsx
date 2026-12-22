import React, { useEffect, useId, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { ProductionSourceTable, ProductionUnit } from '../types';

type Props = {
  table: ProductionSourceTable;
  items: ReadonlyMap<string, ProductionUnit>;
  actionHeaders: readonly string[];
  renderActions: (item: ProductionUnit) => React.ReactNode;
  renderSelection?: (item: ProductionUnit) => React.ReactNode;
  renderPreviewRow?: (rowIndex: number, item?: ProductionUnit) => React.ReactNode;
};

const cellClass = 'border border-slate-200 px-2 py-2 align-top dark:border-slate-700';
const selectionClass = cellClass + ' sticky left-0 z-10 w-12 min-w-[2.75rem] whitespace-nowrap bg-white text-center align-middle dark:bg-slate-900';
const scrollButtonClass = 'inline-flex min-h-9 items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-sm font-medium disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900';

export default function ProductionSheet({ table, items, actionHeaders, renderActions, renderPreviewRow, renderSelection }: Props) {
  const scrollRegionId = useId();
  const scrollRegion = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLTableElement>(null);
  const [scrollPosition, setScrollPosition] = useState({ left: 0, max: 0 });

  useEffect(() => {
    const region = scrollRegion.current;
    const tableElement = sheet.current;
    if (!region || !tableElement) return;

    const measure = () => {
      const max = Math.max(0, region.scrollWidth - region.clientWidth);
      const left = Math.max(0, Math.min(max, Math.round(region.scrollLeft)));
      setScrollPosition(previous => previous.left === left && previous.max === max ? previous : { left, max });
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(region);
    observer?.observe(tableElement);
    if (!observer) window.addEventListener('resize', measure);
    region.addEventListener('scroll', measure, { passive: true });
    return () => {
      region.removeEventListener('scroll', measure);
      observer?.disconnect();
      if (!observer) window.removeEventListener('resize', measure);
    };
  }, []);

  const moveHorizontally = (left: number) => {
    if (scrollRegion.current) scrollRegion.current.scrollLeft = left;
  };

  const omitted = new Set(table.omittedColumns || []);
  const occupiedUntil: number[] = [];
  const hasHeaderRow = table.rows.some(row => row.header);
  const renderActionHeaders = () => actionHeaders.map((label, index) => (
    <th key={label} className={cellClass + ' whitespace-nowrap bg-emerald-50 text-left font-semibold text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100' + (index === 0 ? ' border-l-2 border-l-emerald-400' : '')}>{label}</th>
  ));
  return (
    <div className="w-full min-w-0">
      {scrollPosition.max > 1 && (
        <div className="sticky top-0 z-20 flex items-center justify-end gap-2 bg-slate-100/95 px-2 py-1 dark:bg-slate-900/95">
          <button type="button" className={scrollButtonClass} onClick={() => moveHorizontally(0)}
            disabled={scrollPosition.left <= 1} aria-controls={scrollRegionId}>
            <ChevronLeft size={16} aria-hidden="true" />查看左侧
          </button>
          <input type="range" className="h-5 min-w-10 w-full max-w-xs cursor-ew-resize accent-emerald-700"
            aria-label="表格横向位置" aria-controls={scrollRegionId} min={0} max={scrollPosition.max}
            value={scrollPosition.left} onChange={event => moveHorizontally(event.currentTarget.valueAsNumber)} />
          <button type="button" className={scrollButtonClass} onClick={() => moveHorizontally(scrollPosition.max)}
            disabled={scrollPosition.left >= scrollPosition.max - 1} aria-controls={scrollRegionId}>
            查看右侧<ChevronRight size={16} aria-hidden="true" />
          </button>
        </div>
      )}
      <div ref={scrollRegion} id={scrollRegionId}
        className="max-w-full overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900"
        role="region" aria-label={table.title} tabIndex={0}>
        <table ref={sheet} className="w-full border-separate border-spacing-0 text-sm text-slate-800 dark:text-slate-100">
          <tbody>
            {!hasHeaderRow && (
              <tr>
                {renderSelection && <th scope="col" className={selectionClass}>选中</th>}
                <td colSpan={table.columnCount - omitted.size} className={cellClass} />
                {renderActionHeaders()}
              </tr>
            )}
            {table.rows.map((row, index) => {
              const item = row.itemId ? items.get(row.itemId) : undefined;
              const originalCells: React.ReactNode[] = [];
              const addEmptyCells = (start: number, end: number) => {
                for (let column = start; column < end; column += 1) {
                  if (!omitted.has(column) && (occupiedUntil[column] ?? 0) <= index) {
                    originalCells.push(<td key={column} className={cellClass} />);
                  }
                }
              };
              let column = 0;
              for (const cell of row.cells) {
                addEmptyCells(column, cell.column);
                const span = cell.colSpan || 1;
                column = cell.column + span;
                let visibleSpan = 0;
                for (let covered = cell.column; covered < column; covered += 1) {
                  if (omitted.has(covered)) continue;
                  visibleSpan += 1;
                  occupiedUntil[covered] = index + (cell.rowSpan || 1);
                }
                if (!visibleSpan) continue;
                const Tag = row.header ? 'th' : 'td';
                originalCells.push(
                  <Tag key={cell.column} colSpan={visibleSpan} rowSpan={cell.rowSpan}
                    className={cellClass + ' whitespace-pre-wrap text-left [overflow-wrap:anywhere]' +
                      (row.header || row.group ? ' bg-slate-100 font-semibold dark:bg-slate-800' : '') +
                      (cell.text.length > 24 ? ' min-w-32 max-w-96' : cell.text ? ' min-w-[3.5rem]' : '')}>
                    {cell.text}
                  </Tag>
                );
              }
              addEmptyCells(column, table.columnCount);
              return (
                <tr key={index}>
                  {renderSelection && (row.header
                    ? <th scope="col" className={selectionClass}>选中</th>
                    : <td className={selectionClass}>{item && renderSelection(item)}</td>)}
                  {originalCells}
                  {row.header ? renderActionHeaders() :
                    renderPreviewRow && !row.removed && !row.group ? renderPreviewRow(index, item) :
                    item ? renderActions(item) :
                    <td colSpan={actionHeaders.length} className={cellClass + ' border-l-2 border-l-emerald-400 bg-slate-50 dark:bg-slate-900'}>{row.removed || row.itemId ? '已移除（不计入生产）' : ''}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
