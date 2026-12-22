# Herdr Desktop

Open a project in its own space. Git tasks get a branch and worktree.
Tasks outside Git open Codex or Claude Code in a new tab sharing the original files.

## Install on Linux x86_64

You need Python 3.11+, Bash, Git, GNU Stow, curl, tar, patch, a C linker,
Rust 1.88+ and Cargo (tested with Rust 1.96). If your temporary directory
blocks execution, set `TMPDIR=/var/tmp`.

Run the installer from the repository root as your desktop user.

```sh
./scripts/herdr/provision.py
```

The installer verifies SHA-256 for Herdr Desktop 0.1.21 and Core 0.1.23,
installs under `~/.local`, links the mods and adds a desktop menu entry. Keep
the checkout in place. Install and sign in to your preferred agent separately.
Existing settings and unrelated keybindings stay intact. The original manual
launcher is backed up as `herdr-start.pre-dotfiles` if migrated. Conflicting
files stop provisioning. Use the default Herdr config directory.

Open **Herdr** from the desktop menu or run `~/.local/bin/herdr-start`.
On first launch the helper binds `Ctrl+Shift+A` for New Task, `Ctrl+Shift+D` for
the Agents dashboard and `Ctrl+Shift+M` for Monitor. New installations start with the Changes panel available, telemetry
and sounds disabled. If setup fails, inspect `~/.config/herdr-app/dotfiles.log`
and reopen the app to retry. Linking alone skips provisioning.

Provisioning includes Takt 0.3.0 and its official desktop panel. First launch
copies the shipped main layout into `main-accounts` with a resizable Accounts
sidebar. Switch layouts with `Ctrl+Shift+L`. This personal copy keeps your edits
across upgrades. Takt uses existing provider logins to show subscription
usage and limits. It does not show charges. Setup leaves shell hooks, workers,
scheduling and MCP configuration alone.

### Existing installation

`./install.sh herdr` links the New Task, Finish task and Monitor mods and the
Herdr Color Shapes font. Reopen Herdr to load the font. Open the command palette
with `Ctrl+Shift+P` and select **New Task**. For a shortcut, add
`"ctrl-shift-a": "mod.open:new-task"` to the `global` section of
`~/.config/herdr-app/keys.json`. Herdr keeps customized keymaps across updates,
so review new default shortcuts after upgrading.

To upgrade an installation with a separate Monitor space, run
`./scripts/herdr/provision.py` to install or verify the patched abtop build.
With Herdr running, run `python3 -c 'from scripts.herdr.first_run import bind_monitor; bind_monitor()'`
from the repository root. Quit the old abtop with `q` and close its tab.

To update an existing `main-accounts` sidebar, link the mods first.
If the old project picker creates an Agents tab, move the old
`~/.config/herdr-app/mods/project-side` directory outside `mods` as a backup
before regenerating it. Run this from the repository root with Herdr open.

```sh
python3 -c 'from scripts.herdr.first_run import project_sidebar, bind_dashboard; project_sidebar(); bind_dashboard()'
```

In existing projects with only an Agents tab, open a terminal with
`Ctrl+Shift+T` before closing the old tab.

The expanded sidebar groups local projects by folder. **Work** covers
`~/work`, **Personal** covers `~/personal`, and **Other** holds the rest.
Tasks and their worktree menu actions stay tied to the original checkout.
Branch labels follow the terminal and show the repository when you switch projects.
Click a heading to collapse or expand it. Herdr remembers each choice.
Drag to reorder within a group. The compact sidebar and keyboard shortcuts
keep Herdr's underlying space order. The Agents list stays global.

Right-click a project space and choose **Color** to pick from 18 swatches.
Existing colors stay assigned. The sidebar gives new spaces a least-used color.

## Start a task

1. In `main-accounts`, click **+** beside **Spaces** or press `Ctrl+Shift+N`.
   Choose a local project folder. Selecting an open folder reuses its space.
2. From the project terminal, press `Ctrl+Shift+A`. Choose Claude Code or Codex.
3. Describe the task or paste a Trello card link. For an interactive session,
   leave the input blank and turn off all optional requests.
4. Review the base commit and branch or the shared folder, then select **Start Task**. Optional
   requests go to the agent even when the description is blank. Trello access
   requires the selected agent's MCP connection.

