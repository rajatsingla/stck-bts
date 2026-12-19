/**
 * Opens a PDF or EPUB into the shared book shape:
 *   { kind, title, fingerprint, blocks, outline, sections, coverImage(), destroy() }
 */
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { readPdf } from './pdf/extract.js';
import { readEpub } from './epub/extract.js';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export const ACCEPT = '.pdf,.epub,application/pdf,application/epub+zip';

export function bookKind(file) {
  if (/\.epub$/i.test(file.name) || file.type === 'application/epub+zip') return 'epub';
  if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') return 'pdf';
  return null;
}

export async function openBook(file, onProgress) {
  if (bookKind(file) === 'epub') return readEpub(file, onProgress);
  // fontExtraProperties: font names, which readPdf reads bold and italic from
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), fontExtraProperties: true }).promise;
  const book = await readPdf(pdf, onProgress);
  return { ...book, coverImage: () => renderPage(pdf, 1), destroy: () => pdf.destroy() };
}

/** A page as a JPEG blob, for the story cover. */
async function renderPage(pdf, number, width = 1200) {
  const page = await pdf.getPage(number);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: width / base.width });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  await page.render({ canvas, viewport }).promise;
  page.cleanup();
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
}
