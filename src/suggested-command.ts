/**
 * The target flags passed explicitly on the command line. Every command the
 * CLI suggests repeats them, so it reaches the same profile, account and API.
 */
export type InvocationTarget = {
  profile?: string | undefined;
  account?: string | undefined;
  baseUrl?: string | undefined;
};

/** Quotes one argument for a POSIX shell. */
export function shellQuote(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

export function targetFlags(target: InvocationTarget): string {
  const flags: string[] = [];
  if (target.profile !== undefined) flags.push(`--profile ${shellQuote(target.profile)}`);
  if (target.account !== undefined) flags.push(`--account ${shellQuote(target.account)}`);
  if (target.baseUrl !== undefined) flags.push(`--base-url ${shellQuote(target.baseUrl)}`);
  return flags.map((flag) => ` ${flag}`).join('');
}

/** The command that describes an operation. */
export function describeCommand(operationId: string, target: InvocationTarget): string {
  return `moreflow describe ${operationId}${targetFlags(target)}`;
}

/** The command that searches the operations. */
export function findCommand(query: string, target: InvocationTarget): string {
  return `moreflow find ${shellQuote(query)}${targetFlags(target)}`;
}

/** The command that calls an operation with an input. */
export function callCommand(operationId: string, input: Record<string, unknown>, target: InvocationTarget): string {
  if (operationId === 'operations.discovery.get' && typeof input.id === 'string') {
    return describeCommand(input.id, target);
  }
  const json = Object.keys(input).length > 0 ? ` ${shellQuote(JSON.stringify(input))}` : '';
  return `moreflow call ${operationId}${json}${targetFlags(target)}`;
}
