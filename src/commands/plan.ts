import type { CommandContext } from '../command-context.js';
import { exitCodes } from '../io.js';
import { callMetaOperation } from '../meta-operations.js';
import { readOperationInput } from '../operation-input.js';
import { CliUsageError } from '../usage-error.js';

export async function runPlan(context: CommandContext, args: readonly string[], check: boolean) {
  const [operationId, argument] = args;
  const help = 'moreflow plan --help';
  if (!operationId || args.length > 2)
    throw new CliUsageError('Use moreflow plan <operationId> [input] [--check].', help);
  const input = await readOperationInput(argument, context.io, help);
  const { body } = await callMetaOperation(context, 'operations.preflight.get', { operationId, input });
  context.io.out(JSON.stringify(body));
  if (!check) return exitCodes.ok;
  switch (body.decision) {
    case 'ready':
      return exitCodes.ok;
    case 'needs_input':
      return exitCodes.invalidArgument;
    case 'needs_permission':
    case 'blocked':
      return exitCodes.permissionDenied;
    case 'needs_approval':
      return exitCodes.failedPrecondition;
    default:
      return exitCodes.internal;
  }
}
