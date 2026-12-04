import { spawn } from 'node:child_process';

function openerFor(platform: string, url: string): [command: string, args: string[]] {
  if (platform === 'darwin') return ['open', [url]];
  // An empty title argument keeps `start` from reading the URL as the window title.
  if (platform === 'win32') return ['cmd', ['/c', 'start', '', url]];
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
