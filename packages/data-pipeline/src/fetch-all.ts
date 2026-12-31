/**
 * Runs the fetch scripts it is given, all of them, and ends with a list of
 * those that failed and why. A chain of && stopped at the first: on
 * 2026-12-31 the changed ASV and BSB hid that the cross-references had
 * changed too.
 *
 *   pnpm run fetch:all
 */

import { spawn } from 'node:child_process';

/** The lines of a failed script that say why: what the fetchers, the checksum check and Node print, and the line under a "FAILED:". */
const REASON = /FAILED: |does not match|HTTP \d{3}|Error: |ERROR: /;
const saysWhy = (line: string, at: number, lines: string[]) => REASON.test(line) || (at > 0 && lines[at - 1].includes('FAILED: '));

function run(script: string): Promise<{ code: number | null; output: string }> {
    const child = spawn('pnpm', ['run', script], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const [from, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]] as const) {
        from.on('data', (chunk) => { output += chunk; to.write(chunk); });
    }
    return new Promise((done) => child.on('close', (code) => done({ code, output })));
}

const scripts = process.argv.slice(2);
const failed: string[] = [];
for (const script of scripts) {
    const { code, output } = await run(script);
    if (code === 0) continue;
    const reasons = output.split('\n').filter(saysWhy).map((line) => `    ${line.trim()}\n`);
    failed.push(`  ${script}\n${reasons.join('') || '    no reason printed: see its output above\n'}`);
}
if (failed.length) {
    console.log(`\n[fetch:all] ${failed.length} of ${scripts.length} fetch scripts failed\n${failed.join('')}`);
    process.exit(1);
}
