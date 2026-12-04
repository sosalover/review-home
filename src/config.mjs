import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Used for anything config.json leaves out. */
export const DEFAULTS = {
  org: null, // GitHub organization to limit searches to; null searches everywhere you have access
  cloneRoots: ['~/code', '~/src', '~/projects', '~/Documents/GitHub', '~/Documents/Github'],
  refreshMinutes: 5,
  floatingDays: 14,
  jira: { cloudId: null }, // Atlassian site id for the ticket picker; found automatically when left out
};

/** config.json in the checkout, over the defaults. The file is optional: copy config.example.json to start one. */
export function loadConfig(file = path.join(ROOT, 'config.json')) {
  let own = {};
  try { own = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(`${file} is not valid JSON: ${e.message}`);
  }
  return { ...DEFAULTS, ...own };
}

/** Open a URL in the default browser, on macOS, Linux or Windows. */
export function openUrl(url) {
  const [cmd, args] =
    process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  execFile(cmd, args, () => {});
}
