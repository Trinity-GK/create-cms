#!/usr/bin/env node
// Starts a new site from the CMS, the way `npm create nuxt` starts a Nuxt app:
//
//   npx github:Trinity-GK/create-cms my-site
//   npx github:Trinity-GK/create-cms my-site --preset blog --modules forms,mcp --repo Trinity-GK/my-site
//
// It checks the tools a site needs first, with the CMS's own checks (its scripts/lib/prerequisites.mjs,
// downloaded at the version being installed), and offers to fix what's missing. Then it clones the
// newest CMS release into a new folder, keeps the CMS as the `upstream` remote (fetch only, so a
// site's changes never go back by mistake), asks for a preset and the modules, makes the site's own
// private GitHub repository, installs the packages and runs the CMS's `npm run setup` (.env,
// modules, build, migrations). Run it again after a failure and it picks up where it stopped.
//
// Options (each is asked for when left out):
//   --preset <name>       minimal, blog, site, headless or everything
//   --modules <a,b>       exactly these modules (and what they require)
//   --repo <owner/name>   the site's GitHub repository; --no-github for none
//   --ref <tag|branch>    the CMS version to start from (default: the newest release)
//   --yes                 ask nothing: take the defaults, and stop with a list of what's missing

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as p from '@clack/prompts';

const CMS_REPO = 'Trinity-GK/crustalis';
const CMS = `https://github.com/${CMS_REPO}.git`;
// The first release whose scripts/lib/prerequisites.mjs create-cms can run.
const OLDEST = 'v2.3.0';

const args = process.argv.slice(2);
const option = (name) => {
    const at = args.indexOf(`--${name}`);
    return at === -1 ? undefined : args[at + 1];
};
const flag = (name) => args.includes(`--${name}`);
const valued = new Set(['--preset', '--modules', '--repo', '--ref']);
const positional = args.filter((arg, index) => !arg.startsWith('--') && !valued.has(args[index - 1]));

if (flag('help') || flag('h')) {
    console.log(
        'Usage: npx github:Trinity-GK/create-cms <folder> [--preset <name>] [--modules <a,b>] [--repo <owner/name>] [--no-github] [--ref <version>] [--yes]',
    );
    process.exit(0);
}

// Every question is asked here, in this process; the CMS's setup gets the answers as options. On
// Windows a child process started after this one has read the keyboard gets no key presses.
const interactive = Boolean(process.stdin.isTTY) && !flag('yes') && !process.env.CI;

p.intro(' Create a site from the CMS ');

let preset = option('preset');
if (preset !== undefined && !/^[a-z-]+$/.test(preset)) stop(`"${preset}" isn't a preset name.`);
let modules = option('modules');
if (modules !== undefined && !/^[a-z0-9_,]*$/.test(modules)) stop(`"${modules}" isn't a list of module names.`);
let repo = option('repo');
if (repo !== undefined && !/^[\w.-]+\/[\w.-]+$/.test(repo)) stop(`"${repo}" isn't owner/name.`);
let ref = option('ref');
if (ref !== undefined && !/^[\w][\w./-]*$/.test(ref)) stop(`"${ref}" isn't a version, tag or branch.`);

const name =
    positional[0] ??
    (interactive
        ? answer(
              await p.text({
                  message: 'Where should the new site go?',
                  placeholder: 'my-site',
                  defaultValue: 'my-site',
                  validate: (value) => folderProblem(resolve(value || 'my-site')),
              }),
          )
        : stop('Give the folder for the new site: npx github:Trinity-GK/create-cms my-site'));
const dir = resolve(name);
const problem = folderProblem(dir);
if (problem) stop(problem);
const rerun = `npx github:Trinity-GK/create-cms ${name}`;
const resuming = existsSync(join(dir, '.git'));
if (resuming) p.log.info(`${name} was started before: picking up where it stopped.`);

// A new site starts from the newest release, not from main, which holds the work in progress.
if (!resuming && ref === undefined) {
    ref = await newestRelease();
    p.log.info(`Starting from the CMS ${ref}, its newest release. Choose another with --ref.`);
}
const { detectSystem, ensurePrerequisites } = await cmsPrerequisites();
const system = detectSystem();
const pathAdded = await ensurePrerequisites({
    prompts: p,
    interactive,
    rerun,
    need: ['git', 'node', 'rust'],
    system,
});

