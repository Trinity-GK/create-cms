// The tools a new site needs, checked before any work starts: git, Node, Rust (with cargo), the C
// linker Rust uses, and where wanted the wasm32 target and the GitHub CLI. For each one that's missing
// or too old it says what to run on this system (winget, brew, apt, rustup...), and in a terminal
// offers to run it, asking first. `npm run setup` uses it, and create-cms has a copy (its
// lib/prerequisites.mjs): keep the two the same. It uses no npm packages, because create-cms runs it
// before anything is installed.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

/** The Node versions the CMS runs on: package.json's `engines.node`. */
export const NODE_VERSIONS = '^22.18.0 || ^24.11.0 || >=26.0.0';
/** The oldest Rust the CMS builds with: Cargo.toml's `rust-version`. */
export const RUST_VERSION = '1.99';
export const WASM_TARGET = 'wasm32-unknown-unknown';

const RUSTUP_SH = "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y";
const winget = (id, extra = '') =>
    `winget install --id ${id} -e --accept-source-agreements --accept-package-agreements${extra}`;

/**
 * The system, for choosing install commands: `os` is windows, macos or linux; `family` the Linux
 * family (debian, fedora, arch, suse or alpine) when known; `winget` and `brew` whether they're there.
 */
export function detectSystem(run = probe) {
    const os = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
    let release = '';
    if (os === 'linux') {
        try {
            release = readFileSync('/etc/os-release', 'utf8');
        } catch {}
    }
    return {
        os,
        family: os === 'linux' ? linuxFamily(release) : undefined,
        winget: os === 'windows' && run('winget', ['--version']) !== null,
        brew: os === 'macos' && run('brew', ['--version']) !== null,
    };
}

