# Ember HUD

A task readout in the band directly above Claude's prompt. It has no panel,
border or background of its own: it sits on Claude's own background, and only
the parts carry colour.

**The goal holds still.** The first line is the goal of the task, and it stays
put for the whole run. Under it the steps turn like a wheel: the one just
finished, the one in hand, and the one coming next.

Around that:

- **A ring** for the plan: one arc to a step, the step in hand part filled,
  its number in the middle. A thin inner ring is the context window.
- **What Claude is doing now**, in plain language, with how long the step has
  run against its estimate.
- **The minutes left**, on two tiles whose digits roll to the next value, and
  the time it should be ready by.
- **One button**: Details, Review, Open result or Hand off.

In the desktop app and VS Code the ring, the wheel and the tiles are drawn,
and the wheel really turns. In a terminal the same band is three rows of
cells: the goal row, the step in hand with a row to itself, and the next step.

## States

Working is ember. When Claude needs you the band turns amber: the clock
stops, it names what it is waiting on, and the button is Review. Done is
green: it shows what the run really took against its estimate, and the button
is Open result.

Nothing is said about status while all is well. Context is a quiet reading
that only turns red, and turns the button into Hand off, once the window is
90% full. With no task running the band thins to one line of the session's own
readings: context, the last turn's tokens, calls made, and the session's age.

## Where the numbers come from

The steps come from the session's own task list (Claude Code's `TodoWrite` or
the desktop app's plan tool). "Now" is the running tool, said plainly. The
estimate is a per-step figure carried between sessions, blended with the pace
of this run's finished steps, and the clock stops whenever Claude is waiting on
you, so a long wait never inflates the reading.

The goal is not the request. A request is long, pasted, polite and full of
detail, so the band condenses it the moment it is sent, then replaces that
first reading with a summary from one small model call: `haiku`, low effort,
32 tokens, made outside the prompt's path so no prompt ever waits on it. An
answer that is not the shape of a name is ignored, and a summary only ever
lands on the request it was made from.

A mod that loads part-way through a session starts with no state, so at
session start it replays the session's own rows to find the plan as it stands.
A run recovered that way carries no measured step times, so its clock starts
when it was picked up.

## How it is built, and why

A mod is not told how wide it is in pixels, nor whether the app is light or
dark. Two choices follow from that:

- Nothing drawn is as wide as the band. The ring, the wheel and the tiles are
  small SVGs with sizes of their own, and the app's own layout places them
  among its own text, which cuts itself to fit. The wheel is as wide as the
  plan's longest step, so no name is cut and "now" always starts in the same
  place beside it.
- Every drawing carries both palettes and lets `prefers-color-scheme` choose.
  If the drawn parts ever come out wrong for your theme, pin one with the
  `appearance` option.

A drawing is replaced whole when it changes, so a turn of the wheel cannot be
a transition between two drawings. The drawing that follows a change carries
the turn itself, started as far in as the turn already is, so a redraw in the
middle of it picks the motion up where it was. Anyone who has asked their
system for reduced motion gets none.

No row can wrap. Each row is planned against the cells it has, and what does
not fit is left off whole, least needed first. The calls each turn asks for
are read off the model's own step, never by hooking tool calls, so nothing of
a tool's backgrounding or live output is touched.

`/ember-hud` shows or hides the band.

## Install

At the prompt of a terminal session:

```
/plugin install ember-hud --marketplace MrRichardSaunders/claude-overview-hud
```

Answer `y` to `Add marketplace?`, then press Enter to take the user scope. The
band draws from that moment on, with no reload, and in every session started
after.

From a shell:

```
claude plugin install ember-hud --marketplace MrRichardSaunders/claude-overview-hud
```

In the desktop app, where `/plugin` does not run: click + next to the prompt
box, then Plugins, Add marketplace with `MrRichardSaunders/claude-overview-hud`,
then Add plugin.

## Options

- `appearance`: `auto` (the default) lets the drawn parts follow the app's
  light or dark scheme. `dark` or `light` pins one.
- `etaFloorSeconds`: leaves the time-left reading off while the estimate is
  shorter than this. 0, the default, always shows it.
- `replacesBand`: another plugin's band row to leave out while this one draws,
  `flight-deck` by default. Empty leaves every row alone.

## Outside Claude Code: Codex and Antigravity (experimental)

The same band for a task running in the Codex desktop app or in Antigravity.
It is not part of the mod and nothing installs it. It lives in `everywhere/`
and you run it yourself.

Neither tool lets an add-on draw inside its window, so the band cannot be part
of their page the way it is part of Claude's. Two things are possible instead,
and both are here:

- **A docked window** (macOS). A glass card that sits on the text box of
  whichever of the two is in front: the band's row above it, and a thin frame
  that wraps round it, so the band and the text box read as one piece. It
  follows the window as it moves and the text box as it grows, and goes when
  you switch to another app. It never takes a click or the focus.
- **A terminal readout**, for a split pane beside a CLI agent, or anywhere a
  window cannot be docked.

Both draw from what the tools already keep on disk, and only read it. Nothing
is added to either tool's settings, no hook or server is registered with
them, and nothing leaves the machine: the page the band is drawn on is barred
from the network by its own policy.

What an agent writes is treated as text and nothing else. Escape sequences
and control characters are taken out before a word reaches a terminal or a
drawing, so a thread name or a command line cannot retitle a window, move a
cursor or pass for something it is not.

### What it shows

Where the agent keeps a plan (Codex's `update_plan`, or the `task.md`
checklist Antigravity writes for a conversation), the band is the one
described above: an arc to a step, the wheel of steps, the minutes left.

