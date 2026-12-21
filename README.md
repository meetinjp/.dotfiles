# .dotfiles

My terminal and desktop configuration for Ubuntu and macOS, managed with GNU Stow.

## Quick start

On Ubuntu, run `sudo apt install git stow python3`. On macOS, follow the
[Homebrew setup](docs/macos.md) after cloning.

```sh
git clone https://github.com/meetinjp/.dotfiles.git ~/.dotfiles
cd ~/.dotfiles
git submodule update --init nvim/.config/nvim
./install.sh --dry-run
```

Review the proposed links, then run `./install.sh` without sudo to apply `core`.
The installer preserves conflicting files. Install software and enable
services separately.

## Profiles

| [Profile](profiles/) | Includes |
| --- | --- |
| `core` | Ghostty, Neovim, Prettier, ripgrep, Starship, tmux and zsh |
| `desktop` | Core plus niri, kanshi, Herdr New Task, Linux helpers and user services |
| `macos` | Core plus Ruby configuration |
| `agents` | Personal Claude skills |

Preview the Ubuntu desktop with `./install.sh --profile desktop --dry-run`.
Check [niri settings](niri/.config/niri/host.kdl) and [display profiles](kanshi/.config/kanshi/config)
before running it again without `--dry-run`.

For individual packages, use `./install.sh zsh tmux`.
`./install.sh --delete zsh tmux` removes only their managed links.

## Guides

- [Ubuntu desktop](ubuntu/README.md) · [Noctalia](noctalia/README.md) · [macOS](docs/macos.md)
- [Herdr and Git worktrees](docs/herdr.md) · [Codex and Claude Code](agent-skills/README.md)
- [Proton Drive](scripts/proton-drive/README.md) · [OneDrive](scripts/onedrive/README.md)
- [Git identity, signing keys, updates and checks](docs/maintenance.md)

[MIT license](LICENSE). Submodules retain their own licenses.
