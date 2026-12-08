---
title: The host and its lifecycle
description: How the host migrates, starts, guards, and stops a fixed set of plugins, and how a boot keeps each plugin's state.
---

The host starts your plugins in a safe order, gives you what they
declare, and shuts them down again once your server stops:

```go
host := pluginkit.NewHost(registered...)
if err := host.Start(ctx, stopGrace); err != nil {
	return err
}
serveErr := serve(ctx)
stopCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), stopGrace)
defer cancel()
return errors.Join(serveErr, host.Stop(stopCtx))
```

`stopGrace` is how long plugins get to stop. It comes from your own
settings. `NewHost` panics if two plugins share an id, so that
wiring mistake shows at startup.

## What a plugin does at each step

- `Register` is the function the
  [wiring generator](/plugins/wiring-and-manifests/#what-each-plugin-must-provide)
  calls in each plugin's package. It checks the values it gets for its
  [settings](/plugins/settings/) and builds the plugin. It never
  touches the network or the database.
- `Start` connects to what the plugin needs, and returns by the time
  its context ends. It may run again after `Stop`, so it must not count
  on being called only once. Work that keeps running after `Start`
  belongs to the plugin, not to that context, so `Stop` is what ends it.
- `Migrate` runs before `Start`, and `Seed` runs without it, so
  neither can use anything `Start` sets up.
- `Stop` releases what the plugin holds. It must work even when
  `Start` never ran, work again when `Stop` already ran, and return
  by the time its context ends.
- `Routes` and `PublicPaths` return what the plugin declares, whether
  or not `Start` ran or worked, so they must not use anything `Start`
  sets up. `Routes` must return a handler, never nil.

## Start

`Start` gives you four guarantees:

- Every database migration runs before any plugin starts, so no
  plugin ever runs against a schema that is not ready.
- Plugins start in the order they were registered.
- If one fails to start, the host stops the ones already started, in
  reverse order, then returns the original failure along with any
  errors from stopping. Those stops get `stopGrace`, even when `ctx`
  has already ended. You never end up half started.
- If a plugin panics, the host turns it into an ordinary error
  naming the plugin and what it was doing. One bad plugin cannot
  bring down the process.

`Start` returns an error when `stopGrace` is zero or less, before
any migration runs.

To keep your server up when one plugin fails, use
[`StartEach`](#starting-each-plugin-on-its-own) instead.

## Migrate and Seed

Two calls work on the database without starting any plugin:

```go
if err := host.Migrate(ctx); err != nil {
	return err
}
if err := host.Seed(ctx); err != nil {
	return err
}
```

`Migrate` runs the same migrations that `Start` runs first. Use it
in a command that only prepares the database. `Seed` fills in
sample data. `Start` never calls it, so call it from a development
command, never when your server starts. On
[`gonsole`](/command-line/plugin-commands/), the `migrate` and
`seed -yes` commands make both calls for you.

Both go through the plugins in registration order, stop at the
first failure, and turn a panic into an error as `Start` does.
`Migrate` skips plugins that are not a `Migrator`, and `Seed` skips
those that are not a `Seeder`.

## Skipping migrations that already ran

`Migrate` asks every plugin to migrate on every start. Each plugin's
migration tool then reads its own version table and finds nothing to
do, but asking still costs a few milliseconds per plugin. With many
plugins, that adds up on every boot.

A migration store lets the host skip that work. Your application keeps
a record of the migration version each plugin last applied. On the next
start the host reads every recorded version in one call, and asks a
plugin to migrate only when its version changed:

```go
host, err := pluginkit.NewHostWithMigrationStore(store, nil, registered...)
if err != nil {
	return err
}
```

A plugin takes part by implementing `MigrationVersioner` beside
`Migrator`. Its `MigrationVersion` returns any string that changes
when its schema changes, such as the name of its newest migration file:

```go
func (p *Plugin) MigrationVersion() (string, error) {
	return "00004_add_reminders", nil
}
```

The store is yours, because pluginkit knows no SQL. Keep the versions
wherever your application keeps its data. A store over a map shows the
two methods it needs:

```go
type memoryStore struct {
	versions map[string]string
}

func (s *memoryStore) Versions(context.Context) (map[string]string, error) {
	return maps.Clone(s.versions), nil
}

func (s *memoryStore) Record(_ context.Context, id, version string) error {
	s.versions[id] = version
	return nil
}
```

For each plugin, in registration order, the host does this:

- A plugin whose version equals the recorded one is skipped.
- A plugin with a new version, or one the store has never seen,
  migrates, then the host calls `Record` with that version.
- A `Migrator` that has no `MigrationVersion` migrates on every
  start, as it does under `NewHost`.
- An empty version, or an error from `MigrationVersion`, stops
  `Migrate` with an error naming the plugin.
- A panic in `MigrationVersion`, `Record`, `Versions` or the lookup
  below becomes an ordinary error, as a panic in `Migrate` does.

The host compares versions as plain strings and nothing more, so
`00010` and `10` are different versions.

If `Record` fails, the plugin's schema has already moved, so the next
start migrates that plugin again. So write migrations that are safe to
run twice, as those run through the goose migration library are, and
keep `Migrate` to schema work only, because the host may skip it.

`Start` calls the same `Migrate`, so the skip applies when your server
boots too. `NewHostWithMigrationStore` returns an error, where
`NewHost` panics, when two plugins share an id, and also when the store
is nil.

The second argument, a `MigratorOf`, is for an application that
applies a plugin's migrations itself, for example when each plugin
ships a folder of SQL files. It returns the `Migrator` for that plugin,
or `false` to let the plugin's own `Migrate` run. To be skipped, the
`Migrator` it returns must implement `MigrationVersioner`, because the
host asks that one and not the plugin. Pass `nil` when every plugin
migrates itself.

## Starting each plugin on its own

`Start` is all or nothing. One plugin that fails keeps your whole
server down. That suits a few plugins you ship together. When many
authors write the plugins you compile into one binary, one bad release
should not take the others with it. `StartEach` goes on past a failure
and tells you what happened to each plugin:

```go
outcome, err := host.StartEach(ctx)
if err != nil {
	return err
}
for _, plugin := range outcome.Started {
	slog.Info("plugin started", "id", plugin.ID, "took", plugin.Took)
}
for _, failure := range outcome.Failed {
	slog.Error("plugin failed", "id", failure.ID, "step", failure.Step, "error", failure.Err)
}
```

`StartEach` works on any host, and on a host with a migration store it
skips the plugins that store records as current. Both lists keep
registration order. It goes through two passes:

- Every plugin migrates first, so no plugin runs against a schema that
  is not ready. A plugin whose migration failed does not start. The
  others carry on.
- Then every remaining plugin starts. `Took` is how long its `Start`
  ran, so you can compare it with a limit of your own. The host sets no
  limit.

Each `Failure` holds the plugin's `ID`, its `Step`, its `Err`, its
`Reason`, and `Panicked`, which is true when that step panicked. `Err`
is the whole text a log line prints, such as
`pluginkit: beta start: no route table`. `Reason` is the plugin's own
error alone, such as `no route table`, or `panicked:` and the value for
a panic. In a `Failure` from `StartEach`, `Step` is one of three
values:

- `StepMigrate` means the migration failed, so the plugin did not
  start.
- `StepRecord` means the migration ran but `Record` failed. The schema
  is ready, so the plugin still starts, and the next boot migrates it
  again. That plugin is in `Failed` and also in `Started`. If its
  `Start` fails too, it is in `Failed` twice.
- `StepStart` means `Start` failed.

`RegisterEach` fails a plugin at `StepRegister` and
[`RoutesEach`](#routes-and-public-paths) at `StepRoutes`. `StepRoles` is
a word for your own application, see
[Pausing a plugin at a step of your own](#pausing-a-plugin-at-a-step-of-your-own).

The error `StartEach` itself returns has one cause: it could not read
the migration store. It calls no plugin in that case, because it cannot
tell which ones are current.

If the context ends during the boot, usually because your server is
shutting down, the host calls no further plugin. Each plugin still
waiting goes in `Failed` with the context's error, at the pass it was
waiting in, so a plugin with no migrations can show `StepMigrate` here.
If your store notices the ended context first, you get that store's
error from `StartEach` instead, and both lists stay empty.

Check `ctx.Err()` before you act on a failure. If it is set, the boot
was cut short, so do not judge a plugin by that run. Reading the error
alone is not enough: a plugin may hide the context's error by wrapping
it with `%v`, and a timeout of its own reads the same as yours.

The host calls plugins one after another and sets no time limit, so a
`Migrate` or a `Start` that ignores its context holds up every plugin
behind it. Every `Migrate` runs before any `Start`, so a `Migrate` that
hangs keeps them all from starting.

`StartEach` stops nothing and takes no `stopGrace`. Call it once, then
call `host.Stop` at shutdown as usual. `Stop` reaches every plugin,
including the ones that failed, which is why it must work when `Start`
never ran.

`Routes` and `PublicPaths` still include every plugin that declares
them, failed ones too, so mount only the ones in `outcome.Started`. A
failed plugin's handler may rely on something its `Start` never set up.

## Booting from the plugin records

`StartEach` reports what failed in one boot. To keep a failed plugin
paused until it works again, and to skip the plugins someone turned
off, your application keeps a record of each plugin between boots. A
`Boot` carries one boot from those records to the start.

### The plugin store

The plugin store is where your application keeps those records. As
with the migration store, you write it yourself. It has three methods:

```go
type PluginStore interface {
	Records(ctx context.Context) (map[string]PluginRecord, error)
	Activate(ctx context.Context, id string) error
	Pause(ctx context.Context, id string, step Step, reason string) error
}
```

`Records` returns every `PluginRecord`, keyed by plugin id, in one
read. A record holds `ID`, `State`, `Step` and `LastError`. `State` is
one of four words:

- `"not installed"` (`PluginNotInstalled`) means your application has
  not installed the plugin, so a boot never registers it.
- `"inactive"` (`PluginInactive`) means someone turned the plugin off
  on purpose. A boot never registers it.
- `"active"` (`PluginActive`) means a boot registers and starts it.
- `"paused"` (`PluginPaused`) means a boot stopped it after it failed.
  Every boot tries it again.

`Step` is the step a paused plugin failed at. `LastError` is its own
error, with no plugin id or step in front. Both are empty unless the
plugin is paused.

`Activate` marks the id active and clears its step and error. `Pause`
marks it paused at the step, with the reason. Both add the record when
there is none. `Pause` keeps the step word exactly as written, even one
pluginkit does not define.

### One boot, step by step

A boot reads the records, registers the plugins, starts them, then
saves what happened. `pluginRegistrations` is the generated list from
[Registering plugins one by one](/plugins/wiring-and-manifests/#registering-plugins-one-by-one):

```go
boot, err := pluginkit.NewBoot(ctx, store)
if err != nil {
	return err
}
outcome, err := pluginkit.Register(ctx, boot, pluginRegistrations, func(id string) sdk.Deps {
	return sdk.Deps{DatabaseURL: url, Getenv: os.Getenv}
})
if err != nil {
	return err
}
host := pluginkit.NewHost(outcome.Registered...)
started, err := host.StartEach(ctx)
if err != nil {
	return err
}
if err := boot.Started(ctx, started); err != nil {
	return err
}
```

- `NewBoot` reads every record once. The boot never reads them again.
- `pluginkit.Register` goes through the entries in order. An id with no
  record is recorded active before any plugin's `Register` runs. A
  plugin recorded `active` or `paused` is registered. Any other state,
  such as `inactive`, `not installed` or a word pluginkit does not
  know, is never registered.
- `pluginkit.Register` then calls `RegisterEach` on the entries it
  kept, and pauses each failure at `register` with its `Reason`. It
  returns the outcome even beside a pause error.
- Between `pluginkit.Register` and the host, you can run steps of your
  own, as the next part shows. Then build the host with `NewHost` or
  `NewHostWithMigrationStore`.
- `boot.Started` pauses each plugin that failed at `migrate` or
  `start`. It never pauses one that failed only at `record`, because
  that plugin still started.
- `boot.Started` then activates each started plugin whose record was
  `paused` when the boot began. That clears its step and error.

A paused plugin that fails again is paused at its new step, with its
new error. A boot where nothing changes writes nothing to the store.
Stop the host at shutdown as usual.

### Pausing a plugin at a step of your own

Your application can check each plugin between registering and
starting, and pause the ones that fail. `boot.Pause(ctx, failure)`
pauses `failure.ID` at `failure.Step` with `failure.Reason`. The store
keeps only the step and the reason, so `Err` is for your own log.

`pluginkit` never fails a plugin at `roles` itself. `StepRoles` is the
word for a plugin whose roles your application cannot accept, so every
application stores the same word. Any other step of yours can be
`pluginkit.Step("word")`, kept as written.

```go
var kept []sdk.Plugin
for _, plugin := range outcome.Registered {
	if err := declareRoles(plugin); err != nil {
		failure := pluginkit.Failure{ID: plugin.ID(), Step: pluginkit.StepRoles, Err: err, Reason: err.Error()}
		if pauseErr := boot.Pause(ctx, failure); pauseErr != nil {
			return pauseErr
		}
		continue
	}
	kept = append(kept, plugin)
}
host := pluginkit.NewHost(kept...)
```

`declareRoles` is your own function, for example one that calls
[`goncierge.Declare`](/authorization/plugin-roles/). Build the host from
`kept`, so every plugin you paused stays out of it. If a plugin you
paused still starts, and its record was `paused` when the boot began,
`boot.Started` activates it again.

### When the boot is cut short or the store fails

When the boot's context has ended, `pluginkit.Register` and
`boot.Started` write no pause, and `boot.Started` activates nothing.
Both return an error such as
`pluginkit: the boot's context ended: context canceled` that wraps the
context's error, so `errors.Is(err, context.Canceled)` is true. That is
the `ctx.Err()` check of
[Starting each plugin on its own](#starting-each-plugin-on-its-own),
done for you. `boot.Pause` called on its own makes no such check.

A store error comes back to you. A panic in the store comes back as an
error too. The texts are:

- `pluginkit: read the plugin records: <error>` from `NewBoot`, which
  then returns no boot. A panic reads
  `pluginkit: read the plugin records panicked: <value>`.
- `pluginkit: activate <id>: <error>`. It stops `pluginkit.Register`
  before any plugin's `Register` runs, with an empty outcome.
- `pluginkit: pause <id>: <error>`. It stops at that plugin, so the
  failures after it stay unpaused.

### Testing your store

The package `github.com/gopherium/framework/pluginkit/pluginstoretest`
checks any `PluginStore` against the contract a boot relies on. It
lives inside the pluginkit module, so it needs no new dependency.
`pluginstoretest.Run` runs each case as a subtest, on a new empty store
from your function. `newStore` is your own function that returns an
empty store:

```go
func TestPluginStore(t *testing.T) {
	pluginstoretest.Run(t, func(t *testing.T) pluginkit.PluginStore {
		return newStore(t)
	})
}
```

The cases check each rule of [the plugin store](#the-plugin-store),
and that a write leaves every other record alone.

`pluginstoretest.NewMemory(records...)` returns a store in memory that
holds the records you pass. It is safe for concurrent use, and suits a
test of your boot.

### Listing the installed plugins

`pluginkit.Installed(manifests, records)` builds the rows of a Plugins
screen, the admin page that lists each plugin and its state. The boot
does not hand its records out, so read them yourself:

```go
records, err := store.Records(ctx)
if err != nil {
	return err
}
manifests, err := plugins.Manifests()
if err != nil {
	return err
}
rows := pluginkit.Installed(manifests, records)
```

`plugins.Manifests` is the reader from
[An index of every manifest](/plugins/wiring-and-manifests/#an-index-of-every-manifest).
Each `InstalledPlugin` holds `ID`, `Name`, `Description` and `Version`
from the manifest, and `State` from the record. `PausedStep` and
`PausedReason` hold the record's `Step` and `LastError`, only for a
paused plugin.

Its JSON names are `id`, `name`, `description`, `version`, `status`,
`paused_step` and `paused_reason`, so the Go field `State` encodes as
`status`. Every field is always encoded, an empty one as `""`. An empty
list encodes as `[]`, never `null`.

Rows are sorted by name without regard to case, then by id. A record
`not installed` is left out, and so is a record with no manifest. A
manifest with no record is listed as `active`.

## Routes and public paths

This section covers how you read each plugin's HTTP handler and its
public paths, the paths that need no login. `RoutesEach` reads both for
every plugin:

```go
routes := pluginkit.RoutesEach(registered)
for _, failure := range routes.Failed {
	slog.Warn("a plugin's routes did not load", "plugin", failure.ID, "error", failure.Err)
}
```

`RoutesEach` reads each plugin's `Routes`, then its `PublicPaths`,
inside a recover of its own, Go's way to catch a panic. It takes any
list of plugins with an `ID() string` method, so `outcome.Registered`
from `pluginkit.Register` goes straight in. `routes.Routes` holds each plugin's
handler and `routes.PublicPaths` its public paths. Both maps are keyed
by plugin id, hold only the plugins that declare them, and are never
nil.

A plugin fails at `StepRoutes` when its `Routes` or `PublicPaths`
panics, or when its `Routes` returns no handler, such as a nil
`*http.ServeMux`. It is left out of both maps and listed in `Failed`,
with an error such as `pluginkit: feed routes panicked: boom` or
`pluginkit: feed routes: Routes answered no handler`. Read routes
before `Start`, so you can pause such a plugin with `boot.Pause` and
leave it out of the host.

`host.Routes()` and `host.PublicPaths()` still exist, with no recover
and no check for a nil handler. The host does not mount anything
itself, so you stay in charge of your router and your URL layout.

## Guarding a namespace

Most plugin routes should require a login, but a few, such as an
incoming webhook, cannot have one. `Protect` wraps a plugin's
routes in your authentication middleware while letting its declared
public paths through:

```go
routeSettings := pluginkit.RouteSettings{
	Wrap:   auth.RequireSession,
	Answer: http.HandlerFunc(answerPanic),
	Report: func(failure pluginkit.RouteFailure) {
		slog.Error("a plugin route panicked", "plugin", failure.ID, "path", failure.Path, "error", failure.Err)
	},
}
for id, handler := range routes.Routes {
	prefix := "/api/plugins/" + id
	guarded := pluginkit.Protect(id, handler, routes.PublicPaths[id], routeSettings)
	mux.Handle(prefix+"/", http.StripPrefix(prefix, guarded))
}
```

`answerPanic` is your own handler, such as one that writes a 500 page.
After `StartEach`, skip each id that is not in the `Started` list it
returns.

The pattern ends with a slash, so the mux sends every path under the
prefix to the plugin.

A public path must match exactly, so nothing is exposed by
accident. A match lets every HTTP method through, not only the one
your webhook uses. Write the path relative to the plugin's
namespace, so `/webhook` and not the full URL. `StripPrefix` has
already removed the prefix by the time `Protect` sees the request.

`RouteSettings` is one value you build once and reuse for every
plugin. `Wrap` is your middleware, any `func(http.Handler) http.Handler`.
The example uses `RequireSession` from
[authkit](/authentication/sessions-over-http/). The plugin id and all
three fields are required. Without one, `Protect` panics at once, with
a message such as `pluginkit: Protect: RouteSettings.Answer is nil`.

### When a plugin's route panics

This part covers what `Protect` does when a plugin's handler panics.
`Protect` recovers every such panic, on the plugin's public paths too.
Public paths skip `Wrap`, not the recover.

If nothing of the answer has gone out yet, `Protect` drops the headers and
cookies the plugin set, keeps those your middleware set before it, and
calls `Answer`. Once the answer has begun, the connection is cut, so a
half answer never looks complete. If the plugin hijacked the
connection, which means it took the connection over from the server,
that connection is closed.

The answer has begun once the plugin or your middleware writes a
status of 200 or more, writes any body, flushes, or hijacks the
connection. A 101 over HTTP/1 counts. An informational status such as
103 Early Hints does not.

`Report` gets one `RouteFailure` per panic, with the plugin `ID`, the
request `Method` and `Path`, `Answered`, `Err` and `Stack`:

- `Answered` is true when `Answer` wrote the answer.
- `Path` is the path the handler saw, so after `StripPrefix` it reads
  like `/items`.
- `Err` reads like `pluginkit: feed route panicked: boom`.

`Report` is called from many requests at once, so it must be safe for
that. Neither `Answer` nor `Report` may panic.

Two panics pass through to your server, not recovered and not
reported. One is a panic in your middleware, which is never blamed on
the plugin. The other is a plugin's own `panic(http.ErrAbortHandler)`.

The handler can still flush, hijack, and set deadlines through
`http.ResponseController`.

## Stop

`Stop` shuts every plugin down in reverse registration order, even
one that never started. If one fails it keeps going and returns
every error together, so a single bad shutdown never leaves the rest
running.

Call it once your server has stopped, cleanly or with an error.
Call it before you close anything your plugins use, such as your
database pool. By then `ctx` is often cancelled, and a plugin handed
it may skip its cleanup. So the example builds a new context.
`context.WithoutCancel` copies `ctx` without its cancel, and
`context.WithTimeout` gives that copy a limit of `stopGrace`.

[`gonsole.Serve`](/command-line/serving/) builds that context for
you. Pass it `host.Stop` and it calls it once the server is down.
For a failure before the server starts,
`gonsole.StopHost(ctx, host, stopGrace)` builds the same context and
stops the host.
