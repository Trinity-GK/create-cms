# create-cms

Starts a new site from [Crustalis](https://github.com/Trinity-GK/crustalis), the CMS:

```sh
npx github:Trinity-GK/create-cms my-site
```

It works like `npm create nuxt`, built on the same prompts ([@clack/prompts](https://github.com/bombshell-dev/clack)). It asks for anything you leave out: the folder, whether to make a GitHub repository, a preset, and the modules (the preset's are ticked; space ticks or unticks, Enter confirms). Then:

1. checks the tools a site needs, before any work (see below);
2. clones the newest CMS release into `my-site` (not `main`, which holds the work in progress), keeping it as the `upstream` remote (fetch only);
3. makes the site's own private GitHub repository and pushes to it;
4. runs `npm install` and the CMS's `npm run setup`, which makes `.env`, installs the modules, builds the CMS and runs the migrations. The first build takes several minutes; cargo shows its progress.

It ends with the next commands: `cd my-site`, `cargo run -- user:create-admin` for your first admin, and `npm run dev`. If a step fails, fix what it says and run the same command again: it picks up where it stopped.

| Option | |
| --- | --- |
| `--preset <name>` | `minimal`, `blog`, `site`, `headless` or `everything` |
| `--modules <a,b>` | Exactly these modules (and what they require), instead of choosing |
| `--repo <owner/name>` | The site's GitHub repository |
| `--no-github` | Don't make a GitHub repository |
| `--ref <tag or branch>` | The CMS version to start from, such as `v2.3.0`, or `main` for unreleased work (default: the newest release) |
| `--yes` | Ask nothing: take the defaults, and stop with a list of anything missing |

## What you need

git, Node 22.18+ (or 24.11+, 26+), Rust 1.99+ from [rustup](https://rustup.rs) with the C linker it uses (Visual Studio's C++ build tools on Windows, Apple's command line tools on macOS, a C compiler on Linux), and for the GitHub repository the [GitHub CLI](https://cli.github.com), signed in.

You don't have to check: create-cms does, first. For anything missing or too old it prints the command that fixes it on your system, such as `winget install --id Rustlang.Rustup -e` on Windows, rustup's installer on macOS and Linux, `rustup update`, or `sudo apt install build-essential`, and offers to run it, asking first. It never installs anything without asking. What only you can do, such as `gh auth login`, you run in another terminal, then choose **Check again**; or go on without the GitHub repository. With `--yes`, in CI or without a terminal, it lists what's missing and exits with 1.

The checks are the CMS's own, [scripts/lib/prerequisites.mjs](https://github.com/Trinity-GK/crustalis/blob/main/scripts/lib/prerequisites.mjs), which `npm run setup` also uses: create-cms downloads that file at the version it installs, so the checks always match it. It can start sites from v2.3.0, the first release with that file. `npm test` runs the tests; some of them need the network.

To take in CMS updates later: `npm run cms:update`, then `npm run ci`.

## License

create-cms is released under the [MIT License](LICENSE). Copyright © 2026 Trinity G.K.
