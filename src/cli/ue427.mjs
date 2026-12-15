#!/usr/bin/env node
import { run } from './run.mjs';

const controller = new AbortController();
const cancel = () => controller.abort(Object.assign(new Error('Interrupted'), { code: 'cancelled' }));
process.once('SIGINT', cancel);
process.once('SIGTERM', cancel);
const { json, exitCode } = await run(process.argv.slice(2), { signal: controller.signal });
process.exitCode = exitCode;
process.stdout.write(json + '\n');
