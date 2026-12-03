# Ember HUD

A task readout in the band directly above Claude's prompt. It has no panel,
border or background of its own: it sits on Claude's own background, and only
the parts carry colour, each recolouring with its own status.

**Row one** is the task: a progress ring with the step count, the task's name,
and a sub-line reading `current stage · what Claude is doing now · step elapsed
of step estimate`. On the right, the time left in large type with
`done ~HH:MM · ±N` under it, then one action button.

**Row two** is the run: a segmented bar with one segment per stage (the current
one part filled, an end dot for the finish), then chips for status
(Nominal or Critical), context used, the machine link and the session's runtime.

**States.** Working is ember. Needs you is amber: it reads `Paused` and
`ETA on hold`, names what is waited on, and offers Review. Done is green: it
shows what the run really took against the estimate, and offers Open result.
When context reaches 90% the status and context chips alone turn red and the
button becomes Hand off.

**The name.** Row one carries the goal, not the request. A request is long,
pasted, polite and full of detail, so the band condenses it the moment it is
sent (lead-in dropped, the ask kept, cut to a few words) and then replaces that
first reading with a real summary from one small model call: `haiku`, low
effort, 32 tokens, out of band, so no prompt ever waits on it. Anything that
comes back and is not the shape of a name is ignored and the first reading
stands, and a summary only ever lands on the request it was made from.

**Where the numbers come from.** Stages and progress come from the session's own
task list (Claude Code's `TodoWrite` or the desktop app's plan tool). "Now" is
the running tool, said plainly. The estimate is a per-step figure carried
between sessions, blended with the pace of this run's finished steps, and the
clock stops whenever Claude is waiting on you, so a long wait never inflates the
reading.

**With nothing running** the band thins to one line of instruments: the same
chips, carrying what the readout this one replaces used to show. Status,
context, the last turn's tokens, the calls it asked for, the session's runtime
and its tokens in all, each appearing as the band has width for it, and none of
them before there is a reading to show. No ring, no name, no estimate.

**One band, not two.** The band asks each plugin for its row in turn. The row
of the readout this one replaces (`replacesBand`, `flight-deck` by default) is
answered with a row no rows tall while this band is drawing in its place; hide
this one with `/ember-hud` and the old row draws again. Set `replacesBand`
empty to leave every other row alone. The calls each turn asks for are counted
off the model's own step, never by hooking tool calls, so nothing of a tool's
backgrounding or live output is touched.

**Catching up.** A mod that loads part-way through a session starts with no
state, so at session start it replays the session's own rows: the last task
list written, every later cursor move on top, and the request that was in force
when the plan began. A recovered run carries no measured stage times, so its
clock starts at the moment it was picked up, and a run that had already
finished is not recovered.

`/ember-hud` shows or hides it.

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

`etaFloorSeconds` leaves the time-left reading off while the estimate is
shorter than it (0 always shows it). `replacesBand` names another plugin's band
row to leave out while this one draws, `flight-deck` by default; empty leaves
every row alone. `machineChip` is the text of the chip naming the machine this
session is on, `Mac linked` by default; empty leaves that chip off.

## Developing it

Run a session with the mod's folder named, and each edit reloads it when the
turn that made it ends:

```
claude --plugin-dir <path to this folder>
```

`claude plugin validate .` reads the marketplace file, the manifest and the
hooks module in one run. `claude plugin test .` runs the suite, whose last two
tests print the band as it really draws, one line per row.