### Trello

Right-click a local project space and choose **Enable Trello**. Herdr saves
this preference locally. It starts off for each project and applies to all
its Git worktrees. Choose **Disable Trello** in the same menu to hide it.

**Create Trello card** appears as soon as New Task loads an enabled project.
Type a description to activate the button. Select it for each task where you
want the agent to check for duplicates and create a card if needed.
Pasting a card URL by itself works in any project and disables creation.

### Shared folders

Outside a Git repository, **New Task** shows **Shared folder**. The agent
works directly in the displayed folder. Herdr creates no copies or branches.
Herdr reuses an open local space for that folder, including one opened
through a symlink. After `cd` into a subfolder,
it can reuse the project space. Outside the project it creates a local space
if the folder has none. If the folder is replaced before launch, select it again.
Avoid having multiple agents edit the same files at once.

Check the new tab for startup errors, as you would with the **+** menu.
Exit the agent and close its tab when done. Your files stay in place.
**Finish task** applies only to worktrees.

### Git projects

New project spaces open a shell in the selected folder. Use it to inspect
`git status`, update a clean default branch with `git pull --ff-only` and
review merged work. Keep task edits, dependency installs, tests and dev
servers in their own worktrees. Press `Ctrl+Shift+T` for another shell.

## Finish a task

1. Save your changes and stop agents, servers and other writers. Check **Monitor** (`Ctrl+Shift+M`)
   for background processes. Keep the worktree and branch idle during cleanup.
2. Right-click the task in the project sidebar and choose **Finish task**.
   Verify the folder and branch or detached commit. The dialog counts files in
   `node_modules` and `dist` separately. It lists up to 50 ignored paths,
   prioritizing `.env*` files, databases and exports even inside those folders.
   Back up any secrets, exports or other files you need. **Delete all ignored
   files in this worktree** includes every group, even files omitted from the list.
3. Click **Finish task**. Herdr closes the space and its tabs. The helper checks
   the worktree again and runs `git worktree remove` without forcing removal.

Only clean, unlocked local New Task worktrees qualify. Uncommitted changes,
untracked files and unfinished Git operations block cleanup. Manage checkouts
with submodules manually. If removal fails after the tabs close, check
`git worktree list` and use **Open worktree** to reopen a remaining checkout.

The helper runs `git branch -d` only when the task tip is already in the primary
checkout's current local `main` or `master`. Git can still refuse deletion.
Squash merges and stale local branches can leave the task branch in place.
Remote branches stay untouched. Choose **Remove worktree** to keep the branch.
If the first terminal has left the task checkout, return to that checkout
and reopen the menu before removing it.
For a detached worktree, **Finish task** keeps all branches and requires the
commit to be on the primary checkout's current local `main` or `master`.

## Monitor sessions

Press `Ctrl+Shift+D` from any space or choose **Toggle Agents Dashboard**.
The dashboard shows agents across projects, even with the sidebar collapsed.
Click an agent to jump to its pane. Press the shortcut again or `Esc` to dismiss.

Press `Ctrl+Shift+M` or choose **Toggle Monitor** in the command palette.
The overlay starts one local `abtop --mouse` terminal shared across projects.
Press the shortcut again, click **Hide** or click outside to hide it.
Monitoring continues in the background, even after closing the Herdr window.
Press `q` in Monitor to stop abtop. Opening Monitor again restarts it.
Process termination is manual. Avoid uppercase
`X` unless you intend to terminate all eligible orphan listeners.

The installer verifies the abtop 0.5.5 source archive, applies the
[local Rust patches](../scripts/herdr/abtop) in order and runs a locked Cargo
release build with two jobs by default (override with `CARGO_BUILD_JOBS`).
`no-summaries.patch` disables sending session text to Claude for summaries
and blocks the upstream self-updater. `codex-linux.patch` adds Linux Codex
session detection, shared host accounting, process and port tracking, and
safer process controls. The monitor still displays local session text.
Shared host CPU and memory cannot be attributed to individual sessions.
The installer records the build digest under `~/.local/share/abtop` and
reuses matching builds. A stock binary would undo the privacy changes.

## How New Task chooses a checkout

