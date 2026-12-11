import type { ApiErrorCategory } from '@moreflow/api/transport';

/** A progress or attention message; the command keeps running. */
export type StderrNoticeEvent = {
  type: 'notice';
  code: string;
  message: string;
  [field: string]: unknown;
};

/** The error object every failure carries, CLI-originated or from the API. */
export type StderrError = {
  code: string;
  category: ApiErrorCategory;
  message: string;
  [field: string]: unknown;
};

/** The last stderr line of a failed command. */
export type StderrErrorEvent = {
  type: 'error';
  error: StderrError;
  [field: string]: unknown;
};

/** stderr is NDJSON: every line is exactly one of these objects. */
export type StderrEvent = StderrNoticeEvent | StderrErrorEvent;

/** The single place a stderr event becomes text. */
export function formatStderrEvent(event: StderrEvent): string {
  return JSON.stringify(event);
}
