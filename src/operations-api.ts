import { MoreflowOperationTransport } from '@moreflow/api/transport';
import type { Connection } from './connection.js';
import type { CliIo } from './io.js';

const defaultTimeoutMs = 60_000;

export type ApiSettings = {
  /** Sent as the User-Agent, so the API can tell CLI traffic apart. */
  cliVersion: string;
  timeoutMs?: number | undefined;
  maxRetries?: number | undefined;
};

export type ApiCallOptions = {
  /** One key per logical write; a retry with the same key replays the stored result. */
  idempotencyKey?: string | undefined;
  /** The token of an approved agent action, for the retry of an approval-gated write. */
  approvalToken?: string | undefined;
};

export type ApiCallResult = {
  body: unknown;
  /** The response headers: contract version and lifecycle (`Deprecation`, `Sunset`). */
  headers: Headers;
};

/**
 * The CLI's one way to the API: `POST /operations/<id>` through the transport
 * of `@moreflow/api`. It holds no operation catalog, so it reaches every
 * operation the server knows, and the server validates the input.
 */
export class OperationsApi {
  private readonly transport: MoreflowOperationTransport;
  /** The headers of the latest response; a call that got no response leaves them empty. */
  private lastHeaders = new Headers();

  constructor(io: CliIo, connection: Connection, settings: ApiSettings) {
    this.transport = new MoreflowOperationTransport({
      baseUrl: connection.baseUrl,
      ...(connection.token !== undefined ? { token: connection.token } : {}),
      headers: { 'user-agent': `moreflow-cli/${settings.cliVersion}` },
      fetchImpl: async (input, init) => {
        const response = await io.fetch(input, init);
        this.lastHeaders = response.headers;
        return response;
      },
      timeoutMs: settings.timeoutMs ?? defaultTimeoutMs,
      ...(settings.maxRetries !== undefined ? { maxRetries: settings.maxRetries } : {})
    });
  }

  async call(operationId: string, input: Record<string, unknown>, options: ApiCallOptions = {}): Promise<ApiCallResult> {
    this.lastHeaders = new Headers();
    const body = await this.transport.callOperation(
      operationId,
      input,
      // Every request carries an idempotency key (the caller's, or a generated one): the server
      // ignores it on a read and deduplicates every write by it, so without a catalog a
      // transient failure is still always safe to send again.
      { idempotencyRequired: true, replaySafe: true, declaredErrors: [] },
      {
        ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
        ...(options.approvalToken !== undefined
          ? { headers: { 'x-moreflow-agent-approval': options.approvalToken } }
          : {})
      }
    );
    return { body, headers: this.lastHeaders };
  }
}
