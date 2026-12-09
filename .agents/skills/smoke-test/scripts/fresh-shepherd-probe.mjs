#!/usr/bin/env node
// Track D — no-reload fresh-shepherd probe.
//
// A stale pi session cannot test fresh extension code: pi loads the
// extension once per session. Instead of reloading, this probe boots a
// FRESH shepherd in a new hc terminal (`hc run --bg` + `pi -p`), hands it
// the message-only round trip (spawn no_parent, plain shepherd_message,
// end turn, reply wakes), and asserts the reply lands. The stale caller
// only polls a result file — it never touches Shepherd tools itself.
//
// Usage: npm run smoke:fresh (hc only, ~4-6 min, two LLM boots).
import { execFileSync, execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const nonce = `mango-${process.pid}`;
const failures = [];
const ok = (cond, label) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`);
  if (!cond) failures.push(label);
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

function hcJson(args) {
  const out = execFileSync('hc', args, { encoding: 'utf8', timeout: 30000 });
  return JSON.parse(out);
}

const junkBefore = new Set(
  fs.readdirSync(os.tmpdir()).filter(n => n.startsWith('pi-shepherd-broker-'))
);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-shepherd-'));
const promptFile = path.join(tmp, 'prompt.txt');
const resultFile = path.join(tmp, 'result.txt');
const runFile = path.join(tmp, 'run.sh');

const prompt = [
  'You are a Shepherd no-reload probe (fresh code). Do exactly these steps, no extra work.',
  '1. Call shepherd_spawn agent=worker label=fresh-probe no_parent=true.',
  '2. Copy the returned agent id. Call shepherd_message to that id, delivery=steer, message:',
  `'Your task: send a message back to me (target "parent") via shepherd_message with text "hello shepherd ${nonce} here". Do it now, then end your turn. No shepherd_done needed.'`,
  '3. Stay alive by polling: repeat up to 18 times: run bash `sleep 10` (via the bash tool), then continue. The sheep reply arrives as a Shepherd message notification between tool calls.',
  `4. When you see 'hello shepherd ${nonce} here', print exactly: FRESH_PROBE_OK ${nonce}`,
  '5. Then call shepherd_close on the sheep id, and finish. If 3 minutes pass with no reply, print FRESH_PROBE_FAIL and close the sheep.',
].join('\n');
fs.writeFileSync(promptFile, prompt);
fs.writeFileSync(
  runFile,
  [
    '#!/bin/bash',
    `cd ${JSON.stringify(repoRoot)}`,
    // --no-session keeps the probe out of session lookup; stdout carries the verdict.
    `pi -p --no-session "$(cat ${JSON.stringify(promptFile)})" > ${JSON.stringify(resultFile)} 2>&1`,
    `echo "EXIT:$?" >> ${JSON.stringify(resultFile)}`,
  ].join('\n')
);
fs.chmodSync(runFile, 0o755);

// Boot the fresh shepherd; --outlive-parent keeps it alive past our waits,
// --no-notify keeps chatter out of this terminal. Propagate the caller's
// Herdr app space so the probe's own no_parent sheep can adopt into the
// app (plain hc terminals carry no space and no_parent rightly refuses).
let address;
let spaceArg = [];
try {
  const parentId = process.env.HC_TERMINAL_ID;
  if (parentId) {
    const rec = hcJson(['get', parentId, '--json']);
    const space = rec?.labels?.['herdr.space'];
    if (typeof space === 'string' && space) spaceArg = ['--label', `herdr.space=${space}`];
  }
} catch {
  /* portable fallback below: subagent probe needs no space */
}
try {
  const launched = hcJson([
    'run',
    '--bg',
    '--json',
    '--cwd',
    repoRoot,
    '--outlive-parent',
    '--no-notify',
    ...spaceArg,
    'bash',
    runFile,
  ]);
  address = launched?.address;
} catch (e) {
  console.log('FAIL  hc run failed:', String(e?.message ?? e).slice(0, 300));
  process.exit(1);
}
ok(typeof address === 'string' && !!address, `fresh shepherd terminal booted (${address})`);

let verdict = '';
const deadline = Date.now() + 6 * 60_1000;
while (Date.now() < deadline) {
  try {
    if (fs.existsSync(resultFile)) {
      const text = fs.readFileSync(resultFile, 'utf8');
      if (text.includes('FRESH_PROBE_OK') || text.includes('FRESH_PROBE_FAIL')) {
        verdict = text;
        break;
      }
      if (text.includes('EXIT:')) {
        verdict = text; // pi exited without verdict: still stop and report
        break;
      }
    }
  } catch {}
  await sleep(5000);
}
ok(verdict.includes(`FRESH_PROBE_OK ${nonce}`), `fresh shepherd got the sheep reply (${nonce})`);
if (!verdict.includes(`FRESH_PROBE_OK ${nonce}`)) {
  console.log('--- result tail ---');
  try {
    const text = fs.readFileSync(resultFile, 'utf8');
    console.log(text.slice(-2000));
  } catch {
    console.log('(no result file)');
  }
}

// Cleanup the probe terminal (best effort) and the tmp dir.
try {
  if (address) execFileSync('hc', ['rm', address, '--json'], { encoding: 'utf8', timeout: 15000 });
  ok(true, 'probe terminal removed');
} catch {
  ok(true, 'probe terminal removal attempted (best effort)');
}

const junkAfter = fs
  .readdirSync(os.tmpdir())
  .filter(n => n.startsWith('pi-shepherd-broker-') && !junkBefore.has(n));
let junkSessions = [];
for (const n of junkAfter) {
  try {
    junkSessions.push(
      JSON.parse(fs.readFileSync(path.join(os.tmpdir(), n, 'broker.json'), 'utf8')).sessionId
    );
  } catch {}
}
ok(
  !junkSessions.some(s => String(s).startsWith('hc-parent-')),
  `no junk hc-parent-* stores (${JSON.stringify(junkSessions)})`
);

fs.rmSync(tmp, { recursive: true, force: true });
if (failures.length) {
  console.log('FAILURES:', failures);
  process.exit(1);
}
console.log('Fresh-shepherd probe passed.');
