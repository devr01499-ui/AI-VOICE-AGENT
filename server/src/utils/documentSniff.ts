/**
 * The real type of an uploaded document, read from its first bytes, never from the name or the
 * type the browser declared (security sweep 2026-12-03). Only PDF, PNG and JPEG are accepted for
 * identity and business documents; anything else (HTML, SVG, scripts, executables) gives null.
 */
export type DocumentMime = 'application/pdf' | 'image/png' | 'image/jpeg';

export function sniffDocumentMime(buffer: Buffer): DocumentMime | null {
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (buffer.length >= 4 && buffer[0] === 0x89 && buffer.subarray(1, 4).toString('latin1') === 'PNG') return 'image/png';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  return null;
}

export function extensionFor(mime: DocumentMime): 'pdf' | 'png' | 'jpg' {
  return mime === 'application/pdf' ? 'pdf' : mime === 'image/png' ? 'png' : 'jpg';
}
