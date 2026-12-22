import { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';
import { checkSpreadsheetZip, readWordDocumentXml } from '../lib/office-zip.js';

type Block = { text: string } | { rows: string[][] };
type PreviewPage = { name: string; blocks: Block[]; limited?: boolean };

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_ROWS = 200;
const MAX_COLUMNS = 40;
const MAX_PAGES = 30;
const MAX_TEXT = 16000;

async function readPreviewFile(url: string, signal: AbortSignal) {
  const response = await apiFetch(url, { signal, redirect: 'error' });
  if (!response.ok) throw new Error('文件不存在或当前账号无法读取。');
  if (Number(response.headers.get('Content-Length')) > MAX_BYTES) {
    await response.body?.cancel();
    throw new Error('文件较大，请下载原件查看。');
  }
  if (!response.body) throw new Error('文件内容无法读取。');

  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let bytesRead = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytesRead += value.byteLength;
      if (bytesRead > MAX_BYTES) {
        await reader.cancel();
        throw new Error('文件较大，请下载原件查看。');
      }
      chunks.push(new Uint8Array(value));
    }
  } finally {
    reader.releaseLock();
  }
  return new Blob(chunks).arrayBuffer();
}

async function previewWord(buffer: ArrayBuffer): Promise<PreviewPage[]> {
  const doc = new DOMParser().parseFromString(await readWordDocumentXml(buffer, MAX_BYTES), 'application/xml');
  const ns = doc.documentElement.namespaceURI;
  const body = doc.getElementsByTagNameNS(ns, 'body')[0];
  if (doc.getElementsByTagName('parsererror').length || !body) throw new Error('Word 正文无法读取。');

  const descendants = (element: Element, name: string) => Array.from(element.getElementsByTagNameNS(ns, name));
  const paragraphText = (paragraph: Element) => Array.from(paragraph.getElementsByTagNameNS(ns, '*'))
    .map(node => {
      if (node.localName === 't') return node.textContent || '';
      if (node.localName === 'tab') return '\t';
      return ['br', 'cr'].includes(node.localName) ? '\n' : '';
    })
    .join('');
  const blocks: Block[] = [];
  let limited = false;
  let remainingCells = MAX_ROWS * MAX_COLUMNS;
  const pending = Array.from(body.children).reverse();
  while (pending.length) {
    const node = pending.pop()!;
    if (node.namespaceURI === ns && ['sdt', 'sdtContent', 'customXml', 'ins'].includes(node.localName)) {
      for (let child = node.lastElementChild; child; child = child.previousElementSibling) pending.push(child);
      continue;
    }
    if (node.namespaceURI !== ns || !['p', 'tbl'].includes(node.localName)) continue;
    if (blocks.length >= MAX_ROWS || remainingCells <= 0) {
      limited = true;
      break;
    }
    if (node.localName === 'p') {
      const text = paragraphText(node);
      if (text) blocks.push({ text: text.slice(0, MAX_TEXT) });
      limited ||= text.length > MAX_TEXT;
    } else {
      const rows = Array.from(node.children).filter(row => row.namespaceURI === ns && row.localName === 'tr');
      limited ||= rows.length > MAX_ROWS;
      const table: string[][] = [];
      for (const row of rows.slice(0, MAX_ROWS)) {
        const cells = Array.from(row.children).filter(cell => cell.namespaceURI === ns && cell.localName === 'tc');
        const count = Math.min(cells.length, MAX_COLUMNS, remainingCells);
        limited ||= count < cells.length;
        if (!count) break;
        remainingCells -= count;
        table.push(cells.slice(0, count).map(cell => {
          const text = descendants(cell, 'p').map(paragraphText).join('\n');
          limited ||= text.length > MAX_TEXT;
          return text.slice(0, MAX_TEXT);
        }));
      }
      if (table.length) blocks.push({ rows: table });
    }
  }
  return [{ name: '正文', blocks, limited }];
}

async function previewSpreadsheet(buffer: ArrayBuffer): Promise<PreviewPage[]> {
  await checkSpreadsheetZip(buffer);
  const { read, utils } = await import('xlsx');
  const workbook = read(buffer, { type: 'array', sheetRows: MAX_ROWS + 1, cellHTML: false, cellFormula: false });
  const names = workbook.SheetNames.filter((_, index) => !workbook.Workbook?.Sheets?.[index]?.Hidden);
  return names.slice(0, MAX_PAGES).map(name => {
    const sheet = workbook.Sheets[name];
    if (!sheet?.['!ref']) return { name, blocks: [] };
    const range = utils.decode_range(sheet['!ref']);
    const limited = names.length > MAX_PAGES || Boolean(sheet['!fullref'] && sheet['!fullref'] !== sheet['!ref']) ||
      range.e.r - range.s.r >= MAX_ROWS || range.e.c - range.s.c >= MAX_COLUMNS;
    range.e.r = Math.min(range.e.r, range.s.r + MAX_ROWS - 1);
    range.e.c = Math.min(range.e.c, range.s.c + MAX_COLUMNS - 1);
    const rows = utils.sheet_to_json<string[]>(sheet, { header: 1, raw: false, range, defval: '' });
    return { name, blocks: [{ rows }], limited };
  });
}

export default function ArchiveOfficePreview({ url, fileType }: { url: string; fileType: string }) {
  const [pages, setPages] = useState<PreviewPage[] | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const buffer = await readPreviewFile(url, controller.signal);
        const next = fileType === 'DOCX' ? await previewWord(buffer) : await previewSpreadsheet(buffer);
        if (!controller.signal.aborted) setPages(next);
      } catch (failure) {
        if (!controller.signal.aborted) {
          setError(failure instanceof Error ? failure.message : '文件内容无法读取。');
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [url, fileType]);

  const page = pages?.[activeIndex];
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl bg-white text-sm text-slate-800 dark:bg-slate-900 dark:text-slate-200">
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-4 py-3 text-xs dark:border-slate-700">
        {fileType === 'DOCX' ? 'Word 正文和表格预览，完整排版请查看原件。' : '工作表内容预览，完整格式请查看原件。'}
        {pages && pages.length > 1 && (
          <label className="flex items-center gap-2">
            工作表
            <select value={activeIndex} onChange={event => setActiveIndex(Number(event.target.value))} className="max-w-48 rounded-md border border-slate-300 bg-transparent px-2 py-1 dark:border-slate-600">
              {pages.map(({ name }, index) => <option key={name} value={index}>{name}</option>)}
            </select>
          </label>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-4">
        {error ? <p role="alert">{error} 可使用右上角的「下载原件」。</p> : !pages ? (
          <p role="status">正在读取文件…</p>
        ) : !page?.blocks.length ? <p>文件没有可显示的正文或表格，请下载原件查看。</p> : (
          <div className="space-y-3">
            {page.limited && <p className="text-amber-700 dark:text-amber-300">当前仅显示部分内容，完整内容请下载查看。</p>}
            {page.blocks.map((block, index) => 'text' in block ? (
              <p key={index} className="whitespace-pre-wrap break-words leading-7">{block.text}</p>
            ) : (
              <table key={index} className="min-w-full border-collapse text-left">
                <tbody>{block.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>{row.map((cell, colIndex) => (
                    <td key={colIndex} className="min-w-20 whitespace-pre-wrap border border-slate-200 px-2 py-1 align-top dark:border-slate-700">{cell}</td>
                  ))}</tr>
                ))}</tbody>
              </table>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
