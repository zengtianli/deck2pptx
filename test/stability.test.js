/** Page numbers read at the right moment, and a browser that dies. Needs an installed browser. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { convert } from '../src/core/index.js';
import { died } from '../src/core/browser.js';

const fixture = (name) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

/** The browsers this process started that are still there. */
const browsers = () => execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).split('\n')
  .map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l))
  .filter((m) => m && Number(m[2]) === process.pid && /puppeteer_dev/.test(m[3])).map((m) => Number(m[1]));

test('a page number is read while its slide is on screen, also when a key press skips slides', { timeout: 90_000 }, async () => {
  const { slides, warnings } = await convert(fixture('double-key.html'));
  assert.equal(slides.length, 5);
  assert.match(slides[1].text, /2 of 5/);
  assert.deepEqual(warnings, []);
});

test('only a dead browser or page is worth a second try, never a timeout', () => {
  const named = (name, message, cause) => Object.assign(new Error(message, { cause }), { name });
  assert.ok(died(named('TargetCloseError', 'Protocol error (Runtime.callFunctionOn): Target closed')));
  assert.ok(died(named('Error', 'The deck could not be opened', named('Error', 'Navigating frame was detached'))));
  assert.ok(!died(named('ProtocolError', 'Runtime.callFunctionOn timed out. Increase the protocolTimeout setting')));
  assert.ok(!died(named('Error', 'Target closed', named('TimeoutError', 'Navigation timeout of 45000 ms exceeded'))));
  assert.ok(!died(named('Error', 'Cannot read properties of undefined')));
});

for (const times of [1, 9]) {
  test(`a browser that dies ${times === 1 ? 'once is replaced' : 'every time is replaced once'}`, { timeout: 120_000, skip: process.platform === 'win32' }, async () => {
    let starts = 0;
    let killed = 0;
    const run = convert(fixture('double-key.html'), {
      onProgress: ({ stage, done }) => {
        if (stage === 'start') starts++;
        if (stage === 'read' && done === 1 && killed < times && killed < starts) {
          killed++;
          for (const pid of browsers()) process.kill(pid, 'SIGKILL');
        }
      },
    });
    if (times === 1) assert.equal((await run).slides.length, 5);
    else await assert.rejects(run, { code: 'EXPORT_FAILED' });
    assert.equal(starts, 2);
    assert.equal(killed, times === 1 ? 1 : 2);
    assert.deepEqual(browsers(), [], 'no browser is left behind');
  });
}
