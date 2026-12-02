import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import { badRequest } from './errors.js';

// PDF work of the investor data room (decision 0018), with pdf-lib (pure JavaScript, no browser):
//   - read an uploaded PDF (refusing broken or password-protected files) and count its pages;
//   - turn an uploaded picture (PNG, JPG) into a one-page PDF, so every file is a PDF;
//   - stamp the watermark into every page of the copy an investor is sent.

const A4_WIDTH = 595;

/** "%PDF-" at the start of the file. */
export const isPdf = (buffer) => buffer.subarray(0, 5).toString('latin1') === '%PDF-';

const isPng = (buffer) =>
  buffer.length > 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
const isJpg = (buffer) => buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8;

async function loadPdf(buffer) {
  try {
    return await PDFDocument.load(buffer, { updateMetadata: false });
  } catch (error) {
    if (/encrypt/i.test(String(error?.message))) {
      throw badRequest('This PDF has a password. Save it without a password and upload again.');
    }
    throw badRequest('This PDF could not be read. Save it again as a PDF and upload it.');
  }
}

/**
 * An uploaded file as a PDF ready to store: a PDF stays as it is, a PNG or JPG becomes one page.
 * @param {Buffer} buffer
 * @returns {Promise<{ pdf: Buffer, pageCount: number }>}
 */
export async function toStoredPdf(buffer) {
  if (isPdf(buffer)) {
    const doc = await loadPdf(buffer);
    const pageCount = doc.getPageCount();
    if (pageCount === 0) throw badRequest('This PDF has no pages.');
    return { pdf: buffer, pageCount };
  }
  if (isPng(buffer) || isJpg(buffer)) {
    const doc = await PDFDocument.create();
    let image;
    try {
      image = isPng(buffer) ? await doc.embedPng(buffer) : await doc.embedJpg(buffer);
    } catch {
      throw badRequest('This picture could not be read. Save it again as PNG or JPG.');
    }
    const scale = A4_WIDTH / image.width;
    const height = Math.max(1, Math.round(image.height * scale));
    const page = doc.addPage([A4_WIDTH, height]);
    page.drawImage(image, { x: 0, y: 0, width: A4_WIDTH, height });
    return { pdf: Buffer.from(await doc.save()), pageCount: 1 };
  }
  throw badRequest('Upload a PDF, PNG or JPG file. Save an Excel or Word file as PDF first.');
}

/** The standard PDF font knows only Western letters: anything else becomes "?". */
const printable = (text) =>
  String(text ?? '')
    .replace(/[^\x20-\x7e]/g, '?')
    .trim();

/**
 * A copy of the PDF with the watermark on every page: a diagonal repeated line and a footer.
 * @param {Buffer} buffer  The stored PDF
 * @param {{ label: string, lines: string[] }} mark
 *        label: the short diagonal text; lines: the footer (who, when)
 * @returns {Promise<Buffer>}
 */
export async function stampWatermark(buffer, { label, lines }) {
  const doc = await loadPdf(buffer);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const diagonal = printable(label);
  const footer = lines.map(printable).filter(Boolean).join('  |  ');
  const grey = rgb(0.45, 0.45, 0.45);

  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    const size = Math.max(10, Math.min(width, height) / 32);
    const textWidth = bold.widthOfTextAtSize(diagonal, size);
    const stepX = textWidth + size * 6;
    const stepY = size * 9;
    for (let y = -height; y < height * 1.5; y += stepY) {
      for (let x = -width; x < width * 1.5; x += stepX) {
        page.drawText(diagonal, {
          x,
          y,
          size,
          font: bold,
          color: grey,
          opacity: 0.13,
          rotate: degrees(30),
        });
      }
    }
    if (footer) {
      const footerSize = Math.max(6, Math.min(8, width / 80));
      page.drawText(footer, {
        x: 12,
        y: 8,
        size: footerSize,
        font,
        color: grey,
        opacity: 0.75,
        maxWidth: width - 24,
      });
    }
  }
  doc.setProducer('Data room');
  doc.setCreator('Data room');
  return Buffer.from(await doc.save());
}
