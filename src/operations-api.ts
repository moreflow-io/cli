import {
  type ApiResponseMetadata,
  MoreflowOperationTransport,
  type OperationCallPolicy,
  type OperationCursorPage,
} from '@moreflow/api/transport';
import type { Connection } from './connection.js';
import type { CliIo } from './io.js';

export const defaultTimeoutMs = 60_000;

/**
 * A call the CLI cannot classify carries an idempotency key (the caller's, or a generated one):
 * the server deduplicates every write by it, so without a catalog a transient failure is still
 * always safe to send again.
 */
const catalogFreePolicy: OperationCallPolicy = { idempotencyRequired: true, replaySafe: true };

/** A read the CLI knows is read-only (meta-operations, cursor pages): no key, retried freely. */
const readOnlyPolicy: OperationCallPolicy = { idempotencyRequired: false, replaySafe: true };

export type ApiSettings = {
  /** Sent as the User-Agent, so the API can tell CLI traffic apart. */
  cliVersion: string;
  timeoutMs?: number | undefined;
  maxRetries?: number | undefined;
  /**
   * The client account a partner credential acts in (`--account` or
   * `MOREFLOW_ACCOUNT_ID`), sent as the `x-moreflow-account-id` header.
   */
  targetAccountId?: string | undefined;
};

export type ApiCallOptions = {
  signal?: AbortSignal;
  /** One key per logical write; a retry with the same key replays the stored result. */
  idempotencyKey?: string | undefined;
  /** The token of an approved agent action, for the retry of an approval-gated write. */
  approvalToken?: string | undefined;
  /** The operation is known to be read-only, so no idempotency key is generated for it. */
  readOnly?: boolean | undefined;
};

export type ApiCallResult = {
  body: unknown;
  /** The response metadata: request id, contract version, lifecycle (`deprecation`, `sunset`), rate limit. */
  metadata: ApiResponseMetadata;
};

/**
 * The CLI's one way to the API: `POST /operations/<id>` through the transport
 * of `@moreflow/api`. It holds no operation catalog, so it reaches every
 * operation the server knows, and the server validates the input.
 */
export class OperationsApi {
  private readonly transport: MoreflowOperationTransport;

  constructor(io: CliIo, connection: Connection, settings: ApiSettings) {
    this.transport = new MoreflowOperationTransport({
      baseUrl: connection.baseUrl,
      ...(connection.token !== undefined ? { token: connection.token } : {}),
      headers: { 'user-agent': `moreflow-cli/${settings.cliVersion}` },
      fetchImpl: io.fetch,
      timeoutMs: settings.timeoutMs ?? defaultTimeoutMs,
      ...(settings.targetAccountId !== undefined ? { targetAccountId: settings.targetAccountId } : {}),
      ...(settings.maxRetries !== undefined ? { maxRetries: settings.maxRetries } : {}),
    });
  }

  async call(
    operationId: string,
    input: Record<string, unknown>,
    options: ApiCallOptions = {}
  ): Promise<ApiCallResult> {
    return this.transport.callOperationWithMetadata(
      operationId,
      input,
      options.readOnly === true ? readOnlyPolicy : catalogFreePolicy,
      {
        ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
        approvalToken: options.approvalToken,
      }
    );
  }

  /** Every page of a cursor operation with its metadata; cursor pages are reads, sent without an idempotency key. */
  iteratePages(
    operationId: string,
    input: Record<string, unknown>
  ): AsyncGenerator<ApiCallResult & { body: OperationCursorPage }, void, undefined> {
    return this.transport.iterateOperationPagesWithMetadata(operationId, input, readOnlyPolicy);
  }

  /** Every item of a cursor operation across all pages. */
  iterate(operationId: string, input: Record<string, unknown>): AsyncGenerator<unknown, void, undefined> {
    return this.transport.iterateOperation(operationId, input, readOnlyPolicy);
  }
}
