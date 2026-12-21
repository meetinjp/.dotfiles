# .dotfiles

Personal Ubuntu desktop and development configuration, managed with GNU Stow.
The desktop uses niri, Noctalia, and Ghostty. Shared terminal tools also have a
macOS profile. Borrow individual packages or adapt a profile to your machine.

## Install configurations

Install prerequisites, then clone without sudo:

```sh
sudo apt install git stow python3
git clone https://github.com/meetinjp/.dotfiles.git ~/.dotfiles
cd ~/.dotfiles
git submodule update --init nvim/.config/nvim
./install.sh --dry-run
./install.sh
```

The default `core` profile links configurations only. It does not install
software, use sudo, authenticate accounts, or enable services. Existing files
that conflict are preserved; resolve them before applying the profile.

Choose individual packages instead:

```sh
./install.sh --dry-run zsh tmux
./install.sh zsh tmux
./install.sh --delete zsh tmux
```

`--delete` removes managed links, not source files. It does not restore earlier
personal configurations or reverse separately requested setup tasks.

## Profiles

| Profile | Contents |
| --- | --- |
| `core` | Ghostty, Neovim, Prettier, ripgrep, Starship, tmux, zsh |
| `desktop` | Core plus Linux helpers, Herdr New Task, niri, kanshi, user units |
| `macos` | Core plus Ruby configuration |
| `agents` | Personal Claude skills; shared Caveman setup is separate |

Profile package lists live in [profiles/](profiles/). App directories mirror
paths under your home directory. For example, `tmux/.config/tmux/tmux.conf`
becomes `~/.config/tmux/tmux.conf`. The checkout may live outside `~/.dotfiles`.

## Ubuntu desktop

Read [Ubuntu setup](ubuntu/README.md), review
[niri host preferences](niri/.config/niri/host.kdl) and
[display profiles](kanshi/.config/kanshi/config), then preview:

```sh
./install.sh --profile desktop --dry-run
./install.sh --profile desktop
```

The current Ubuntu-derived machine is verified. Stock Ubuntu 24.04 needs newer
Qt packages for the pinned Noctalia shell; provisioning checks this first.
Existing hardware drivers, display managers, and power policy remain OS-owned.

### Herdr Desktop

For a fresh Linux x86_64 workstation, run `./scripts/herdr/provision.py` as your
desktop user. Requires Python 3.11+, Bash, Git, GNU Stow, curl, tar, patch,
a C linker, Rust 1.88+ and Cargo (tested with Rust 1.96). Use a temporary
directory that allows execution. Set `TMPDIR=/var/tmp` if needed. This
explicit installer verifies SHA-256 for Herdr Desktop 0.1.21 and Core 0.1.23,
installs under `~/.local`, links the mod and adds a desktop menu entry. Keep
the checkout in place. Install and sign in to your preferred agent separately.
Existing settings and unrelated keybindings stay intact. The original manual
launcher is backed up as `herdr-start.pre-dotfiles` if migrated. Conflicting
files stop provisioning. Use the default Herdr config directory.

Open **Herdr** from the desktop menu or run `~/.local/bin/herdr-start`.
On first launch the helper binds `Ctrl+Shift+A` after Herdr generates its
keymap. New installations start with the Changes panel available, telemetry
and sounds disabled. If setup fails, inspect `~/.config/herdr-app/dotfiles.log`
and reopen the app to retry. Linking alone skips provisioning.

Provisioning includes Takt 0.3.0 and its official desktop panel. First launch
copies the shipped main layout into `main-accounts` with a resizable Accounts
sidebar. Switch layouts with `Ctrl+Shift+L`. This personal copy keeps your edits
across upgrades. Takt checks usage using existing provider logins. Its meters
show plan limits, not invoices. Setup leaves shell hooks, workers, scheduling
and MCP configuration alone.

In `main-accounts`, click **+** beside **Spaces** or press `Ctrl+Shift+N`
and choose a local project folder. The project opens on Herdr's built-in
**Agents** tab. Priority sorting is the default and covers all projects.
Selecting an open folder reuses its space. Press `Ctrl+Shift+A` from the
dashboard to start a task in a separate worktree, or `Ctrl+Shift+T` for
a shell. The command palette's **New space** still opens a regular terminal.
This behavior uses a private copy of Herdr's Spaces sidebar. Only the
temporary shell created for a new project is closed, after the Agents
tab appears and Herdr reports the shell itself in the foreground.

