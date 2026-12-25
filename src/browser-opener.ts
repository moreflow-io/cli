import { spawn } from 'node:child_process';

export function openerFor(platform: string, url: string): [command: string, args: string[]] {
  if (platform === 'darwin') return ['open', [url]];
  // Invoke url.dll directly rather than cmd.exe so query separators like `&` are never parsed by a shell.
  if (platform === 'win32') return ['rundll32.exe', ['url.dll,FileProtocolHandler', url]];
  return ['xdg-open', [url]];
}

/** Opens a URL in the default browser. A machine without one is not an error: the URL is also printed. */
export function openBrowser(url: string): Promise<void> {
  return new Promise((resolve) => {
    const [command, args] = openerFor(process.platform, url);
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.once('error', () => resolve());
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}