### Repository

When a remote terminal has focus, choose a local folder manually. Inside Git,
**Start Task** stays disabled until Herdr finds a usable base commit.
For local terminals, New Task reads the foreground process's directory from
Linux `/proc` on opening and checks it again before checkout. If the directory
changes or cannot be verified, use **Choose folder**. Manual selections stay
independent of the terminal. For both selection methods, New Task checks
which repository owns the selected folder again before checkout. If a
subfolder became a separate repository, select it again to confirm the target.
Shared folders also require reselection if they become part of a repository.

### Default agent

Projects under `~/work/` default to Codex, including when `~/work` is a
symlink. Selecting a primary checkout through a symlink under `~/work/`
also selects Codex when Herdr supplies that path through the picker or space.
A work space's symlink applies while the terminal stays inside its target
directory, including nested repositories.
Linked worktrees follow the physical location of the primary checkout.
Other projects default to Claude Code.
For submodules, the default follows the outermost superproject's primary
checkout. You can change the agent before launching.

### Base commit and branch name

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

### Worktree paths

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

## Troubleshooting

### Dotted circles instead of color emoji

Herdr 0.1.21 on Linux can draw colored circles and squares with monochrome
patterns. The Herdr package includes [12 glyphs from Noto Color Emoji 2.047](../herdr/.config/herdr-app/fonts/)
under the SIL Open Font License. Only Herdr loads this font.

The subset retains the original glyph IDs for `U+1F7E0` through `U+1F7EB`.
It uses the `Noto Sans Symbols` fallback alias to load before `Noto Sans Symbols2`
and keeps the `NotoColorEmoji` PostScript name for color rendering.

### Checkout errors

During startup, Escape and outside clicks leave the window open. The New Task
shortcut can force it closed while Git continues. If that happens, check the
path in the warning and the sidebar before starting another task.

If Git reports an error after creating a checkout, inspect the output before
choosing **Launch anyway**. Closing the window keeps the worktree.
New Task shows **Close** only if Git leaves a branch without a checkout,
reports a conflict for a registered worktree or leaves it `locked initializing`.
The same applies when Git cannot verify the branch or worktree after a failed
checkout. Inspect the branch and `git worktree list --porcelain` before
starting again. New Task never deletes either.

### Launch verification

New Task checks the selected CLI in the original terminal and checkout
for four consecutive samples with the same foreground process ID.
If Herdr identifies Codex there but its first status report is late, New Task
waits up to about nine seconds for the report. The extra wait ends if the tab
closes, the terminal exits or the shell returns. A late start still gets all four checks.
Some Codex builds hide their working directory from Herdr. When Herdr
reports Codex status but omits foreground details, New Task checks the
terminal shell's live foreground process group through `/proc`. It must
belong to a running Codex child on the same terminal. Only in this case
can the shell's working directory stand in for an unreadable agent directory.
Once New Task identifies the terminal, Herdr names its tab automatically
so the tab shows the shell again when the agent exits.

### Unconfirmed startup

Check the terminal first. Startup checks cannot verify sign-in or task acceptance.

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

## Develop the Herdr mods

Herdr runs the included `main.js` directly. Only contributors need TypeScript.
After linking the package and starting Herdr Desktop, edit
[`scripts/herdr/main.ts`](../scripts/herdr/main.ts),
[`scripts/herdr/finish-task/main.ts`](../scripts/herdr/finish-task/main.ts) or
[`scripts/herdr/monitor/main.ts`](../scripts/herdr/monitor/main.ts) and run
`./scripts/herdr/build.sh` with `tsc` on your PATH. Add `--watch` to rebuild
on save or `--noEmit` to check types only. The build uses the installed
mod's generated API declarations. Commit each TypeScript source with its
generated `main.js`. Finish task also uses the Python helper beside its
generated file. It runs only when previewing or confirming cleanup.

After rebuilding, run `herdr-app check ~/.config/herdr-app/mods/monitor`
or substitute the name of the mod you changed.
With Node.js and TypeScript installed, `./scripts/check.sh` compares all three mods with a fresh build.
On Linux it also tests the mod against disposable Git repositories. CI uses TypeScript 6.0.3
and skips type checking because Herdr's native declarations are local.
