---
title: Plugin settings
description: How your application checks the settings a plugin declares and works out their values.
---

A plugin declares its settings in the `settings` list of its
`plugin.json`, as shown in
[data about the plugin](/plugins/wiring-and-manifests/#data-about-the-plugin).
The `settings` package checks those declarations, names the environment
variable each setting is read from, and works out each value. Your
application calls it. The generator never does.

The package is `github.com/gopherium/framework/pluginkit/settings`. It
sits inside the pluginkit module, so it adds no dependency. Every name
is on
[pkg.go.dev](https://pkg.go.dev/github.com/gopherium/framework/pluginkit/settings).

## Checking what a plugin declares

Call `Check` for each plugin before it registers. Say the events plugin
declares two settings:

```json
{
  "id": "events",
  "name": "Events",
  "backend": "github.com/you/myapp/plugins/events",
  "settings": [
    { "key": "max_seats", "type": "count", "default": "4", "min": 1, "max": 50 },
    { "key": "api_key", "type": "secret" }
  ]
}
```

`manifest` is that plugin's `wire.Manifest`:

```go
rules := settings.Rules{Prefix: "MYAPP_", Reserved: []string{"job_", "db_"}}
schema, err := settings.Check(manifest.ID, manifest.Settings, rules)
if err != nil {
	return fmt.Errorf("plugin %s: %w", manifest.ID, err)
}
```

`Rules` holds what your application sets once for every plugin.
`Prefix` starts every variable name. `Reserved` lists the starts of keys
your application keeps for itself. It is a different list from
`wire.Config.Reserved`, which holds plugin ids.

`Check` returns a `Schema`, the checked list of the plugin's settings.
Its `Fields` keep the manifest's order. Each field holds its `Key`,
`Type`, `Env`, `Default`, `Min`, `Max` and `Options`.

`Check` stops at the first problem, in manifest order. It returns an
empty `Schema` and an error in the form
`settings[<index>] <key>: <problem>`, where the index counts from 0. A
plugin with no settings gets a `Schema` with only its `ID`, and no check
runs.

### The seven types

The `type` of a setting decides what a value must be and what default
it takes:

| Type | A value must be | Its default |
| --- | --- | --- |
| `text` | Any text, spaces around it trimmed | Optional, any text |
| `count` | A whole number, within `min` and `max` when given | Required, a whole number within the bounds |
| `flag` | True or false, in any spelling Go's `strconv.ParseBool` takes, such as `1` or `FALSE` | Optional, true or false when given |
| `duration` | A Go duration above zero, such as `30s` | Required, a duration above zero |
| `choice` | One of its `options` | Required, one of the options |
| `secret` | Any text, as written, from the environment only | None, because `plugin.json` is public |
| `lines` | A comma list, each item trimmed and empty items dropped | Optional, any list |

`min` and `max` apply only to a count. They must be whole numbers, and
`min` may not stand above `max`. `options` apply only to a choice. A
choice needs at least one, and no option may start or end with a space.
No type takes `of`.

Some errors `Check` returns:

```text
settings[0] max_seats: a count needs a default
settings[0] max_seats: the default must stand at or below 50, got "60"
settings[0] order: the default must be one of newest, oldest, got "random"
settings[0] title: a text setting takes no of field
settings[0] size: type "picker" is not one of text, count, flag, duration, choice, secret, lines
```

The error for a secret's default never quotes it:
`settings[0] token: a secret takes no default, because plugin.json is public`.

### Keys and ids

A key names one setting inside its plugin. It is lowercase words of
letters and digits, joined by one underscore, and it starts with a
letter. So `max_seats` and `page2` pass. `Max__Seats`, `_title`,
`title_`, `2title` and `max-seats` are rejected with
`a key is lowercase words joined by one underscore`.

A key may not start with an entry of `Rules.Reserved`, matched as plain
text. With `job_` and `db_` reserved, `job_every` is rejected with
`a key must not start with job_ or db_`. `job`, `jobs` and
`my_job_every` pass. An empty `Reserved` reserves nothing.

A key declared twice is rejected with
`settings[1] title: the key is declared twice`.

The plugin id becomes part of each variable name. So a plugin that
declares at least one setting may not hold two hyphens in a row in its
id, or end it with one. This error has no `settings[<index>]` in front:

```text
the id notes--pro must not hold two hyphens in a row or end with one when the plugin has settings
```

A plugin with no settings keeps any id the generator takes.

## The variable of each setting

Each setting is read from one environment variable. Its name joins four
parts:

- your prefix,
- the plugin id in capitals, with each hyphen turned into an underscore,
- two underscores,
- the key in capitals.

The prefix is used as written, so end it with an underscore.
`settings.Name("MYAPP_", "events-pro", "max_seats")` returns
`MYAPP_EVENTS_PRO__MAX_SEATS`. After `Check`, each `Field.Env` holds
that name, so the events plugin's `max_seats` is read from
`MYAPP_EVENTS__MAX_SEATS`.

## Working out the values

`Resolve` turns the checked settings into values. It reads no
environment itself. You pass it the values you found, keyed by variable
name. This code continues the first example:

```go
found := make(map[string]string, len(schema.Fields))
for _, field := range schema.Fields {
	found[field.Env] = os.Getenv(field.Env)
}
values, err := schema.Resolve(found)
if err != nil {
	return fmt.Errorf("plugin %s: %w", manifest.ID, err)
}
maxSeats := values["max_seats"].Count
```

A value found wins over the default. For every type but a secret, a
value that is empty or only spaces counts as unset, so the default
applies. A secret takes only the value as written and never a default.
For a secret, only an empty value counts as unset. With neither a value
nor a default, the field gets the zero value of its type, such as empty
text, `0` or `false`.

`Resolve` stops at the first value its type rejects, in manifest order.
The error puts the variable in front, such as
`MYAPP_EVENTS__MAX_SEATS: must stand at or above 1, got "0"`. It never
quotes a secret.

`values` is a `settings.Values`, a map keyed by setting key. Each type
fills one field of its `Value`. `text` and `choice` fill `Text`, `count`
fills `Count`, `flag` fills `Flag`, `duration` fills `Duration`, `lines`
fills `Lines`, and `secret` fills `Secret`. A `lines` value of only
commas, such as `,`, gives an empty list in place of the default.

Check and resolve each plugin's settings before it registers. Then hand
the values to the plugin in the `Deps` you build for it, see
[Registering plugins one by one](/plugins/wiring-and-manifests/#registering-plugins-one-by-one).

## Secrets

A secret's value sits in `Value.Secret` as a `settings.Hidden`, a type
that keeps its text out of every print. Call `Reveal` to get the text:

```go
apiKey := values["api_key"].Secret.Reveal()
```

`Reveal` returns an empty string when the environment held no value.
Printing a `Hidden`, logging it with `slog` or encoding it as JSON gives
`set`, or `not set` when there is no value. That holds even inside a
`Value`, a `Values` map, a slice or a pointer. So a log line of all the
values never shows the secret.
