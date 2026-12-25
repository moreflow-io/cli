import { type CliCommandSpec, type CliOptionSpec, cliSpec, findCliCommand } from '@moreflow/sdk-internal/cli-spec';
import { CliUsageError } from '../usage-error.js';

function flag(option: CliOptionSpec) {
  return option.flag.split(' ')[0] ?? option.flag;
}

function candidates(command: CliCommandSpec) {
  const subcommands = [...new Set(command.subcommands.map((sub) => sub.name.split(' ')[0] ?? sub.name))];
  const globals = cliSpec.globalOptions
    .map(flag)
    .filter(
      (name) =>
        !(name === '--account' && ['sandbox', 'completion'].includes(command.name)) &&
        !(name === '--pretty' && command.name === 'completion')
    );
  return [...subcommands, ...command.options.map(flag), ...globals];
}

export function completionScript(args: string[]): string {
  const [shell] = args;
  const { binary, commands } = cliSpec;
  if (args.length !== 1 || !findCliCommand('completion')?.subcommands.some((sub) => sub.name === shell)) {
    throw new CliUsageError(`Usage: ${findCliCommand('completion')?.synopsis}`);
  }
  const root = [...commands.map((command) => command.name), ...cliSpec.globalOptions.map(flag)];
  if (shell === 'fish') {
    const complete = (condition: string, words: string[]) =>
      words
        .map(
          (word) =>
            `complete -c ${binary} -f -n '${condition}' ${word.startsWith('--') ? '-l ' + word.slice(2) : '-a ' + word}`
        )
        .join('\n');
    return [
      complete('__fish_use_subcommand', root),
      ...commands.map((command) => complete('__fish_seen_subcommand_from ' + command.name, candidates(command))),
    ].join('\n');
  }
  const cases = commands
    .map((command) => `    ${command.name}) choices=(${candidates(command).join(' ')}) ;;`)
    .join('\n');
  const bash = shell === 'bash';
  return `_${binary}() {
  local -a choices
  case "${bash ? '${COMP_WORDS[1]}' : '${words[2]}'}" in
${cases}
    *) choices=(${root.join(' ')}) ;;
  esac
  ${bash ? 'COMPREPLY=( $(compgen -W "${choices[*]}" -- "${COMP_WORDS[COMP_CWORD]}") )' : 'compadd -- "${choices[@]}"'}
}
${bash ? 'complete -F' : 'compdef'} _${binary} ${binary}`;
}
