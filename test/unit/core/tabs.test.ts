import { test } from 'node:test';
import * as saving from '../../../src/core/tabs-saved.ts';
import * as core from '../../../src/core/tabs.ts';
import { playTabs } from './tabs-play.ts';
import { howMany } from './play.ts';

void test('no order of events breaks a promise about tabs', () => playTabs({ ...core, ...saving }, howMany(5000)));
