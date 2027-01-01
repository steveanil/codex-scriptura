# Backup format

The backup file (Settings > Data > Export backup) is one JSON document holding everything a user made in one browser. The E2EE sync payload (#62, v0.8.0) is this same document, encrypted; sync does not get a second schema. Code: `src/lib/utils/backup-format.ts` (shape, validation, merge plan, all pure) and `src/lib/utils/backup.ts` (database reads and writes).

## The document

```jsonc
{
  "format": "codex-scriptura-backup",   // anything else is refused
  "version": 1,                         // see Versioning
  "exportedAt": 1795313395212,          // ms since epoch
  "app": "2026-09-22",                  // What's New id of the build that wrote it
  "settings": { "id": "default", ... }, // UserPreferences, one record
  "annotations": [ Annotation, ... ],
  "tags": [ Tag, ... ],
  "savedSearches": [ SavedSearch, ... ],
  "scratchPad": { "content": "...", "droppedVerses": [...], "modified": 1795313395000 }  // optional
}
```

Record types are the ones in `packages/core/src/types.ts`. Every record in the three lists has a string `id`, unique within its list, and a last-write timestamp:

| Record | Timestamp | When it is absent |
|---|---|---|
| Annotation | `modified` (always present) | - |
| Tag | `modified` | written before the field existed: read as 0 |
| Saved search | `modified` | read as `created` |
| Scratch pad | `modified` | read as 0 |

The app stamps `modified` on every save (`saveAnnotation`, `saveTag`, `saveSearch`, the scratch pad store). Settings are a single record with no timestamp.

The export reads every table inside one read transaction, so a file never holds half of a write.

## Validation

`parseBackup` checks every record of every type before any transaction opens, and refuses the whole file if one record is bad. Each problem names the record (type, position, id) and the reason. It checks the fields the app reads: annotation type, book, `verseStart`/`verseEnd` as OSIS verse ids in that book, text, tag lists and timestamps; tag name and colour; saved search query, translations and filters; the settings the reader and Settings depend on; the scratch pad's text and verse blocks. Ids repeated within one list are an error.

Fields the parser does not know are kept, not rejected, and written to the database as they are.

## Versioning

- **Additive changes keep the version.** A new optional field on a record (the anchor fields from #434, say) or a new optional top-level section (the scratch pad was one) does not bump `version`. Older builds ignore what they do not know; newer builds treat a missing field as its documented default.
- **Breaking changes bump the version.** Renaming or removing a field, changing a field's meaning or type, or making a field required. The parser then migrates older files forward before validating, so every older file still imports.
- A file with a version above the build's is refused with "update the app first".
- `src/lib/utils/fixtures/backup-v1.json` is a version-1 file written by the exporter as it shipped in v0.4.2 and v0.4.3 (exported from develop at f2f36e8). It is frozen; a test imports it with the current parser.

## What is in it, and what is not

The rule: user-authored and irreplaceable goes in; caches, view state and device state stay out.

| Data | Where it lives | In the backup |
|---|---|---|
| Annotations (notes, highlights, themes, bookmarks) | `annotations` table | yes |
| Tags | `tags` table | yes |
| Saved searches | `savedSearches` table | yes |
| Preferences, including the reading position | `settings` table | yes |
| Scratch pad | `kv` `scratchPad` | yes |
| Split-pane layout | `kv` `splitPanes` (formerly `localStorage` `codex:splitPanes`) | no, view state |
| Navigation history | `kv` `navHistory`, cleared on tab close | no, view state |
| Translations the user asked for | `kv` `wantedTranslations` | no, device state; they download again |
| Installed datasets and resources | `datasets`, `resources` and the corpus tables | no, they download again |
| Search indexes | `searchIndexes` | no, a cache, rebuilt |
| What's New seen | `kv` `whatsNewSeen` | no, device state |
| Last export time | `kv` `lastBackupExport` | no, device state |
| The id of this database, for the automatic copy | `kv` `readerCopy` | no, device state |

## Import

**Merge** is last-write-wins per record. For each backup record:

| This browser has | Result |
|---|---|
| no record with that id | the backup's is added |
| an older copy | the backup's overwrites it |
| a newer copy | the local one is kept |
| the same timestamp | nothing is written |

Local records the backup does not have are kept. Settings stay as they are. The scratch pad follows the same rule as a record, and on a tie an empty local pad takes the backup's.

**Replace** makes the backup the whole truth: the annotation, tag and saved search tables are cleared and the backup written, and its settings and scratch pad replace the local ones. A file without a scratch pad section (written before it existed) leaves the local pad alone.

Both modes read local records, plan and write inside one read-write transaction, so nothing changes between the decision and the write, and a failure part way leaves the database as it was. The preview shown before importing runs the same plan on a separate read.

**Deletions do not travel.** There are no deletion records (tombstones) yet: a record deleted here comes back if a backup that still holds it is merged. Tombstones are part of sync (#59, #62).

## The automatic copy

The app keeps this document a second time by itself, outside the database (`src/lib/reader-copy.ts`, issue #633). Chrome can throw the whole database away when it is stopped by force in the middle of two writes, and the app then opens like new. The copy is for that case and is no backup: whatever clears the site's data, by hand or because the browser needs the room, removes both, and it never leaves the device.

- **Where:** the origin private file system, folder `reader-copy`. Cache Storage would not do: the service worker of every version up to v0.4.3 deletes each cache it does not know, so a rollback would delete the copy. A browser without this file system, or a private window that refuses it, has no copy.
- **Whose:** every database has an id (`kv` `readerCopy`), and a file is named `<id>.<number>.json`. A database writes and removes only files of its own id, so a new and empty one cannot write over the copy of a lost one.
- **When:** once in every start, before the installs write, and then at once after every change of notes, highlights, themes, tags, saved searches or the scratch pad. Changes of the settings alone, which every page turn makes, go into one copy every three seconds. The older file goes when the new one is closed. Every copy is the whole state, so a deletion is in it as soon as it is written. A copy that failed, or an older file that could not be removed, is tried again with the next change and when the page is hidden. Tabs take turns under a Web Lock.
- **Back:** files of another id are what a lost database left. A start merges the newest whole one by the rules above and notes the id as taken over, in one transaction. Two things differ from an import. Of two scratch pads both texts stay, unless one is empty or the one here holds the other. Settings that were changed in this database stay, and all others come from the lost one. The files go when this database has a copy of its own. Then the reader is told, with the time of the copy.
- **Waiting:** a start waits five seconds at most for the files, and thirty once it is known that they hold something lost. What comes back after that is merged into the open app.
- **Not back:** a file that is cut short is passed over for the one before it. When the database refuses the merge, the file cannot be read or is of a later version, nothing is written, the file stays and can be saved as a backup file from the message, and the next start tries again. What is written meanwhile is copied beside it.
- **Records are not validated** as they are for an import, only the document: they came out of this app's database, and one odd record must not keep the others from coming back.
- **Limits:** a tab that is closed in the same instant as a deletion can leave the older file (on a desktop 30 ms were enough, also with the processor slowed six times); the next start replaces it before the installs write. If the database is lost before that start, the deleted notes come back. The storage page of the browser's developer tools has no box for this file system, so "Clear site data" there leaves the copy and the next start brings the notes back; clearing the site's data in the browser's settings removes both. A database that is there but older than its copy, after a power cut for example, is taken for the truth and its next copy replaces the newer one.
