const maxEntries = 2000;
const maxWorkbookBytes = 64 * 1024 * 1024;
const maxDocumentBytes = 16 * 1024 * 1024;

async function openZip(buffer) {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(buffer);
  if (Object.keys(zip.files).length > maxEntries) throw new Error('文件包含过多内容，请拆分后重试。');
  return zip;
}

function readZipEntry(file, maximum, collect) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    const stream = file.internalStream('uint8array');
    stream.on('data', chunk => {
      size += chunk.byteLength;
      if (size > maximum) {
        stream.pause();
        reject(new Error('文档解压后的内容过大，请拆分文件或下载原件查看。'));
        return;
      }
      if (collect) chunks.push(chunk);
    }).on('error', reject).on('end', () => {
      if (!collect) {
        resolve(size);
        return;
      }
      const decoder = new TextDecoder('utf-8');
      resolve(chunks.map(chunk => decoder.decode(chunk, { stream: true })).join('') + decoder.decode());
    }).resume();
  });
}

export async function readWordDocumentXml(buffer, maxBytes = maxDocumentBytes) {
  const zip = await openZip(buffer);
  const document = zip.file('word/document.xml');
  if (!document) throw new Error('找不到 Word 正文。');
  return readZipEntry(document, Math.min(maxBytes, maxDocumentBytes), true);
}

export async function checkSpreadsheetZip(buffer) {
  // XLS/CSV 不使用 ZIP。检测文件实际格式以涵盖名称或扩展名错误的工作簿。
  const header = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 4));
  if (header[0] !== 0x50 || header[1] !== 0x4b ||
      ![0x03, 0x05, 0x07].includes(header[2])) return;
  const zip = await openZip(buffer);
  let remaining = maxWorkbookBytes;
  for (const file of Object.values(zip.files)) {
    if (!file.dir) remaining -= await readZipEntry(file, remaining, false);
  }
}