On first launch the installer also opens a local **Monitor** space running
`abtop --mouse` unless one already exists. Closing the window keeps terminals
running. Press `q` in the monitor to stop it. Run `abtop --mouse` in the
Monitor tab to restart it. Process termination is manual. Avoid uppercase
`X` unless you intend to terminate all eligible orphan listeners.

The installer verifies the abtop 0.5.5 source archive, applies the
[local Rust patches](scripts/herdr/abtop) in order and runs a locked Cargo
release build with two jobs by default (override with `CARGO_BUILD_JOBS`).
`no-summaries.patch` disables sending session text to Claude for summaries
and blocks the upstream self-updater. `codex-linux.patch` adds Linux Codex
session detection, shared host accounting, process and port tracking, and
safer process controls. The monitor still displays local session text.
Shared host CPU and memory cannot be attributed to individual sessions.
The installer records the build digest under `~/.local/share/abtop` and
reuses matching builds. A stock binary would undo the privacy changes.

The `herdr` package links the New Task window for an existing Herdr Desktop
installation. Open the command palette with `Ctrl+Shift+P` and select **New Task**.
Choose a local repository and Claude Code or Codex. Describe the task, paste a
Trello card link, or leave the input empty with all optional requests off
for an interactive session. With empty input and optional requests enabled,
the agent receives those requests as its first task.

When a remote terminal has focus, choose a local folder manually. **Start Task**
stays disabled until Herdr finds a local repository with a usable base commit.
For local terminals, New Task reads the foreground process's directory from
Linux `/proc` on opening and checks it again before checkout. If the directory
changes or cannot be verified, use **Choose folder**. Manual selections stay
independent of the terminal. For both selection methods, New Task checks
which repository owns the selected folder again before checkout. If a
subfolder became a separate repository, select it again to confirm the target.

Projects under `~/work/` default to Codex, including when `~/work` is a
symlink. Selecting a primary checkout through a symlink under `~/work/`
also selects Codex when Herdr supplies that path through the picker or space.
A work space's symlink applies while the terminal stays inside its target
directory, including nested repositories.
Linked worktrees follow the physical location of the primary checkout.
Other projects default to Claude Code.
For submodules, the default follows the outermost superproject's primary
checkout. You can change the agent before launching.

**Start Task** creates a branch and a worktree from the displayed base commit,
then launches the agent in a new space. The primary checkout is the default
base, even from a linked worktree. If the primary branch has no commits,
New Task uses the current linked checkout's commit when available.
Uncommitted edits stay in their checkout.
Hover over a base to see the full branch name and short commit ID.
New Task rechecks the selected branch and commit before each checkout attempt.
If either changes, review the updated base and press **Start Task** again.
If no usable base remains, New Task clears the selection. Choose a repository
with a commit to enable **Start Task** again.
Branch names use the description or the card URL. New Task adds a numeric
suffix for names held by local branches, worktrees without a first commit,
or remote-tracking branches. It reads local refs again before checkout and
uses Git's fetch mappings and each remote's exclusions to recover upstream names.
Branch discovery uses only local refs. Fetch first if you need the latest
names from GitHub. During checkout, Git may fetch missing objects in a partial clone.
After scanning refs, New Task rechecks worktree ownership and dangling branch
aliases. Git runs these checks and checkout creation as separate operations.
If a branch such as `fix` blocks `fix/login`, the window uses `fix-login`.
When remote names overlap, New Task reserves every matching branch name.
After three naming conflicts, review the suggested name and press **Start Task**
again. New Task rechecks the aliases it found before retrying.
The optional switches add instructions for the agent to carry out.
Trello access requires the selected agent's MCP connection.

New checkouts use Herdr's `worktrees.directory` setting (default
`~/.herdr/worktrees`). The project folder includes a short suffix derived
from the primary checkout path to distinguish repositories with the same name.
With `--separate-git-dir`, Git may only report the metadata location from a
linked checkout. New Task uses Git's listed path for the suffix. Check the
selected agent when the displayed path points to the metadata directory.
Existing worktrees stay in place. New Task skips occupied paths, including
folders reserved by open spaces or renamed branches. It claims the new
directory with `mkdir` and uses GNU `find` to check that the same directory
is still empty before calling Git. If checkout fails without registering a
worktree, New Task only tries to remove its unchanged, empty directory.
During startup, Escape
and outside clicks leave the window open. The New Task shortcut can still
force it closed while Git continues. If that happens, check the path in the
warning and the sidebar before starting another task.

