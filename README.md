# Prompt Marks

In a long Claude Code session, your own prompts get buried under pages of output. Prompt Marks puts a colored bar and a tinted background behind every prompt you type, and lets you jump from one prompt to the next with the keyboard.

- Option+Up and Option+Down on macOS, Ctrl+Up and Ctrl+Down on Windows and Linux.
- Navigation adds no toolbar or extra rows in fullscreen.

Needs Claude Code v2.1.287 or later. For jumps in long, resumed sessions, use v2.1.358 or later. Run `/tui fullscreen` to enable [fullscreen rendering](https://code.claude.com/docs/en/fullscreen) so Claude Code can scroll the transcript.

## Install

```
/plugin install prompt-marks --marketplace adamcaviness/prompt-marks
```

Then turn on auto-update: `/plugin` → **Marketplaces** → **prompt-marks** → **Enable auto-update**. Claude Code leaves it off for marketplaces outside Anthropic's, so without it you keep the version you first installed.

It's also in [agentic-marketplace](https://github.com/adamcaviness/agentic-marketplace), and agentic-toolkit installs it for you.

## Configure

Open `/config` and look for the rows starting with `Prompt Marks:`.

| Option | Default | What it does |
| :- | :- | :- |
| `accent_color` | Purple | Bar color: type Purple, Indigo, Blue, Teal, Green, Olive, Amber, Orange, Red, Pink, Slate, or Custom (case doesn't matter). Anything else falls back to Purple. The row tint is mixed from it. |
| `custom_color` | `#5b2a86` | Hex color used when `accent_color` is Custom. |
| `enabled` | on | Turns Prompt Marks off entirely. If agentic-toolkit installed it, use this rather than disabling the plugin, since disabling it also disables the toolkit. |
| `navigation` | on | Jumps between prompts with the keys below. |
| `styling` | on | Draws the bar, with the ❯ pointer on its first row, and the tinted row behind each prompt. The pointer is the accent lightened toward white. |
| `tint_strength` | `22` | Percent of the accent mixed into the background behind each prompt. |

Terminals can't do transparency, so the tint is the accent blended with `#1e1e1e` on dark themes and `#ffffff` on light ones. If it looks off against your background, adjust `tint_strength`.

## Keys

Mods can't add their own keybinding actions, so Prompt Marks listens on two that already exist: `app:diffFileListUp` and `app:diffFileListDown`. Both Ctrl and Option (Alt) with Up/Down are bound to them by default. While the `/diff` panel is open, the keys scroll its file list as usual.

| Platform | Use | Why |
| :- | :- | :- |
| macOS | Option+Up/Down | macOS reserves Ctrl+Up/Down for Mission Control |
| Windows | Ctrl+Up/Down | Windows Terminal uses Alt+arrows to move between split panes |

If Option+Up recalls input history in iTerm2, check **Settings → Profiles → Keys → General → Treat ⌥ as Alt for special keys like arrows**. Also check for an Option+arrow override in [Key Mappings](https://iterm2.com/documentation-preferences-profiles-keys.html).

You can assign other keys to the same [Claude Code actions](https://code.claude.com/docs/en/keybindings) in `~/.claude/keybindings.json`. This example requires a terminal that passes Cmd through.

```json
{
  "bindings": [
    { "context": "Global", "bindings": { "cmd+up": "app:diffFileListUp", "cmd+down": "app:diffFileListDown" } }
  ]
}
```

## How jumping finds prompts

On your first jump, Prompt Marks asks Claude Code for up to 4,096 recent messages in the current session. It uses their IDs to reach prompts even when one long answer fills the entire render window. It skips tool results, command output and notifications. It adds new prompts as Claude stores them, ignoring previews in the queue.

For older history, or when Claude Code supplies no message IDs, Prompt Marks learns prompts as their rows are drawn. If you reach the oldest known prompt, scrolling up manually can reveal more.

At either end a press does nothing. Pause there, then press the same key twice quickly to wrap to the other end. Holding the key down stops at the end without wrapping.

Stored slash commands are jump targets too, including those Claude returns in the resumed history. Claude Code draws these rows itself, so they keep the default gray background.

Each jump starts from the topmost prompt on screen. Rapid presses step from the last successful jump while Claude lays out the new rows. After you send a prompt, navigation starts again from the newest one.

## What it hooks

Prompt Marks runs no programs, reads and writes no files, and sends nothing off your machine. It reads the current session through `$.session.messages` when you use navigation. Only prompt IDs are saved in Claude's session state. The mod forgets them on session end, `/clear` or `/resume`. It never changes a setting or a permission decision.

| Hook | When | What it does |
| :- | :- | :- |
| `session.start` | A session starts, or the mod reloads | Reads your `theme` setting to pick the dark or light tint, and restores the prompt order saved in session memory. |
| `session.end` | The session ends, including on `/clear` and resume | Forgets the prompts it was tracking for navigation, then passes the event on unchanged. |
| `config.set` (key `theme` only) | You change the theme | Reads the new theme to recompute the tint and redraws, then passes the change on unchanged. It never blocks or alters the setting. |
| `session.append` (doors `prompt`, `command` and `queue` only) | A prompt or slash command is stored, or queued behind a running turn | Notes which prompt or command is newest and which rows only preview a queued prompt, then passes the row on unchanged. |
| `prompt.submit` | You press Enter in the prompt box | Notes that the transcript scrolled to its end, then passes the prompt on unchanged. It never blocks or alters a prompt. |
| `ui.render` (`UserMessage`) | A prompt row is drawn | Draws your own typed prompts with the accent bar and tint, and records where they are for navigation. Notifications and agent messages keep the default row. |
| `ui.render` (`AbovePrompt`) | The area above the prompt is drawn | Adds two hidden buttons bound to the navigation keys. If the transcript cannot scroll, the first attempted jump shows a fullscreen hint. |

## Develop

```
claude --plugin-dir .          # load this checkout for one session
claude plugin validate --strict .
claude plugin test .
python3 tests/jump.py          # offline fullscreen test, needs tmux and Claude Code 2.1.358
npx -p typescript tsc -p .     # after one load has written .claude-plugin/types
```
