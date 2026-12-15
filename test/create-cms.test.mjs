// `npm test`: what create-cms says when it can't start, run as people run it. None of these clone
// anything: each stops before the first step that would. The ones that look up the newest release or
// download the CMS's checks need the network.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';

const script = join(import.meta.dirname, '..', 'index.mjs');
const scratch = mkdtempSync(join(tmpdir(), 'create-cms-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const proxy = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy', 'NODE_USE_ENV_PROXY', 'NODE_EXTRA_CA_CERTS'];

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
              ...Object.fromEntries(proxy.map((name) => [name, process.env[name]])),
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
    assert.match(create(['site', '--ref', 'v1 && x', '--yes']).output, /"v1 && x" isn't a version, tag or branch/);
});

test('without git and Rust it lists what to install and stops before cloning', () => {
    const { status, output } = create(['new-site', '--yes', '--no-github'], { bare: true });
    assert.equal(status, 1);
    assert.match(output, /Starting from the CMS v\d+\.\d+\.\d+, its newest release/);
    assert.match(output, /git isn't installed/);
    assert.match(output, /Rust isn't installed/);
    assert.match(output, /then run npx github:Trinity-GK\/create-cms new-site again/);
    assert.ok(!existsSync(join(scratch, 'new-site')));
});

test('a version without the checks create-cms runs is refused before cloning', () => {
    const { status, output } = create(['old-site', '--ref', 'v2.2.1', '--yes', '--no-github']);
    assert.equal(status, 1);
    assert.match(output, /no version "v2.2.1" that create-cms can start from. Choose v2.3.0 or newer/);
    assert.ok(!existsSync(join(scratch, 'old-site')));
});

test('a folder a stopped run left behind is picked up, with the checks of the CMS it cloned', () => {
    mkdirSync(join(scratch, 'started', '.git'), { recursive: true });
    writeFileSync(
        join(scratch, 'started', '.git', 'config'),
        '[core]\n\tbare = false\n[remote "upstream"]\n\turl = https://github.com/Trinity-GK/crustalis.git\n\tpushurl = DISABLED\n',
    );
    mkdirSync(join(scratch, 'started', 'scripts', 'lib'), { recursive: true });
    writeFileSync(
        join(scratch, 'started', 'scripts', 'lib', 'prerequisites.mjs'),
        "export const detectSystem = () => ({ os: 'linux' });\n" +
            "export async function ensurePrerequisites() { console.log('Checked by the cloned CMS.'); process.exit(1); }\n",
    );
    const { status, output } = create(['started', '--yes', '--no-github'], { bare: true });
    assert.match(output, /started was started before: picking up where it stopped/);
    assert.match(output, /Checked by the cloned CMS/);
    assert.equal(status, 1, 'and still checks the tools first');
});
