// Our own script world. It is in every document of a connected tab before the page's first script runs, also in frames.
// The page can neither see it nor speak through it.
import type { Json } from '../../shared/channel.ts';
import { apps, noApps, opensApp } from './apps.ts';
import { downloads } from './downloads.ts';
import { fullScreen } from './full-screen.ts';
import { typedPasswords } from '../passwords.ts';
import { passwords } from './passwords.ts';
import { prints } from './prints.ts';
import { opensBehind, quietLinks } from './quiet.ts';

/** Reaches the program as the event `said`. */
export type Tell = (what: string, more?: Json) => void;

/**
 * What runs there, in this order. Only the text of each function travels, so each has to stand by itself, but for HELP.
 *
 * When a tab was let go and is used again, they run once more in a document that is still there. What the ones from before
 * tell then goes nowhere, but their listeners stay.
 */
export const PARTS: readonly ((tell: Tell) => void)[] = [prints, apps, downloads, fullScreen, passwords, quietLinks];
/** Functions that the parts use. Their text goes along. */
export const HELP: readonly ((...of: never[]) => unknown)[] = [opensApp, noApps, typedPasswords, opensBehind];