// The site's own repository, if it doesn't have one yet: asked before the clone, which takes a while.
const origin = remotes(dir).origin;
const hasRepo = origin !== undefined && origin !== CMS;
if (hasRepo || flag('no-github')) {
    repo = undefined;
} else if (repo === undefined && interactive) {
    repo = answer(await p.confirm({ message: 'Make a private GitHub repository for the site?' })) ? '' : undefined;
}
if (repo !== undefined) {
    const ready = await ensurePrerequisites({
        prompts: p,
        interactive,
        rerun,
        skip: 'Go on without a GitHub repository',
        need: ['gh'],
        system,
    });
    if (ready === null) repo = undefined;
    else pathAdded.push(...ready);
}
if (repo === '') {
    const owner = spawnSync('gh api user -q .login', { shell: true, encoding: 'utf8' }).stdout?.trim();
    repo = answer(
        await p.text({
            message: 'Its name, as owner/name',
            initialValue: owner ? `${owner}/${basename(dir)}` : '',
            validate: (value) => (/^[\w.-]+\/[\w.-]+$/.test(value ?? '') ? undefined : 'Use owner/name.'),
        }),
    );
}

if (!resuming) {
    await work('Cloning the CMS', `Cloned the CMS into ${name}`, () =>
        exec('git', ['clone', ...(ref ? ['--branch', ref] : []), CMS, dir]),
    );
}
if (remotes(dir).upstream === undefined) {
    await work('Keeping the CMS as the upstream remote', 'The CMS is the upstream remote (fetch only)', async () => {
        await exec('git', ['remote', 'rename', 'origin', 'upstream'], dir);
        await exec('git', ['remote', 'set-url', '--push', 'upstream', 'DISABLED'], dir);
        // A release is a tag, so the clone has no branch: the site's own work goes on its main.
        if ((await exec('git', ['branch', '--show-current'], dir)).trim() !== 'main') {
            await exec('git', ['switch', '-c', 'main'], dir);
        }
    });
}

// The presets and modules come from the CMS just cloned, so they match its version.
const lib = (file) => import(pathToFileURL(join(dir, 'scripts', 'lib', file)).href);
const { PRESETS } = await lib('presets.mjs');
const { available, manifest } = await lib('modules.mjs');
if (preset !== undefined && !PRESETS[preset]) {
    stop(`There's no preset "${preset}". Choose one of: ${Object.keys(PRESETS).join(', ')}.`);
}

if (modules === undefined && interactive) {
    preset ??= answer(
        await p.select({
            message: 'Which preset should the site start from?',
            initialValue: 'site',
            options: Object.entries(PRESETS).map(([value, { description }]) => ({
                value,
                label: value,
                hint: description,
            })),
        }),
    );
    const all = available(dir);
    modules = answer(
        await p.multiselect({
            message: 'Which modules? You can add or remove them later too.',
            required: false,
            initialValues: PRESETS[preset].modules.includes('*') ? all : PRESETS[preset].modules,
            options: all.map((value) => {
                const { description, requires = [] } = manifest(dir, value);
                return {
                    value,
                    label: value,
                    hint: `${description}${requires.length ? ` Brings ${requires.join(', ')}.` : ''}`,
                };
            }),
        }),
    ).join(',');
}

if (repo) {
    await work(`Making ${repo} on GitHub`, `Made https://github.com/${repo}`, () =>
        exec('gh', ['repo', 'create', repo, '--private', '--source', '.', '--remote', 'origin', '--push'], dir),
    );
} else if (hasRepo) {
    // A run that stopped after making the repository may not have pushed to it.
    const spin = p.spinner();
    spin.start(`Pushing to ${origin}`);
    try {
        await exec('git', ['push', '--quiet', '-u', 'origin', 'HEAD'], dir);
        spin.stop(`Pushed to ${origin}`);
    } catch {
        spin.stop(`Couldn't push to ${origin}; push later with git push -u origin main`);
    }
}

await work('Installing packages', 'Installed packages', () => exec('npm', ['install', '--no-audit', '--no-fund'], dir));

// In this terminal rather than behind a spinner, so cargo's progress shows during the long first build.
p.log.step('Setting up the site with npm run setup. The first build takes several minutes; its progress shows below.');
const setupArgs = ['run', 'setup', '--', '--yes', ...(preset ? ['--preset', preset] : [])];
if (modules !== undefined) setupArgs.push('--modules', modules);
const setup =
    process.platform === 'win32'
        ? spawnSync(['npm', ...setupArgs].join(' '), { cwd: dir, stdio: 'inherit', shell: true })
        : spawnSync('npm', setupArgs, { cwd: dir, stdio: 'inherit' });
if (setup.status !== 0) {
    stop(
        `Setup stopped. Fix what's above, then run ${rerun} again (or cd ${name} && npm run setup): it picks up where it stopped.`,
    );
}