Most runs in those tools keep no plan, and the band does not make one up. It
shows what is known:

- **The goal**: the thread's name, or the request condensed.
- **The wheel**: the agent's own headlines, as it writes them for its app's
  status line. The one before, the one in hand, and the next where it says.
- **The ring**: how full the context window is, where the tool records it,
  or the steps taken so far. A comet turns on the track while the agent works.
- **The tiles**: the minutes so far, and when the turn started.

It turns amber when the agent has asked you something, was stopped, or has
written nothing for two minutes, and green when the turn ends. A finished
task stays for ten minutes. With several running, the band is the one most
lately active, and it says how many more there are.

### Running it

The readout, from this folder:

```
node everywhere/cli.mjs status
node everywhere/cli.mjs watch
node everywhere/cli.mjs snapshot bands.html
```

`status` prints once (`--json` for the data), `watch` keeps it current, and
`snapshot` writes the bands as a page to open in a browser. Add `--demo` to
any of them to draw made-up tasks in every state.

The docked window:

```
sh everywhere/hud/build.sh
open "everywhere/hud/build/Ember HUD.app"
```

It has no Dock icon. A dotted circle in the menu bar shows or hides the band,
chooses where it docks and whether it is light or dark, and quits it. It does
not start at login unless you add it to your Login Items yourself.

**It asks for Accessibility, once.** That is how it learns where the text box
is: without it, one app is told only the frame of another's window. Allowed,
the card sits on the text box and wraps it. Not allowed, it still works: the
band sits near the foot of the window, placed by the window's frame alone,
and the menu offers to ask again.

What it asks through Accessibility is short, and a test holds it to the list:

- which window is in front;
- for the things in that window, their role, their frame and their class
  names, until the text box is found;
- of the text box, whether the keyboard is in it, how many characters it
  holds and where the caret is.

It never asks for a title, a value or a selection, so it never has a word you
or the agent wrote. It uses no Screen Recording. It sets one thing in another
app: the switch Electron gives assistive tools, thrown once for an app that
has not yet built the tree all of this is read from.

**It lies over the app.** The card is a window of its own on top of the
tool's, so its row covers the last lines of the transcript above the text
box. Two things keep that out of your way:

- Point at the band and it fades until the pointer leaves, so what is under
  it can be read. A click always goes to what is underneath.
- Type and it steps aside until the text box is empty again. "Step aside
  while I type" in the menu turns that off.

If lying over the transcript is not for you, "Dock it" in the menu puts the
band below the window, above it, or inside it at the top or near the bottom.

**It follows the Mac's light or dark setting.** For a tool that stays dark on
a Mac set light, "Looks" in the menu pins one.

**Building it again.** macOS ties the Accessibility permission to the app's
signature. The build signs ad hoc, and an ad hoc signature is different every
build, so a rebuilt app has to be allowed again:

```
tccutil reset Accessibility dev.emberhud.docked
```

forgets the old permission, and "Allow Accessibility" in the menu asks
afresh. To keep the permission across builds, sign with an identity from
your keychain (`security find-identity -v -p codesigning` lists them):

```
EMBER_SIGN="Apple Development: Your Name (TEAMID)" sh everywhere/hud/build.sh
```

**Seeing what it finds.** By numbers alone, for the app with this pid:

```
"everywhere/hud/build/Ember HUD.app/Contents/MacOS/EmberHUD" --where <pid>
```

It prints the window, the text box and how it was told apart, and where the
card goes. Run from a terminal it goes by the terminal's own Accessibility
permission, not the app's.

### What it needs, and where it stops

- The docked window needs macOS 13 or later, and the Xcode command line tools
  to build it. The readout runs wherever Node and `sqlite3` do.
- Node 22.18 or later, because it runs the mod's own TypeScript as it stands.
  The window looks for Node (or Bun) in the usual places. To name another:
  `defaults write dev.emberhud.docked node /path/to/node`.
- The files it reads are private to those tools and documented nowhere. They
  are read as they stood in December 2026, and an update to either tool can
  change them. A reader that meets something it does not understand shows no
  band and says so once on standard error. Nothing else stops.
- A long log is never read whole. The reader finds the turn in hand from the
  end of the file and follows it a piece at a time, so a 2 GB session is
  picked up in a fraction of a second.
- The Codex reader has been run against long real sessions. The Antigravity
  reader was written from the shape of real stores, but its tests run on
  made-up ones and less of it has been seen live.
- A tool's text box is told apart by a class name from its own page, kept in
  `everywhere/codex.mjs` and `everywhere/antigravity.mjs`. An update that
  renames it does not lose the band: the lowest text area in the foot of the
  window is taken instead. Where no text box is found at all, the band goes
  by the window's frame.
- The docked card has been seen on the Codex and Antigravity desktop apps as
  they stood in December 2026, full screen on one Mac. Waking an app that has
  not built its accessibility tree could not be tried there, every such app
  having built it already. One that stays asleep gets the band by its
  window's frame.

## Developing it

Run a session with the mod's folder named, and each edit reloads it when the
turn that made it ends:

```
claude --plugin-dir <path to this folder>
```

`claude plugin validate .` reads the marketplace file, the manifest and the
hooks module in one run. `claude plugin test .` runs the suite; its first
lines print the band's three terminal rows in each state, as it really draws
them. The drawings in `hooks/svg.ts` are pure functions from a reading to an
SVG string, so each can be rendered and looked at without the engine.

The readers in `everywhere/` have a suite of their own, on logs and stores
made up for the purpose:

```
node --test everywhere/tests/
```

Two of those check where the docked window puts its card against the built
app, and are skipped until `sh everywhere/hud/build.sh` has been run.
