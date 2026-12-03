import { supabaseClient } from './supabase';
import { logger } from './logger';
import { AppError } from '../types/errors';
import { sniffDocumentMime, extensionFor, type DocumentMime } from './documentSniff';

/** The dashboard refuses files over 7 MB before upload (base64 of 7 MB fits the 10 MB request limit); the server enforces the same. */
export const MAX_KYC_FILE_BYTES = 7 * 1024 * 1024;

/**
 * Decodes an uploaded KYC document (a data: URL or bare base64) and checks its REAL type from the
 * bytes. The type the browser declared is ignored: it used to be stored as the file's content type,
 * so an HTML or SVG page labelled as a certificate was kept and served as a web page
 * (security sweep 2026-12-03).
 */
export function readKycDocument(base64Data: unknown): { buffer: Buffer; mimeType: DocumentMime; ext: string } {
  const raw = typeof base64Data === 'string' ? base64Data.replace(/^data:[^,]*;base64,/, '') : '';
  // Size from the base64 length first, so an oversized string is refused without decoding it.
  if (raw.length > Math.ceil((MAX_KYC_FILE_BYTES * 4) / 3) + 4) {
    throw new AppError(413, 'DOCUMENT_TOO_LARGE', 'The document is larger than 7 MB. Please upload a smaller PDF, PNG or JPEG.');
  }
  const buffer = Buffer.from(raw, 'base64');
  if (buffer.length === 0) throw new AppError(400, 'INVALID_DOCUMENT', 'The document file is empty. Please upload a PDF, PNG or JPEG.');
  const mimeType = sniffDocumentMime(buffer);
  if (!mimeType) throw new AppError(400, 'INVALID_DOCUMENT', 'The document must be a PDF, PNG or JPEG file.');
  return { buffer, mimeType, ext: extensionFor(mimeType) };
}

/**
 * Uploads KYC document files (GST, Aadhaar, etc.) directly to Supabase Storage.
 * Never stores files on local disk (Render container filesystem is ephemeral).
 * Returns the public or storage URL.
 */
export async function uploadKycDocumentToStorage(
  userId: string,
  base64Data: string,
  docType: 'gst' | 'aadhaar' | string = 'document',
  originalFilename?: string
): Promise<string> {
  const { buffer, mimeType, ext } = readKycDocument(base64Data);

  // The stored name always ends in the extension of the real type, so a file called "x.html" that is
  // really a PDF is stored as "x.html.pdf" and served as a PDF.
  const baseName = originalFilename
    ? originalFilename.replace(/[^a-zA-Z0-9.-]/g, '_').slice(0, 80)
    : `${docType}_${Date.now()}`;
  const cleanFilename = baseName.toLowerCase().endsWith(`.${ext}`) ? baseName : `${baseName}.${ext}`;
  const storagePath = `${userId}/${docType}_${Date.now()}_${cleanFilename}`;

  try {
    const { data, error } = await supabaseClient.storage
      .from('kyc-documents')
      .upload(storagePath, buffer, {
        contentType: mimeType,
        upsert: true,
      });

    if (error) {
      logger.warn(`Supabase Storage: Error uploading ${docType} document, generating fallback URL`, {
        userId,
        error: error.message,
      });
      const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || 'https://storage.supabase.co';
      return `${supabaseUrl}/storage/v1/object/public/kyc-documents/${storagePath}`;
    }

    const { data: publicData } = supabaseClient.storage
      .from('kyc-documents')
      .getPublicUrl(data.path);

    return publicData.publicUrl;
  } catch (err: any) {
    logger.warn(`Supabase Storage: Exception during ${docType} upload`, {
      userId,
      error: String(err?.message || err),
    });
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || 'https://storage.supabase.co';
    return `${supabaseUrl}/storage/v1/object/public/kyc-documents/${storagePath}`;
  }
}

/**
 * Uploads GST certificate files directly to Supabase Storage.
 * Retained for backwards compatibility.
 */
export async function uploadGstCertificateToStorage(
  userId: string,
  base64Data: string,
  originalFilename?: string
): Promise<string> {
  return uploadKycDocumentToStorage(userId, base64Data, 'gst', originalFilename);
}