If Git reports an error after creating a checkout, inspect the output before
choosing **Launch anyway**. Closing the window keeps the worktree.
New Task shows **Close** only if Git leaves a branch without a checkout,
reports a conflict for a registered worktree or leaves it `locked initializing`.
The same applies when Git cannot verify the branch or worktree after a failed
checkout. Inspect the branch and `git worktree list --porcelain` before
starting again. New Task never deletes either.

New Task checks the selected CLI in the original terminal and checkout
for four consecutive samples with the same foreground process ID.
Some Codex builds hide their working directory from Herdr. When Herdr
reports Codex status but omits foreground details, New Task checks the
terminal shell's live foreground process group through `/proc`. It must
belong to a running Codex child on the same terminal. Only in this case
can the shell's working directory stand in for an unreadable agent directory.
Once New Task identifies the terminal, Herdr names its tab automatically
so the tab shows the shell again when the agent exits.
Startup checks cannot verify sign-in or task acceptance. If startup is unconfirmed,
check the terminal first.
**Check again** focuses the original agent's pane if it finds the agent
running. It works even if the original CLI is no longer installed and never
sends another task.
Only choose **Resend task** after confirming the first launch failed. A shell
may still be starting the agent. You can switch providers before resending.
New Task checks the repository, checkout path, branch and commit again.
It uses GNU `stat` to identify the worktree directory and its `.git` file.
If the checkout was replaced or cannot be identified, inspect it manually.
Before each launch, including **Retry launch**, **Launch anyway** and
**Resend task**, New Task checks local processes through `/proc`. This includes
parked agents and subagents without panes. A stopped agent in the checkout
still blocks a launch because it can resume. If the live directory is
unavailable, New Task uses Herdr's last foreground directory or the terminal's
starting directory.

If Herdr reports a new worker or a changed process ID or directory during
verification, New Task rechecks the affected workers and verifies the checkout
again. If those details keep changing, it pauses for a manual retry. If HEAD
changed, review the displayed commit IDs and choose **Check again** before
resending.

For direct access, add `"ctrl-shift-a": "mod.open:new-task"` to the `global`
section of the local `~/.config/herdr-app/keys.json`. Herdr keeps customized
keymaps across updates, so review new default shortcuts after upgrading.

Herdr runs the included `main.js` directly. Only contributors need TypeScript.
After linking the package and starting Herdr Desktop, edit
[`scripts/herdr/main.ts`](scripts/herdr/main.ts) and run
`./scripts/herdr/build.sh` with `tsc` on your PATH. Add `--watch` to rebuild
on save or `--noEmit` to check types only. The build uses the installed
mod's generated API declarations. Keep the TypeScript source and generated
`herdr/.config/herdr-app/mods/new-task/main.js` together in commits.

Run `herdr-app check ~/.config/herdr-app/mods/new-task` and open **New Task**
in Herdr to verify the window after rebuilding. With Node.js and TypeScript
installed, `./scripts/check.sh` compares the generated mod with a fresh build.
On Linux it also tests the mod against disposable Git repositories. CI uses TypeScript 6.0.3
and skips type checking because Herdr's native declarations are local.

## Optional setup

- [Ubuntu software provisioning](ubuntu/README.md): explicit package installation.
- [macOS prerequisites](docs/macos.md): Homebrew and the `macos` profile.
- `./setup.sh git`: identity configuration that preserves unrelated Git settings.
- `./setup.sh keys`: GPG signing and SSH-over-GPG; private keys remain outside Git.
- `./setup.sh system`: optional keyboard, locale, login-shell, and system preferences.
- [Agent tools](agent-skills/README.md): shared skills and Codex/Claude preferences.
- [Noctalia settings and sleep protection](noctalia/README.md): separately enabled.
- [Proton Drive](scripts/proton-drive/README.md): deliberate two-way folder sync.
- [OneDrive](scripts/onedrive/README.md): two-way sync for one work folder.

## Maintain

For checks, initialize all submodules with `git submodule update --init --recursive`,
then run `./scripts/check.sh` before committing. CI runs shell checks and isolated
Python integration tests; it does not provision a complete desktop. See
[maintenance](docs/maintenance.md) for updates, conflicts, and machine-local data.

Neovim, Caveman, and i-have-adhd are pinned upstream submodules. Initialize only
the modules you use, or run `git submodule update --init --recursive` for all.

[MIT license](LICENSE). Third-party submodules retain their own licenses.
