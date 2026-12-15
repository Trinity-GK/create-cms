// `npm test`: the tools a new site needs, and what it says when one is missing. The same tests as the
// CMS's scripts/lib/prerequisites.test.mjs, without the ones about the CMS's own files.
import assert from 'node:assert/strict';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import {
    NODE_VERSIONS,
    addKnownPaths,
    checkPrerequisites,
    describe,
    describeRange,
    ensurePrerequisites,
    linuxFamily,
    satisfies,
    versionOf,
} from './prerequisites.mjs';

const windows = { os: 'windows', winget: true, brew: false };
const mac = { os: 'macos', winget: false, brew: true };
const ubuntu = { os: 'linux', family: 'debian', winget: false, brew: false };

/** A system where every tool answers as given; a tool left out isn't installed. */
function tools(answers) {
    return (command, args = []) => {
        const key = [command.includes('vswhere') ? 'vswhere' : command, ...args].join(' ');
        const answer = Object.entries(answers).find(([prefix]) => key.startsWith(prefix))?.[1];
        return answer ?? null;
    };
}

const everything = {
    'git --version': 'git version 2.47.1',
    'rustup --version': 'rustup 1.29.0',
    'rustc -vV': 'rustc 1.99.0 (abc 2026-11-01)\nhost: x86_64-unknown-linux-gnu',
    'cargo --version': 'cargo 1.99.0',
    'cc --version': 'cc (Ubuntu 14.2.0) 14.2.0',
    'rustup target list': 'x86_64-unknown-linux-gnu\nwasm32-unknown-unknown',
    'gh --version': 'gh version 2.80.0',
    'gh auth status': 'Logged in to github.com',
};

const check = (answers, options = {}) =>
    checkPrerequisites({ system: ubuntu, run: tools(answers), nodeVersion: '24.11.0', env: {}, ...options });

test('Node versions are read as package.json engines reads them', () => {
    for (const ok of ['22.18.0', '22.20.1', '24.11.0', '24.30.0', '26.0.0', '27.1.0']) {
        assert.ok(satisfies(versionOf(ok), NODE_VERSIONS), ok);
    }
    for (const old of ['20.19.0', '22.17.9', '23.11.0', '24.10.0', '25.2.0']) {
        assert.ok(!satisfies(versionOf(old), NODE_VERSIONS), old);
    }
    assert.equal(describeRange(NODE_VERSIONS), '22.18+, 24.11+ or 26+');
    assert.deepEqual(versionOf('rustc 1.99.0 (abc 2026-11-01)'), [1, 99, 0]);
    assert.equal(versionOf('not installed'), null);
});

test('Linux families come from /etc/os-release', () => {
    assert.equal(linuxFamily('NAME="Ubuntu"\nID=ubuntu\nID_LIKE=debian\n'), 'debian');
    assert.equal(linuxFamily('ID="rocky"\nID_LIKE="rhel centos fedora"\n'), 'fedora');
    assert.equal(linuxFamily('ID=arch\n'), 'arch');
    assert.equal(linuxFamily('ID=opensuse-tumbleweed\nID_LIKE="opensuse suse"\n'), 'suse');
    assert.equal(linuxFamily('ID=nixos\n'), undefined);
});

test('with everything there, it lists what it found and nothing to fix', () => {
    const { found, problems } = check(everything, { need: ['git', 'node', 'rust', 'wasm', 'gh'] });
    assert.deepEqual(problems, []);
    assert.deepEqual(found, ['git 2.47.1', 'Node 24.11.0', 'Rust 1.99.0', 'GitHub CLI 2.80.0']);
});

