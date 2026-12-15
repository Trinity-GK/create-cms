// `npm test`: what create-cms says when it can't start, run as people run it. None of these clone
// anything: each stops before the first step that would.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';

const script = join(import.meta.dirname, '..', 'index.mjs');
const scratch = mkdtempSync(join(tmpdir(), 'create-cms-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

/** Runs create-cms in the scratch folder without a terminal; `bare` leaves only Node on the PATH. */
function create(args, { bare = false } = {}) {
    const env = bare
        ? {
              PATH: dirname(process.execPath),
              HOME: scratch,
              USERPROFILE: scratch,
              CARGO_HOME: join(scratch, '.cargo'),
              ProgramFiles: scratch,
              SystemRoot: process.env.SystemRoot,
              ComSpec: process.env.ComSpec,
          }
        : process.env;
    const result = spawnSync(process.execPath, [script, ...args], {
        cwd: scratch,
        env: Object.fromEntries(Object.entries({ ...env, CI: 'true' }).filter(([, value]) => value !== undefined)),
        encoding: 'utf8',
        timeout: 120_000,
    });
    const output = `${result.stdout}${result.stderr}`;
    assert.doesNotMatch(output, /^\s+at .+:\d+:\d+\)?$/m, 'no stack trace');
    return { status: result.status, output };
}

test('--help shows the options', () => {
    const { status, output } = create(['--help']);
    assert.equal(status, 0);
    assert.match(output, /--preset <name>.*--yes/);
});

test('without a folder and a terminal to ask in, it says what to give', () => {
    const { status, output } = create(['--yes']);
    assert.equal(status, 1);
    assert.match(output, /Give the folder for the new site/);
});

test("a folder that isn't a site started from the CMS is left alone", () => {
    mkdirSync(join(scratch, 'taken'));
    writeFileSync(join(scratch, 'taken', 'notes.txt'), 'mine');
    const { status, output } = create(['taken', '--yes']);
    assert.equal(status, 1);
    assert.match(output, /already exists and isn't a site started from the CMS/);
});

test('options that make no sense stop it before anything happens', () => {
    assert.match(create(['site', '--repo', 'no-slash', '--yes']).output, /"no-slash" isn't owner\/name/);
    assert.match(create(['site', '--preset', 'Blog!', '--yes']).output, /"Blog!" isn't a preset name/);
});

test('without git and Rust it lists what to install and stops before cloning', () => {
    const { status, output } = create(['new-site', '--yes', '--no-github'], { bare: true });
    assert.equal(status, 1);
    assert.match(output, /git isn't installed/);
    assert.match(output, /Rust isn't installed/);
    assert.match(output, /then run npx github:Trinity-GK\/create-cms new-site again/);
    assert.ok(!existsSync(join(scratch, 'new-site')));
});

test('a folder a stopped run left behind is picked up, not refused', () => {
    mkdirSync(join(scratch, 'started', '.git'), { recursive: true });
    writeFileSync(
        join(scratch, 'started', '.git', 'config'),
        '[core]\n\tbare = false\n[remote "upstream"]\n\turl = https://github.com/Trinity-GK/crustalis.git\n\tpushurl = DISABLED\n',
    );
    const { status, output } = create(['started', '--yes', '--no-github'], { bare: true });
    assert.match(output, /started was started before: picking up where it stopped/);
    assert.equal(status, 1, 'and still checks the tools first');
});
