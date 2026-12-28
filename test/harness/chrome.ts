import { existsSync } from 'node:fs';
import path from 'node:path';

const { LOCALAPPDATA = '', ProgramFiles = '' } = process.env;
const PLACES: Partial<Record<NodeJS.Platform, readonly string[]>> = {
  linux: ['/opt/google/chrome/chrome'],
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
  win32: [ProgramFiles, LOCALAPPDATA].map((place) => path.join(place, 'Google/Chrome/Application/chrome.exe')),
};

export function findChrome(): string {
  const places = PLACES[process.platform] ?? [];
  const found = places.find((place) => existsSync(place));
  if (!found) throw Error(`Chrome is not installed here. Looked in: ${places.join(', ')}`);
  return found;
}
