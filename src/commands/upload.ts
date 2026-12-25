import { openAsBlob } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import type { CommandContext } from '../command-context.js';
import { exitCodes } from '../io.js';
import { callMetaMutation, type MetaMutationInput } from '../meta-operations.js';
import { CliUsageError } from '../usage-error.js';

export const inlineLimit = 10 * 1024 * 1024;
const mimeTypes: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.json': 'application/json',
  '.zip': 'application/zip',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.html': 'text/html',
  '.md': 'text/markdown',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

export function detectMime(name: string): string {
  return mimeTypes[extname(name).toLowerCase()] ?? 'application/octet-stream';
}

type Fields = Omit<MetaMutationInput<'storage.inlineUploads.create'>, 'contentBase64'>;
type UploadOptions = { [Key in keyof Fields]?: string | undefined };

function usage(message: string) {
  return new CliUsageError(message, 'moreflow upload --help');
}

function metadata(raw: string | undefined): Fields['metadata'] {
  if (raw === undefined) return;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw usage('--metadata must be valid JSON.');
  }
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.values(value).some((item) => item !== null && typeof item === 'object')
  ) {
    throw usage('--metadata must be a JSON object with scalar values.');
  }
  return value as Fields['metadata'];
}

export class UploadTransferError extends Error {
  readonly status?: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.name = 'UploadTransferError';
    this.status = status;
  }
}

const writeOptions = () => ({ idempotencyKey: crypto.randomUUID() });

async function transfer(context: CommandContext, file: Blob, fields: Fields) {
  if (file.size <= inlineLimit) {
    const contentBase64 = Buffer.from(await file.arrayBuffer()).toString('base64');
    return callMetaMutation(context, 'storage.inlineUploads.create', { ...fields, contentBase64 }, writeOptions());
  }
  const byteSize = file.size;
  const {
    body: { storageObjectId, upload },
  } = await callMetaMutation(context, 'storage.uploads.start', { ...fields, byteSize }, writeOptions());
  const signal = AbortSignal.timeout(context.timeoutMs);
  let status: number | undefined;
  try {
    // A file-backed Blob lets Node stream with a known length, without buffering the file.
    const response = await context.io.fetch(upload.url, {
      method: upload.method,
      headers: upload.headers,
      body: file,
      redirect: 'error',
      signal,
    });
    status = response.status;
    await response.body?.cancel().catch(() => undefined);
    if (!response.ok) throw new Error('Transfer rejected');
  } catch {
    await callMetaMutation(
      context,
      'storage.uploads.cancel',
      { storageObjectId, reason: 'transfer_failed' },
      writeOptions()
    ).catch(() => undefined);
    // Fetch errors may contain the signed URL.
    const detail =
      status !== undefined ? ` (HTTP ${status})` : signal.aborted ? ` (timed out after ${context.timeoutMs}ms)` : '';
    throw new UploadTransferError(`Storage transfer failed${detail}.`, status);
  }
  return callMetaMutation(context, 'storage.uploads.complete', { storageObjectId, byteSize }, writeOptions());
}

export async function runUpload(context: CommandContext, args: string[], options: UploadOptions) {
  const [path] = args;
  const { visibility } = options;
  const purpose = options.purpose?.trim();
  if (!path || args.length !== 1 || !purpose) throw usage('Expected one file path and --purpose <purpose>.');
  if (
    visibility !== undefined &&
    visibility !== 'private' &&
    visibility !== 'public' &&
    visibility !== 'account' &&
    visibility !== 'client'
  ) {
    throw usage('--visibility must be private, public, account or client.');
  }
  const fileName = options.fileName ?? basename(path);
  const fields: Fields = {
    ...options,
    purpose,
    visibility,
    fileName,
    contentType: options.contentType ?? detectMime(fileName),
    metadata: metadata(options.metadata),
  };
  let file: Blob;
  try {
    if (!(await stat(path)).isFile()) throw new Error('Expected a regular file');
    file = await openAsBlob(path);
  } catch {
    throw usage(`Cannot open file: ${path}`);
  }
  const result = await transfer(context, file, fields);
  context.io.out(JSON.stringify(result.body));
  return exitCodes.ok;
}