test('without Rust it gives the installer for the system, never a raw error', () => {
    const { 'rustup --version': _, 'rustc -vV': __, 'cargo --version': ___, ...noRust } = everything;
    const [linux] = check(noRust).problems;
    assert.equal(linux.id, 'rust');
    assert.match(linux.message, /Rust isn't installed/);
    assert.match(linux.command, /sh\.rustup\.rs \| sh -s -- -y$/);
    assert.ok(linux.run);

    const onWindows = check({ ...noRust, vswhere: 'C:\\BuildTools' }, { system: windows }).problems;
    assert.deepEqual(
        onWindows.map((problem) => problem.id),
        ['rust'],
    );
    assert.match(onWindows[0].command, /^winget install --id Rustlang\.Rustup -e/);

    const noWinget = check({ ...noRust, vswhere: 'C:\\BuildTools' }, { system: { ...windows, winget: false } });
    assert.equal(noWinget.problems[0].command, undefined);
    assert.equal(
        describe(noWinget.problems[0]),
        "Rust isn't installed: there's no cargo on the PATH.\n  Get it from https://rustup.rs",
    );
});

test('rustup without a toolchain, or with an old one, gets the rustup command that fixes it', () => {
    const { 'rustc -vV': _, 'cargo --version': __, ...noToolchain } = everything;
    assert.equal(check(noToolchain).problems[0].command, 'rustup default stable');

    const old = { ...everything, 'rustc -vV': 'rustc 1.95.0 (abc)\nhost: x86_64-unknown-linux-gnu' };
    const [problem] = check(old).problems;
    assert.equal(problem.message, 'Rust 1.95.0 is too old: the CMS needs 1.99 or newer (edition 2024).');
    assert.equal(problem.command, 'rustup update');
    assert.ok(problem.run);

    const { 'rustup --version': ___, ...systemRust } = old;
    assert.match(check(systemRust).problems[0].message, /install it with rustup/);
    assert.match(check(systemRust).problems[0].command, /sh\.rustup\.rs/);
});

test('a missing linker gets the build tools for the system', () => {
    const windowsRust = { ...everything, 'rustc -vV': 'rustc 1.99.0\nhost: x86_64-pc-windows-msvc' };
    const [msvc] = check(windowsRust, { system: windows }).problems;
    assert.equal(msvc.id, 'linker');
    assert.match(msvc.command, /Microsoft\.VisualStudio\.2022\.BuildTools .*VCTools/);
    assert.deepEqual(check({ ...windowsRust, vswhere: 'C:\\BuildTools' }, { system: windows }).problems, []);
    const gnu = { ...everything, 'rustc -vV': 'rustc 1.99.0\nhost: x86_64-pc-windows-gnu' };
    assert.deepEqual(check(gnu, { system: windows }).problems, [], 'the GNU toolchain brings its own');

    const { 'cc --version': _, ...noCc } = everything;
    assert.equal(check(noCc).problems[0].command, 'sudo apt install build-essential');
    assert.equal(
        check(noCc, { system: { ...ubuntu, family: 'arch' } }).problems[0].command,
        'sudo pacman -S --needed base-devel',
    );
    const unknown = check(noCc, { system: { ...ubuntu, family: undefined } }).problems[0];
    assert.equal(unknown.command, undefined);
    assert.ok(!unknown.run);
    assert.equal(check(everything, { system: mac }).problems[0].command, 'xcode-select --install');
});

test('the wasm32 target is offered, never required', () => {
    const noWasm = { ...everything, 'rustup target list': 'x86_64-unknown-linux-gnu' };
    const [problem] = check(noWasm, { need: ['wasm'] }).problems;
    assert.equal(problem.command, 'rustup target add wasm32-unknown-unknown');
    assert.ok(problem.optional);
    assert.deepEqual(check(noWasm).problems, [], 'only checked when asked for');
});

test('the GitHub CLI must be installed and signed in', () => {
    const { 'gh --version': _, ...noGh } = everything;
    assert.equal(check(noGh, { need: ['gh'] }).problems[0].command, 'sudo apt install gh');
    assert.equal(
        check(noGh, { need: ['gh'], system: { ...mac, brew: false } }).problems[0].url,
        'https://cli.github.com',
    );
    const { 'gh auth status': __, ...signedOut } = everything;
    const [login] = check(signedOut, { need: ['gh'] }).problems;
    assert.equal(login.command, 'gh auth login');
    assert.ok(!login.run, 'it asks questions, so the person runs it');
});

test('an old Node says how to update it with the version manager in use', () => {
    const [node] = check(everything, {
        nodeVersion: '20.19.0',
        need: ['node'],
        env: { NVM_DIR: '/home/me/.nvm' },
    }).problems;
    assert.equal(node.message, 'Node 20.19.0 is too old: the CMS needs Node 22.18+, 24.11+ or 26+.');
    assert.equal(node.command, 'nvm install --lts');
    assert.ok(node.restart && !node.run);
    assert.match(
        check(everything, { nodeVersion: '20.19.0', need: ['node'], system: windows }).problems[0].command,
        /OpenJS\.NodeJS\.LTS/,
    );
});

test("installed tools the terminal can't see yet are put on the PATH once", () => {
    const env = { PATH: ['/usr/bin', '/bin'].join(delimiter), CARGO_HOME: '/home/me/.cargo' };
    const exists = (dir) => dir === join('/home/me/.cargo', 'bin');
    assert.deepEqual(addKnownPaths({ os: 'linux', env, home: '/home/me', exists }), [join('/home/me/.cargo', 'bin')]);
    assert.ok(env.PATH.startsWith(join('/home/me/.cargo', 'bin')));
    assert.deepEqual(addKnownPaths({ os: 'linux', env, home: '/home/me', exists }), []);
});

/** Prompts that answer as given and record what was shown. */
function prompts({ confirm = true, select = 'quit' } = {}) {
    const shown = [];
    const log = (kind) => (message) => shown.push(`${kind}: ${message}`);
    return {
        shown,
        isCancel: () => false,
        confirm: async ({ message }) => (shown.push(`ask: ${message}`), confirm),
        select: async ({ message }) => (shown.push(`ask: ${message}`), select),
        cancel: log('cancel'),
        log: { success: log('success'), error: log('error'), warn: log('warn'), step: log('step') },
    };
}

test('in a terminal, a fix is run only after asking, and then checked again', async () => {
    let answers = { ...everything, 'rustc -vV': 'rustc 1.95.0\nhost: x86_64-unknown-linux-gnu' };
    const ran = [];
    const p = prompts();
    await ensurePrerequisites({
        prompts: p,
        interactive: true,
        rerun: 'npm run setup',
        system: ubuntu,
        nodeVersion: '24.11.0',
        env: { PATH: '' },
        exists: () => false,
        run: (...probe) => tools(answers)(...probe),
        execute: (command) => {
            ran.push(command);
            answers = everything;
            return true;
        },
    });
    assert.deepEqual(ran, ['rustup update']);
    assert.ok(p.shown.includes('ask: Run rustup update now?'));
    assert.equal(p.shown.at(-1), 'success: Found git 2.47.1, Node 24.11.0, Rust 1.99.0.');
});

test('a declined fix is not run, and what can only be fixed elsewhere can be skipped', async () => {
    const { 'gh --version': _, ...noGh } = everything;
    const ran = [];
    const result = await ensurePrerequisites({
        prompts: prompts({ confirm: false, select: 'skip' }),
        interactive: true,
        rerun: 'it',
        skip: 'Go on without a GitHub repository',
        need: ['gh'],
        system: ubuntu,
        env: { PATH: '' },
        exists: () => false,
        run: tools(noGh),
        execute: (command) => ran.push(command),
    });
    assert.equal(result, null);
    assert.deepEqual(ran, []);
});

test('without a terminal it lists what is missing and stops with 1', async (t) => {
    t.mock.method(process, 'exit', (code) => {
        throw new Error(`exit ${code}`);
    });
    const { 'git --version': _, ...noGit } = everything;
    const p = prompts();
    await assert.rejects(
        ensurePrerequisites({
            prompts: p,
            interactive: false,
            rerun: 'npm run setup',
            system: ubuntu,
            nodeVersion: '24.11.0',
            env: { PATH: '' },
            exists: () => false,
            run: tools(noGit),
        }),
        /exit 1/,
    );
    assert.deepEqual(p.shown, [
        "error: git isn't installed.\n  Run: sudo apt install git\n  More: https://git-scm.com/downloads/linux",
        'error: Install it, then run npm run setup again.',
    ]);
});
