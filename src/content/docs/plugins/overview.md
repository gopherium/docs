---
title: Overview
description: Compile-time plugins with a lifecycle host, a wiring generator, and route guarding, all framework-free.
---

`pluginkit` lets you build an application out of plugins, where a
plugin is an ordinary Go package compiled into your binary. Each one
can own its own HTTP routes and its own database tables.

These are compile-time plugins, not downloadable ones. Nothing is
loaded at runtime, so the compiler checks every plugin and there is
no dynamic loading to go wrong. Adding or removing a plugin means
rebuilding.

pluginkit ships:

- The host, which starts and stops your plugins.
- The [boot](/plugins/host-lifecycle/#booting-from-the-plugin-records),
  which records each plugin's state, such as paused, in your own store
  between starts.
- The generator, which wires your plugins in.
- The guard, which protects their routes and recovers a panic in a
  plugin's handler.
- [Hooks](/plugins/hooks/), which call every plugin implementing one
  interface.
- The [`settings` package](/plugins/settings/), which checks each
  plugin's settings and works out their values.

## One required interface, four optional capabilities

Every plugin implements `Plugin`, which is three methods: `ID`,
`Start` and `Stop`.

Everything beyond that is optional. A plugin implements the extra
interface only if it needs it, and the host finds out at runtime by
checking whether the plugin satisfies it:

- `Migrator` for plugins that own database schema, migrated before
  anything starts.
- `Seeder` for plugins that can fill their own schema with
  development data, asked outside the start path.
- `RouteProvider` for plugins that serve HTTP under their own
  namespace.
- `PublicPathProvider` for endpoints that must answer without a
  login, such as a signed webhook.

A plugin that serves a GraphQL API has a fifth option, described
under [GraphQL plugins](/plugins/graphql-plugins/). It is a separate
module, so applications without a graph never pull it in.

A plugin can also offer commands on your program's command line.
[Plugin commands](/command-line/plugin-commands/) shows how.

The exact signatures are on
[pkg.go.dev](https://pkg.go.dev/github.com/gopherium/framework/pluginkit).

## Your application owns the seam

pluginkit depends only on the standard library, and it knows nothing
about your domain. So plugins do not import pluginkit directly.
Instead your application writes a small SDK package that re-exports
pluginkit's interfaces as type aliases, and defines what a plugin
receives when it starts:

```go
package sdk

import "github.com/gopherium/framework/pluginkit"

type Plugin = pluginkit.Plugin
type Migrator = pluginkit.Migrator

type Deps struct {
	DatabaseURL string
	Getenv      func(string) string
}
```

A Go type alias is the same type under a second name, not a copy. So
a plugin written against your SDK satisfies the host without ever
importing pluginkit. `Deps` is entirely yours: put your database
URL, your services, whatever plugins need.

## Where it sits

pluginkit is a sibling of [authentication](/authentication/overview/),
extracted from a working product the same way, and it has no
third-party dependencies. It lives in the framework repository as
`github.com/gopherium/framework/pluginkit`. Releases up to 0.5.1
came from `github.com/gopherium/pluginkit`, now archived.

Read on with the [host lifecycle](/plugins/host-lifecycle/), then
the [wiring generator](/plugins/wiring-and-manifests/).

## Upgrading from 0.12.0

These changes can stop code or manifests written for 0.12.0 from
working:

- The module needs Go 1.27.4.
- `Protect` takes the plugin id first and a `RouteSettings` last. The
  `RouteSettings` holds your middleware as `Wrap`, beside the required
  `Answer` and `Report`. See
  [guarding a namespace](/plugins/host-lifecycle/#guarding-a-namespace).
- The plugin type of the list you pass to `RegisterEach` needs an
  `ID() string` method. A `Register` that answers no plugin, or a plugin
  whose `ID` is not its manifest id, now fails at `register`. See
  [registering plugins one by one](/plugins/wiring-and-manifests/#registering-plugins-one-by-one).
- `description` is read into `Manifest.Description` and no longer sits
  in `Extra`.
- `wire` rejects a manifest that repeats a key in one object, holds text
  that is not valid UTF-8, or spells a key it reads in another case,
  such as `Name`. See
  [data about the plugin](/plugins/wiring-and-manifests/#data-about-the-plugin).