const newTerminal = pathAdded.length ? 'Open a new terminal (for the PATH), then ' : '';
p.outro(
    `Done. ${newTerminal}cd ${name}, and run cargo run -- user:create-admin and npm run dev. CMS updates: npm run cms:update.`,
);

/** The newest CMS release's tag, from GitHub; stops when it can't be found. */
async function newestRelease() {
    try {
        const response = await fetch(`https://api.github.com/repos/${CMS_REPO}/releases/latest`, {
            headers: { accept: 'application/vnd.github+json' },
        });
        if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
        return (await response.json()).tag_name;
    } catch (error) {
        stop(
            `Couldn't find the newest CMS release (${error.cause?.message ?? error.message}). Check the connection, or name a version with --ref.`,
        );
    }
}

/**
 * The CMS's own prerequisite checks, for the version the site starts from: from the folder when a
 * stopped run already cloned it, otherwise downloaded at `ref`. They import only Node's own modules,
 * so they run before anything is cloned or installed.
 */
async function cmsPrerequisites() {
    const cloned = join(dir, 'scripts', 'lib', 'prerequisites.mjs');
    if (existsSync(cloned)) return import(pathToFileURL(cloned).href);
    ref ??= await newestRelease();
    const url = `https://raw.githubusercontent.com/${CMS_REPO}/${ref}/scripts/lib/prerequisites.mjs`;
    let response;
    try {
        response = await fetch(url);
    } catch (error) {
        stop(`Couldn't download the CMS's checks (${error.cause?.message ?? error.message}). Check the connection.`);
    }
    if (response.status === 404) {
        stop(`The CMS has no version "${ref}" that create-cms can start from. Choose ${OLDEST} or newer, or main.`);
    }
    if (!response.ok) stop(`Couldn't download ${url}: GitHub answered ${response.status}.`);
    const code = Buffer.from(await response.text()).toString('base64');
    return import(`data:text/javascript;base64,${code}`);
}

/** Why the folder can't hold the new site, or nothing when it can: new, empty, or started before. */
function folderProblem(folder) {
    if (!existsSync(folder) || readdirSync(folder).length === 0) return undefined;
    const { upstream, origin } = remotes(folder);
    if (upstream === CMS || origin === CMS) return undefined;
    return `${folder} already exists and isn't a site started from the CMS. Choose another folder.`;
}

/** The folder's git remotes and their addresses, read from .git/config without git. */
function remotes(folder) {
    let config;
    try {
        config = readFileSync(join(folder, '.git', 'config'), 'utf8');
    } catch {
        return {};
    }
    return Object.fromEntries(
        [...config.matchAll(/^\[remote "([^"]+)"\]\s*$([^[]*)/gm)].map(([, remote, body]) => [
            remote,
            /^\s*url\s*=\s*(.+?)\s*$/m.exec(body)?.[1],
        ]),
    );
}

/** The prompt's answer, or a clean exit when it was cancelled with Ctrl-C. */
function answer(value) {
    if (p.isCancel(value)) {
        p.cancel('Cancelled.');
        process.exit(130);
    }
    return value;
}

/** Runs `task` behind a spinner; on failure, shows the output it hid and stops. */
async function work(doing, done, task) {
    const spin = p.spinner();
    spin.start(doing);
    try {
        await task();
        spin.stop(done);
    } catch (error) {
        spin.error(`${doing}: failed`);
        if (error.output) p.log.message(error.output.trim().split('\n').slice(-40).join('\n'));
        stop(`${error.message} Fix what's above, then run ${rerun} again: it picks up where it stopped.`);
    }
}

/** Runs a command, collecting its output for when it fails. */
function exec(command, commandArgs, cwd = process.cwd()) {
    return new Promise((done, failed) => {
        // npm is a .cmd script on Windows, which only starts through a shell, so it gets one command
        // line (its arguments here are fixed words). The rest run directly, so paths stay whole.
        const child =
            process.platform === 'win32' && command === 'npm'
                ? spawn([command, ...commandArgs].join(' '), { cwd, shell: true })
                : spawn(command, commandArgs, { cwd });
        let output = '';
        child.stdout?.on('data', (chunk) => (output += chunk));
        child.stderr?.on('data', (chunk) => (output += chunk));
        child.on('error', (error) => {
            const missing =
                error.code === 'ENOENT' ? `${command} isn't installed or isn't on the PATH.` : error.message;
            failed(Object.assign(new Error(missing), { output }));
        });
        child.on('close', (code) =>
            code === 0
                ? done(output)
                : failed(Object.assign(new Error(`${command} ${commandArgs.join(' ')} failed.`), { output })),
        );
    });
}

function stop(message) {
    p.cancel(message);
    process.exit(1);
}
