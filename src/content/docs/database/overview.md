---
title: One database handle
description: What dbkit is, the addresses it reads, and the shared types every engine uses.
---

[`dbkit`](https://pkg.go.dev/github.com/gopherium/framework/dbkit)
gives your program one database handle and the pieces every part of
the program shares around it. A handle is the `*sql.DB` your code
runs its queries on.

## Why one handle

Open one `*sql.DB` for the site and pass it to everyone: your stores,
your accounts, your command line and your plugins. Never let a part
open its own.

On SQLite this rule keeps the file safe. A second copy of the SQLite
library keeps its own lock state. Code that opens and closes the
database file drops SQLite's locks. Either one can corrupt the file.
Many connections through one copy of SQLite are safe.

One handle also means one connection cap, so memory stays bounded,
and one set of connection rules for every query.

## Addresses

`EngineOf` reads which engine an address names:

| Address | Engine |
| --- | --- |
| `postgres://user@db/site` or `postgresql://...` | `dbkit.Postgres` |
| `sqlite:/srv/site/site.db` | `dbkit.SQLite` |

A SQLite address is `sqlite:` followed by a plain path. `SQLitePath`
returns that path. dbkit refuses `sqlite://`, `:memory:`, a `file:`
URI, and any `?`, `#` or `%` in the address. So an address can never
switch a connection rule off. Every refused address matches
`dbkit.ErrAddress`, and its message never repeats the address, which
may hold a password.

## Error classes

dbkit names five classes of database error. Test for one with
`errors.Is`:

| Class | Means |
| --- | --- |
| `ErrBusy` | a lock stayed taken past the engine's wait |
| `ErrUnique` | a unique or primary key constraint failed |
| `ErrForeignKey` | a foreign key constraint failed |
| `ErrNotNull` | a not null constraint failed |
| `ErrCheck` | a check constraint failed |

The classified error still wraps the driver's own error.

## Go functions for SQL

SQLite can call Go functions from SQL. Build the list once at start
with `NewFunctionList` and pass the same list to every open.
`CaseFold` is a ready entry named `casefold`, because SQLite's `LIKE`
folds case for ASCII letters only:

```go
functions, err := dbkit.NewFunctionList(dbkit.CaseFold())
```

```sql
SELECT id FROM core_items WHERE casefold(title) = casefold($1)
```

## Searching with LIKE

In a `LIKE` pattern, `%` matches any text and `_` matches any one
character. A search that wraps the typed text in `%` signs also
reads the `%` and `_` the person typed as wildcards. A search for
`50%_off` then finds `500_off` and `50x_off` too.

`dbkit.EscapeLike` puts a backslash before every `%`, `_` and
backslash in the term, so each one matches only itself. Pass the
backslash as a parameter after `ESCAPE`. The query is the same on
both engines:

```go
rows, err := share.Query(ctx,
	"SELECT id, title FROM core_items WHERE title LIKE $1 ESCAPE $2",
	"%"+dbkit.EscapeLike(term)+"%", `\`)
```

Keep the `ESCAPE` clause. SQLite has no escape character of its
own, so without it the escaped term matches nothing there. Keep the
backslash out of the query text too. PostgreSQL reads `ESCAPE '\'`
fine, but a backslash in a PostgreSQL string makes the share report
the statement as a write, as [the observer](/database/shares/#the-observer)
explains.

## Transactions on the handle

`dbkit.InTx` runs a function in one write transaction on the handle.
It commits when the function returns nil. It rolls back when the
function returns an error, panics or stops early, as `t.Fatal` does
in a test:

```go
err := dbkit.InTx(ctx, db, func(tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, "DELETE FROM core_drafts WHERE id = ?", id)
	return err
})
```

The context you pass bounds the whole transaction. A failed rollback
comes back joined to the function's error. A failed commit comes back
as the commit's error, and the database keeps nothing of it.

A plain transaction sends your SQL to the driver as written, so use
each engine's own placeholders, `?` on SQLite and `$1` on PostgreSQL.
A plugin uses `Begin` on its [share](/database/shares/) instead, which
rewrites `$1` for both engines and keeps the share's limits.

On SQLite, `InTx` takes the write lock at once, since every write
transaction starts with `BEGIN IMMEDIATE`. For a read, open a
transaction with `db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})`,
which never waits for the writer, as [SQLite](/database/sqlite/)
explains.

## Running a statement with each migration

`Migrate` applies your migrations, on
[PostgreSQL](/database/postgres/#migrations) and on
[SQLite](/database/sqlite/#migrations). You may want to keep a record of
your own for each migration that ran. If you write it after `Migrate`
returns, a crash before that write loses the record. So give `Migrate`
the SQL statement that writes it:

```go
err := postgres.Migrate(ctx, db, postgres.Migrations{
	Table: "core.goose_db_version",
	FS:    migrations,
	StatementsByVersion: map[int64]postgres.VersionStatement{
		2: {
			Query: "INSERT INTO core.applied (version, program) VALUES ($1, $2)",
			Args:  []any{2, programVersion},
		},
	},
})
```

The key `2` is the migration's version, the number that starts its file
name, as in `00002_add_pages.sql`. The statement runs in the transaction
that applies this migration, right after the migration itself. Both are
saved, or neither is. When a later migration fails, the ones before it
keep their records.

`sqlite.Migrations` has the same field. On SQLite, write the
placeholders as `?1` and `?2`, and the table as `core_applied`.

Keep in mind:

- Create the table you write to in that migration or an earlier one.
- A migration that already ran does not run its statement, even when you
  add the statement later.
- Neither the statement nor its migration file may start or end a
  transaction. A `COMMIT` there ends the transaction early, and the two
  are no longer saved together.
- On SQLite, write only to your main database file, never to one added
  with `ATTACH`. After a crash, SQLite can keep the change in one file
  and lose the change in the other.

`Migrate` returns an error and runs no migration when a statement has an
empty `Query`, when its version has no SQL migration, or when its file
is marked `-- +goose NO TRANSACTION`.

`StatementsByVersion` needs `dbkit/postgres` after v0.4.0 or
`dbkit/sqlite` after v0.5.0. When no such version is released yet, get
it from the main branch with
`go get github.com/gopherium/framework/dbkit/postgres@main`, or the same
command with `dbkit/sqlite`.

## Names and types on SQLite

Several owners keep their tables in the one SQLite file, so they
agree on these rules:

| Topic | Rule |
| --- | --- |
| Table names | a prefix replaces the PostgreSQL schema: `auth_users`, `gonsole_records`, `core_...`, `plugin_...` |
| Index names | take the same prefix, since SQLite scopes them to the file |
| Migrations | each owner keeps its own goose version table, such as `core_goose_db_version` |
| NOT NULL | every column PostgreSQL declares NOT NULL, primary keys included |
| Ids | `TEXT` in `uuid.UUID.String()` form, never a 16-byte blob |
| Times | `INTEGER` UTC microseconds, read with `dbkit.Time` |
| Booleans | `INTEGER` 0 or 1 |
| JSON | `TEXT`, read with `json_extract` and `json_each` |
| Hashes | `BLOB` |

`dbkit.Time` writes a time as microseconds and reads it back in UTC.
Scan a nullable column into a `*dbkit.Time`, which stays nil for
NULL.

## The import rule

Only dbkit imports a SQLite driver and only dbkit opens a handle.
Give your program the depguard and forbidigo rules from the
[dbkit README](https://github.com/gopherium/framework/tree/main/dbkit#the-import-rule).
forbidigo matters because `sql.Open("sqlite", path)` needs no driver
import to skip every connection rule.
