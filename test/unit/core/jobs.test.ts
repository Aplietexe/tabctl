import { test } from 'node:test';
import * as saving from '../../../src/core/jobs-saved.ts';
import * as core from '../../../src/core/jobs.ts';
import { playJobs } from './jobs-play.ts';
import { howMany } from './play.ts';

void test('no order of events breaks a promise about jobs', () => playJobs({ ...core, ...saving }, howMany(3000)));
