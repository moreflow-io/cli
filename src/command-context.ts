import { MoreflowApiErrorBase, type OperationCursorPage } from '@moreflow/api/transport';
import type { Connection } from './connection.js';
import { apiFailureReport, type FailureReport } from './failure-output.js';
import type { CliIo } from './io.js';
import {
  type ApiCallOptions,
  type ApiCallResult,
  type ApiSettings,
  defaultTimeoutMs,
  OperationsApi,
} from './operations-api.js';
import type { InvocationTarget } from './suggested-command.js';

/** An API failure with the report the CLI prints for it. */
export class ReportedApiFailure extends Error {
  readonly report: FailureReport;

  constructor(report: FailureReport, cause: unknown) {
    super('The Moreflow API call failed.', { cause });
    this.name = 'ReportedApiFailure';
    this.report = report;
  }
}

/** What a command that calls the API receives: the process boundary and one checked connection. */
export class CommandContext {
  readonly io: CliIo;
  readonly connection: Connection;
  /** The target flags passed on the command line, repeated in every suggested command. */
  readonly target: InvocationTarget;
  /** Effective per-request timeout in milliseconds (`--timeout-ms` or default). */
  readonly timeoutMs: number;
  private readonly api: OperationsApi;

  constructor(io: CliIo, connection: Connection, settings: ApiSettings, target: InvocationTarget = {}) {
    this.io = io;
    this.connection = connection;
    this.target = target;
    this.timeoutMs = settings.timeoutMs ?? defaultTimeoutMs;
    this.api = new OperationsApi(io, connection, settings);
  }

  /**
   * Calls one operation. A failure is reported against `reportedInput`, the
   * input as the caller wrote it, so the suggested command repeats it exactly.
   */
  async call(
    operationId: string,
    input: Record<string, unknown>,
    options: ApiCallOptions = {},
    reportedInput: Record<string, unknown> = input
  ): Promise<ApiCallResult> {
    try {
      return await this.api.call(operationId, input, options);
    } catch (error) {
      throw this.reported(error, operationId, reportedInput, options);
    }
  }

  /** Every page of a cursor operation with its metadata; a failure is reported like `call`'s. */
  async *iteratePages(
    operationId: string,
    input: Record<string, unknown>
  ): AsyncGenerator<ApiCallResult & { body: OperationCursorPage }, void, undefined> {
    try {
      yield* this.api.iteratePages(operationId, input);
    } catch (error) {
      throw this.reported(error, operationId, input);
    }
  }

  /** Every item of a cursor operation across all pages; a failure is reported like `call`'s. */
  async *iterate(operationId: string, input: Record<string, unknown>): AsyncGenerator<unknown, void, undefined> {
    try {
      yield* this.api.iterate(operationId, input);
    } catch (error) {
      throw this.reported(error, operationId, input);
    }
  }

  private reported(
    error: unknown,
    operationId: string,
    reportedInput: Record<string, unknown>,
    options: ApiCallOptions = {}
  ): unknown {
    if (!(error instanceof MoreflowApiErrorBase)) return error;
    return new ReportedApiFailure(
      apiFailureReport(error, {
        operationId,
        input: reportedInput,
        idempotencyKey: options.idempotencyKey,
        hasToken: this.connection.token !== undefined,
        oauthProfile: this.connection.tokenSource === 'oauth_profile' ? this.connection.profile : undefined,
        target: this.target,
      }),
      error
    );
  }
}
