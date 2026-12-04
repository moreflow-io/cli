import { MoreflowApiErrorBase } from '@moreflow/api/transport';
import { apiFailureReport, type FailureReport } from './failure-output.js';
import type { Connection } from './connection.js';
import type { CliIo } from './io.js';
import { type ApiCallOptions, type ApiCallResult, type ApiSettings, OperationsApi } from './operations-api.js';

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
  private readonly api: OperationsApi;

  constructor(io: CliIo, connection: Connection, settings: ApiSettings) {
    this.io = io;
    this.connection = connection;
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
      if (!(error instanceof MoreflowApiErrorBase)) throw error;
      throw new ReportedApiFailure(
        apiFailureReport(error, {
          operationId,
          input: reportedInput,
          idempotencyKey: options.idempotencyKey,
          hasToken: this.connection.token !== undefined,
          oauthProfile: this.connection.tokenSource === 'oauth_profile' ? this.connection.profile : undefined
        }),
        error
      );
    }
  }
}