/** The Linux family an /etc/os-release names, from its ID and ID_LIKE. */
export function linuxFamily(osRelease) {
    const ids = [...osRelease.matchAll(/^ID(?:_LIKE)?=(.*)$/gm)].flatMap((match) =>
        match[1].replaceAll(/["']/g, '').toLowerCase().split(/\s+/),
    );
    const families = {
        debian: ['debian', 'ubuntu'],
        fedora: ['fedora', 'rhel', 'centos'],
        arch: ['arch'],
        suse: ['suse', 'opensuse'],
        alpine: ['alpine'],
    };
    return Object.keys(families).find((family) => families[family].some((id) => ids.includes(id)));
}

/**
 * Runs `command args` and returns what it printed, or null when it isn't there or fails: never
 * throws. On Windows a bare name goes through the shell, which also finds .cmd scripts.
 */
export function probe(command, args = ['--version']) {
    const options = { encoding: 'utf8', windowsHide: true, timeout: 60_000 };
    const result =
        process.platform === 'win32' && !/[\\/]/.test(command)
            ? spawnSync([command, ...args].join(' '), { ...options, shell: true })
            : spawnSync(command, args, options);
    if (result.error || result.status !== 0) return null;
    return `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
}

/** The first `major.minor.patch` in some text, as numbers. */
export function versionOf(text) {
    const match = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(text ?? '');
    return match ? [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)] : null;
}

/** Whether a version (as numbers) is at least `minimum` (text such as "1.99"). */
export function atLeast(version, minimum) {
    const floor = versionOf(minimum);
    for (let i = 0; i < 3; i++) {
        if (version[i] !== floor[i]) return version[i] > floor[i];
    }
    return true;
}

/** Whether a version is in an `engines`-style range: `^22.18.0 || >=26.0.0`. */
export function satisfies(version, range) {
    return range.split('||').some((part) => {
        const wanted = part.trim();
        if (wanted.startsWith('>=')) return atLeast(version, wanted.slice(2));
        if (wanted.startsWith('^')) return version[0] === versionOf(wanted)[0] && atLeast(version, wanted.slice(1));
        return atLeast(version, wanted) && atLeast(versionOf(wanted), version.join('.'));
    });
}

/** A range for people: `^22.18.0 || ^24.11.0 || >=26.0.0` is "22.18+, 24.11+ or 26+". */
export function describeRange(range) {
    const parts = range.split('||').map((part) => {
        const [major, minor] = versionOf(part);
        return minor ? `${major}.${minor}+` : `${major}+`;
    });
    return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} or ${parts.at(-1)}` : parts[0];
}

/**
 * How to get a tool on this system: `command` to run (when there's one), `url` to read, and `run`
 * when it's safe to offer to run the command here, after asking.
 */
export function fixFor(tool, system, env = process.env) {
    const { os, family } = system;
    const linux = (commands, url) => ({ command: commands[family], url, run: Boolean(commands[family]) });
    switch (tool) {
        case 'git':
            if (os === 'windows')
                return {
                    command: system.winget ? winget('Git.Git') : undefined,
                    url: 'https://git-scm.com/downloads/win',
                    run: system.winget,
                };
            if (os === 'macos')
                return { command: 'xcode-select --install', url: 'https://git-scm.com/downloads/mac', run: true };
            return linux(
                {
                    debian: 'sudo apt install git',
                    fedora: 'sudo dnf install git',
                    arch: 'sudo pacman -S git',
                    suse: 'sudo zypper install git',
                    alpine: 'sudo apk add git',
                },
                'https://git-scm.com/downloads/linux',
            );
        case 'node': {
            // Node can't replace itself while it runs, so this is never run here.
            const url = 'https://nodejs.org/en/download';
            if (env.VOLTA_HOME) return { command: 'volta install node@lts', url, run: false };
            if (env.FNM_DIR || env.FNM_MULTISHELL_PATH) return { command: 'fnm install --lts', url, run: false };
            if (env.NVM_DIR || env.NVM_HOME) return { command: 'nvm install --lts', url, run: false };
            if (os === 'windows')
                return { command: system.winget ? winget('OpenJS.NodeJS.LTS') : undefined, url, run: false };
            if (os === 'macos') return { command: system.brew ? 'brew install node' : undefined, url, run: false };
            return { command: undefined, url, run: false };
        }
        case 'rust':
            if (os === 'windows')
                return {
                    command: system.winget ? winget('Rustlang.Rustup') : undefined,
                    url: 'https://rustup.rs',
                    run: system.winget,
                };
            return { command: RUSTUP_SH, url: 'https://rustup.rs', run: true };
        case 'rust-update':
            return { command: 'rustup update', url: 'https://rust-lang.github.io/rustup/basics.html', run: true };
        case 'rust-toolchain':
            return {
                command: 'rustup default stable',
                url: 'https://rust-lang.github.io/rustup/concepts/toolchains.html',
                run: true,
            };
        case 'linker':
            if (os === 'windows') {
                return {
                    command: system.winget
                        ? winget(
                              'Microsoft.VisualStudio.2022.BuildTools',
                              ' --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"',
                          )
                        : undefined,
                    url: 'https://rust-lang.github.io/rustup/installation/windows-msvc.html',
                    run: system.winget,
                };
            }
            if (os === 'macos')
                return {
                    command: 'xcode-select --install',
                    url: 'https://developer.apple.com/xcode/resources/',
                    run: true,
                };
            return linux(
                {
                    debian: 'sudo apt install build-essential',
                    fedora: 'sudo dnf install gcc',
                    arch: 'sudo pacman -S --needed base-devel',
                    suse: 'sudo zypper install gcc',
                    alpine: 'sudo apk add build-base',
                },
                'https://rust-lang.github.io/rustup/installation/other.html',
            );
        case 'wasm':
            return {
                command: `rustup target add ${WASM_TARGET}`,
                url: 'https://rust-lang.github.io/rustup/cross-compilation.html',
                run: true,
            };
        case 'gh':
            if (os === 'windows')
                return {
                    command: system.winget ? winget('GitHub.cli') : undefined,
                    url: 'https://cli.github.com',
                    run: system.winget,
                };
            if (os === 'macos')
                return {
                    command: system.brew ? 'brew install gh' : undefined,
                    url: 'https://cli.github.com',
                    run: system.brew,
                };
            return linux(
                {
                    debian: 'sudo apt install gh',
                    fedora: 'sudo dnf install gh',
                    arch: 'sudo pacman -S github-cli',
                    suse: 'sudo zypper install gh',
                    alpine: 'sudo apk add github-cli',
                },
                'https://github.com/cli/cli/blob/trunk/docs/install_linux.md',
            );
        case 'gh-auth':
            // It asks questions, so it runs in the person's own terminal.
            return { command: 'gh auth login', url: 'https://cli.github.com/manual/gh_auth_login', run: false };
    }
    throw new Error(`No fix for ${tool}.`);
}

/**
 * What's there and what isn't. `need` lists the checks: git, node, rust (cargo and rustc, with the
 * linker they use), wasm (the wasm32 target, never required) and gh (installed and signed in).
 * Returns `found` (such as "Rust 1.99.0") and `problems`, each a `message` with its fix (`fixFor`),
 * `id` and whether it's `optional`.
 */
export function checkPrerequisites({
    need = ['git', 'node', 'rust'],
    nodeVersion = process.versions.node,
    nodeVersions = NODE_VERSIONS,
    rustVersion = RUST_VERSION,
    system = detectSystem(),
    run = probe,
    env = process.env,
} = {}) {
    const found = [];
    const problems = [];
    const problem = (id, tool, message, extra = {}) =>
        problems.push({ id, message, ...fixFor(tool, system, env), optional: false, ...extra });

    if (need.includes('git')) {
        const git = versionOf(run('git', ['--version']));
        if (git) found.push(`git ${git.join('.')}`);
        else problem('git', 'git', "git isn't installed.");
    }

    if (need.includes('node')) {
        const node = versionOf(nodeVersion);
        if (satisfies(node, nodeVersions)) found.push(`Node ${node.join('.')}`);
        else
            problem(
                'node',
                'node',
                `Node ${node.join('.')} is too old: the CMS needs Node ${describeRange(nodeVersions)}.`,
                {
                    restart: true,
                },
            );
    }

    if (need.includes('rust') || need.includes('wasm')) {
        const rustup = run('rustup', ['--version']) !== null;
        const rustc = run('rustc', ['-vV']);
        const cargo = run('cargo', ['--version']);
        const host = /^host: (.+)$/m.exec(rustc ?? '')?.[1]?.trim();
        const version = rustc !== null && cargo !== null ? versionOf(rustc) : null;
        if (need.includes('rust')) {
            if (!version) {
                if (rustup) problem('rust', 'rust-toolchain', 'rustup is installed but has no Rust toolchain to use.');
                else problem('rust', 'rust', "Rust isn't installed: there's no cargo on the PATH.");
            } else if (!atLeast(version, rustVersion)) {
                const old = `Rust ${version.join('.')} is too old: the CMS needs ${rustVersion} or newer (edition 2024).`;
                if (rustup)
                    problem('rust', 'rust-update', old, {
                        note: 'If that leaves it old, your default toolchain is pinned: rustup default stable',
                    });
                else
                    problem(
                        'rust',
                        'rust',
                        `${old} Rust from the system's packages lags behind, so install it with rustup.`,
                    );
            } else {
                found.push(`Rust ${version.join('.')}`);
            }

            const linker = linkerMissing({ system, host, run, env });
            if (linker) problem('linker', 'linker', linker);
        }

        if (need.includes('wasm') && version && rustup) {
            const targets = run('rustup', ['target', 'list', '--installed']) ?? '';
            if (!targets.split(/\s+/).includes(WASM_TARGET)) {
                problem(
                    'wasm',
                    'wasm',
                    `The ${WASM_TARGET} target isn't installed: plugins and the plugins module's tests build for it.`,
                    {
                        optional: true,
                    },
                );
            }
        }
    }

    if (need.includes('gh')) {
        const gh = versionOf(run('gh', ['--version']));
        if (!gh) problem('gh', 'gh', "The GitHub CLI (gh) isn't installed: it makes the site's repository.");
        else if (run('gh', ['auth', 'status']) === null)
            problem('gh-auth', 'gh-auth', "The GitHub CLI isn't signed in to GitHub.");
        else found.push(`GitHub CLI ${gh.join('.')}`);
    }

    return { found, problems };
}

/** Why Rust can't link programs on this system, or nothing when it can. */
function linkerMissing({ system, host, run, env }) {
    if (system.os === 'windows') {
        if (host && !host.endsWith('-msvc')) return undefined;
        const vswhere = join(env['ProgramFiles(x86)'] ?? '', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
        const tools = run(vswhere, [
            '-latest',
            '-products',
            '*',
            '-requires',
            'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
            'Microsoft.VisualStudio.Component.VC.Tools.ARM64',
            '-requiresAny',
            '-property',
            'installationPath',
        ]);
        return tools
            ? undefined
            : "Rust needs Visual Studio's C++ build tools to link programs, and they aren't installed.";
    }
    if (system.os === 'macos') {
        return run('xcode-select', ['-p'])
            ? undefined
            : "Rust needs Apple's command line tools to link programs, and they aren't installed.";
    }
    return run('cc', ['--version']) ? undefined : "Rust needs a C compiler (cc) to link programs, and there isn't one.";
}

/**
 * Where installers put tools without the open terminal knowing yet: rustup's ~/.cargo/bin, and
 * Git, the GitHub CLI and Homebrew's usual folders.
 */
export function knownPaths({ os, env = process.env, home = homedir() }) {
    const dirs = [join(env.CARGO_HOME || join(home, '.cargo'), 'bin')];
    if (os === 'windows') {
        const programs = env.ProgramFiles ?? 'C:\\Program Files';
        dirs.push(join(programs, 'Git', 'cmd'), join(programs, 'GitHub CLI'));
    }
    if (os === 'macos') dirs.push('/opt/homebrew/bin', '/usr/local/bin');
    return dirs;
}

/** Puts the known folders that exist but aren't on the PATH at its front, and returns them. */
export function addKnownPaths({ os, env = process.env, home = homedir(), exists = existsSync }) {
    const same = (a, b) => (os === 'windows' ? a.toLowerCase() === b.toLowerCase() : a === b);
    const trim = (dir) => dir.replace(/[\\/]+$/, '');
    const current = (env.PATH ?? '').split(delimiter).map(trim);
    const added = knownPaths({ os, env, home }).filter(
        (dir) => exists(dir) && !current.some((entry) => same(entry, trim(dir))),
    );
    if (added.length > 0) env.PATH = [...added, env.PATH].filter(Boolean).join(delimiter);
    return added;
}

/** A problem as lines to show: what's wrong, then what to run or read. */
export function describe(problem) {
    const lines = [problem.message];
    if (problem.command) lines.push(`  Run: ${problem.command}`);
    if (problem.note) lines.push(`  ${problem.note}`);
    lines.push(problem.command ? `  More: ${problem.url}` : `  Get it from ${problem.url}`);
    return lines.join('\n');
}

/**
 * Checks, and makes sure what's required is there before going on. In a terminal it offers to run
 * each fix that's safe to run here (asking first, never installing silently), and otherwise waits
 * while the person fixes things in another terminal. Without one (`interactive` false: --yes, CI or
 * no terminal) it lists what's missing and exits with 1. Returns the folders it put on the PATH.
 * `skip` names a way to go on without what's missing (such as no GitHub repository): choosing it
 * returns null. `execute` runs a fix (and says whether it worked); the rest is for `checkPrerequisites`.
 */
export async function ensurePrerequisites({
    prompts: p,
    interactive,
    rerun,
    skip,
    execute = (command) => spawnSync(command, { shell: true, stdio: 'inherit' }).status === 0,
    ...options
}) {
    const system = options.system ?? detectSystem(options.run);
    const tried = new Set();
    const added = [];
    let shown = '';
    for (;;) {
        added.push(...addKnownPaths({ os: system.os, env: options.env, exists: options.exists }));
        const { found, problems } = checkPrerequisites({ ...options, system });
        if (problems.length === 0) {
            if (found.length > 0) p.log.success(`Found ${found.join(', ')}.`);
            return added;
        }
        const ids = problems.map((problem) => problem.id).join();
        if (ids !== shown) {
            for (const problem of problems) (problem.optional ? p.log.warn : p.log.error)(describe(problem));
            shown = ids;
        }
        const required = problems.filter((problem) => !problem.optional);

        if (!interactive) {
            if (required.length === 0) return added;
            p.log.error(`Install ${required.length > 1 ? 'these' : 'it'}, then run ${rerun} again.`);
            process.exit(1);
        }
        const restart = required.find((problem) => problem.restart);
        if (restart) {
            p.cancel(`Then open a new terminal and run ${rerun} again.`);
            process.exit(1);
        }

        const runnable = problems.find((problem) => problem.command && problem.run && !tried.has(problem.id));
        if (runnable) {
            tried.add(runnable.id);
            const yes = await p.confirm({ message: `Run ${runnable.command} now?` });
            if (p.isCancel(yes)) cancel(p);
            if (yes) {
                p.log.step(`Running ${runnable.command}`);
                if (!execute(runnable.command))
                    p.log.warn(`${runnable.command} didn't finish. You can run it yourself instead.`);
                shown = '';
            }
            continue;
        }

        if (required.length === 0) return added;
        const choice = await p.select({
            message: 'Fix that in another terminal, then check again.',
            options: [
                { value: 'check', label: 'Check again' },
                ...(skip ? [{ value: 'skip', label: skip }] : []),
                { value: 'quit', label: 'Quit' },
            ],
        });
        if (p.isCancel(choice) || choice === 'quit') {
            p.cancel(`Run ${rerun} again once ${required.length > 1 ? "they're" : "it's"} installed.`);
            process.exit(1);
        }
        if (choice === 'skip') return null;
        shown = '';
    }
}

function cancel(p) {
    p.cancel('Cancelled.');
    process.exit(130);
}
