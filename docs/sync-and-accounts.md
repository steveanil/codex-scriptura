# Sync & Accounts Strategy

> **Status:** Design document (targets v0.8.0 for personal sync; v1.4.0 for community backend).
> Decision from the July 2026 review: **no user accounts for personal use - ever, if we can help it.**
> Sync and backup are delivered without Codex Scriptura holding anyone's data; accounts appear
> only if/when community features genuinely require them, and remain optional even then.

---

## 1. Why "no accounts" is a feature

Codex Scriptura is offline-first and local-only. Everything a user creates - highlights, notes,
prayer-adjacent annotations, reading history - lives in their browser. This is a *differentiator*,
not a limitation:

- **Privacy:** religious annotation data is sensitive (doubts, prayers, personal study). The
  strongest privacy guarantee is not holding the data at all.
- **No liability:** no credential storage, no breach surface, no GDPR/CCPA data-controller
  obligations, no backend bill.
- **Trust story:** "your data never leaves your device unless *you* send it somewhere *you* own"
  is a pitch no incumbent Bible platform can make.

What users actually want from accounts is **backup** and **multi-device sync**. Both are
deliverable without accounts.

---

## 2. The three phases

### Phase 0 - Export/Import as backup (pulled forward to v0.5.0: #60, #61, #277)
The bidirectional JSON export/import **is** the backup story. Ship it early and make it prominent
(Settings → "Back up my library"). Everything below builds on the same export schema.

### Phase 1 - Client-side E2EE sync to user-owned storage (v0.8.0)
Sync the export payload to storage *the user already owns* - Google Drive first (largest install
base), Dropbox later. Key properties:

- **OAuth happens in the browser; no server of ours ever sees a token.** The exact flow is pending
  a spike (#62). Google's documented browser-only path is the Identity Services token model: a
  short-lived access token, no refresh token, and a new token only from a user gesture such as a
  button press. So sync on the web is something the user starts, not a background process.
  Whether an authorization code flow with PKCE can run from a web origin without a client secret
  is not documented by Google and has to be proven before anything is designed on it.
- **Google Drive `appDataFolder`** scope: an app-private folder, no access to the user's other
  files - narrowest possible permission, easiest consent screen. The folder is hidden from the
  user and from the Drive UI, and Drive deletes it when the user removes the app, so it is a sync
  location, not a backup the user can see or copy.
- **End-to-end encrypted:** the payload is encrypted with WebCrypto (AES-GCM) using a key derived
  from a user passphrase (PBKDF2, high iteration count). Google stores ciphertext. Losing the
  passphrase loses the sync copy - communicated clearly at setup ("this is a backup key, write it
  down"). Unencrypted sync is *not* offered; one mode, no confusing choice. Standard primitives in
  a standard envelope only: no custom cryptographic construction without a written justification
  (see 4.3). A remote copy the app cannot decrypt is never overwritten or deleted automatically.
- **Payload:** the backup document in [backup-format.md](backup-format.md), with no second schema:
  every record carries an id and `modified`, and the format version tells an older client to stop.
  Sync does need two fields that document does not have yet, both on the settings record. Section
  4.2 says what they are and what they owe older files and older builds.
- **Merge model (v1):** per-record last-write-wins using the `modified` timestamps every backed-up
  record carries (the backup merge already works this way), plus tombstone records for deletions
  (#59). The `synced` field on `Annotation` is not part of this: it is set to `false` when a
  record is created and never read, and #59 decides whether it stays. Whole-payload snapshot sync
  is acceptable at v1 scale (annotations are KBs, not MBs); per-record delta sync (CRDT) is a
  later optimization, not a prerequisite.
- **What syncs:** annotations, tags, saved searches, scratch pad, the portable preferences (see
  4.2), custom narratives.
  **What never syncs:** seeded datasets (verses, entities, cross-refs - re-seedable on any device)
  and device-specific preferences.
- **Sync is not a backup.** A synced copy follows every deletion and every bad merge to every
  device. The file export of Phase 0 stays the backup, and turning sync on must not quiet the
  backup reminder (#489). Keeping earlier snapshots is part of 4.1.

### Phase 2 - Managed provider for community features only (v1.4.0)

> One exception precedes this phase: a stateless, credential-holding proxy for licensed translation providers may run earlier. It stores no user study data and creates no accounts. See [architecture-decisions.md](architecture-decisions.md) D13.
Shared study guides, published annotation layers, plugin-marketplace ratings, and forkable reading
plans require data that lives *between* users - that genuinely needs a backend and accounts.

- **Provider:** a managed service - **Supabase recommended** over Firebase for this project:
  Postgres + row-level security fits the relational data (annotation layers, subscriptions,
  ratings); it's open-source and self-hostable (aligned with project values, and an exit hatch
  from vendor lock-in); auth supports OAuth and passkeys out of the box. Firebase is a fine
  fallback if realtime collaboration ever dominates the requirements.
- **Auth rules:** passkeys or third-party OAuth **only** - never roll our own password auth.
- **Accounts are strictly optional.** The entire local experience, including Phase 1 sync, works
  with no account forever. An account unlocks only publishing/subscribing/social features.
- **Published content is public by design** (that's its purpose), so E2EE doesn't apply to it.
  Private user data continues to live locally / in Phase 1 sync - the community backend never
  becomes a silent home for private notes.

---

## 3. Google Drive OAuth vs. Supabase/Firebase - different jobs

These are commonly confused because both "put data in the cloud." They occupy different roles:

| | **User-owned storage (Drive/Dropbox OAuth)** | **Managed provider (Supabase/Firebase)** |
|---|---|---|
| **Job** | Transport for *personal* backup/sync | Backend for *shared/community* data |
| **Who owns the data** | The user (their Google account) | You (the app operator) hold it for users |
| **Account with us needed** | No | Yes |
| **Infra we run / pay for** | None | Database, auth, storage, egress |
| **Legal/privacy posture** | We're not a data controller | Full data-controller obligations (privacy policy, GDPR export/delete, breach liability) |
| **E2EE** | Yes, always (we only ever handle ciphertext) | Possible for personal blobs; impossible for content meant to be shared/queried server-side |
| **Enables** | Backup, multi-device sync | Sharing, publishing, subscriptions, ratings, group study, realtime collaboration |
| **Cannot do** | Anything involving another user | Being "zero-knowledge" for public content |

**Can Supabase/Firebase eventually replace Drive OAuth?** Technically yes - a managed provider can
store personal E2EE sync blobs too, and some local-first apps use only that. But replacing Drive
sync with Supabase sync would mean: every syncing user now needs an account, we pay for their
storage, and we hold (encrypted) personal data with all the posture change that implies. That
trades away the project's core privacy differentiator for no user-visible gain.

**Decision:** the two *coexist* long-term with distinct jobs:

1. **Drive/Dropbox E2EE sync stays the default personal path** - accountless, zero-knowledge.
2. **Supabase arrives only with community features** and touches only community data.
3. *Optional convenience (post-v1.4.0):* users who already have an account for community features
   may choose Supabase as an alternative personal-sync target (still E2EE, same encrypted payload
   format - the sync engine treats Drive/Dropbox/Supabase as interchangeable "remotes"). This is
   an offering, never a migration.

---

## 4. Implementation notes for Phase 1

- The sync engine consumes the backup document ([backup-format.md](backup-format.md)), which
  already exists; sync is "export, encrypt, upload; download, decrypt, import(merge)".
- Abstract the remote as a tiny interface (`list/get/put` on named blobs, plus `delete` if
  snapshots are pruned, see 4.1) so Drive, Dropbox, and later Supabase are drop-in providers.
- The Google OAuth client ID is public and no secret ships with the app. Which flow that allows
  is the open question in Phase 1 above.
- Sync state machine must tolerate: expired tokens (there is no silent renewal; the user is asked
  to tap again), quota errors (403 or 429, retried with backoff), and concurrent uploads from
  other devices and other tabs (4.1).
- Prerequisite, done: user-created data lives in enumerable Dexie tables (nav history moved out
  of `settings` into `kv` in schema v18).
- Prerequisite, open: an enforced Content-Security-Policy in production (#492) ships before sync
  does. Notes are unencrypted in IndexedDB, and sync adds a token and a key to the page.

### 4.1 Concurrent uploads

Drive v3 documents no conditional write: `files.update` takes no precondition and the file
resource has no etag. "Compare the remote version, then upload" is therefore not atomic and
cannot be the guard. The layout has to make overwriting someone else's upload impossible instead.
Two layouts were compared on 2026-12-06:

| | One file per device, overwritten | Immutable snapshots (a new file per upload) |
|---|---|---|
| Two devices upload at once | safe, different files | safe, different files |
| Two tabs on one device upload at once | the same file, so the race is back; Drive also allows two files with one name, so "find or create" can leave duplicates | safe, two new files, both valid |
| A failed or interrupted upload | can damage the device's only remote copy | the previous snapshot is untouched |
| History | none, each upload replaces the last | built in, older snapshots stay until pruned |
| Cost | one file per device | more files, needs a pruning rule |

Direction, to confirm in the spike with two devices and two tabs: immutable snapshots named by
device, where the merge input is every snapshot that no other snapshot has incorporated. The
newest snapshot of each device is not enough. Two uploads from one device can each hold something
the other lacks: two tabs that read the data a moment apart and finish in the other order, or a
copied browser profile. A reader that takes only the later file never sees what the earlier one
alone held, although that file is still there. One file per device is the same design with
retention set to one and without its safety. The rules that go with it:

- **Ancestry.** Each snapshot records the snapshots it incorporates: every snapshot it merged, and
  the device's own previous snapshot for as long as the local data still descends from it. After a
  Replace import or a data clear it does not, and the next snapshot must not claim it. A snapshot
  that no other snapshot lists is a head. Where the list is kept (the file's own metadata or its
  encrypted body) decides whether heads can be found from a listing alone; settle that in the
  spike.
- **A sync** lists the snapshots, downloads every head it has not merged yet, merges by the rules
  in #62, and uploads one new snapshot of the merged state that lists them all. Merging a snapshot
  twice changes nothing, so when the ancestry is in doubt the snapshot is treated as a head and
  merged.
- **Tabs.** One tab syncs at a time, through the browser's Web Locks API. If two tabs upload
  anyway the result is two heads, and the next sync on any device merges both.
- **Retention.** Keep a few recent snapshots plus a few dated ones (numbers to settle). Pruning
  deletes only a snapshot that this device has decrypted and merged and that a retained snapshot
  incorporates. A head is never pruned, however old it is.
- **Retired devices.** The device list is read from the snapshots. A device that has not uploaded
  for a long time is shown with its last sync date and leaves the list only when the user removes
  it; nothing forgets a device on a timer. Tombstones are kept while any listed device has not
  merged them. A removed device that comes back is told so and rejoins through a reviewed merge,
  so it cannot quietly bring deleted records back.
- **Undecryptable snapshots** are skipped with a warning. They are never overwritten, never
  pruned automatically, and never treated as "nothing there". What such a snapshot incorporated
  may not be readable either, so the snapshots it merged stay heads and are merged as usual.

### 4.2 Preferences: portable and device-specific

Preferences are one record today, with no timestamp, and a backup merge always keeps the local
copy. Sync needs a finer rule. A preference is portable when it describes the reader or something
they made, and device-specific when it depends on the screen or on what is installed there.

| Preference | Kind | Why |
|---|---|---|
| `highlightPresets` | portable | the reader's own palette and names |
| `readingSpeed` | portable | describes the reader |
| `startup` | portable | a habit, not a property of the screen |
| `reader.showVerseNumbers`, `showRedLetters`, `showFootnotes`, `paragraphMode` | portable | how the reader wants scripture presented |
| `lastBook`, `lastChapter` | portable, with their own timestamp | continuing where you left off is the point of a second device, and the position changes far more often than anything else |
| `theme`, `accentColor`, `accentColorLight` | device-specific | appearance is chosen per screen |
| `fonts` (families and size) | device-specific | depends on the screen and on the fonts available |
| `reader.lineHeight`, `columnWidth`, `density` | device-specific | layout for one screen size |
| `studyRailWidth` | device-specific | pixels on one screen |
| `activeTranslation` | device-specific | it may not be installed elsewhere, and only an explicit choice writes it (D17) |

This governs sync and merge only. A Replace import still restores every preference, which is what
moving to a new machine wants.

**What this adds to the backup document.** Merging the portable set needs a `modified` stamp for
it and a separate one for the reading position. Both are new optional fields on the settings
record, which has no timestamp today. Not built before #62. What they have to respect:

- **Older files still import.** A file written before the stamps exist has none. A missing stamp
  reads as 0, the rule the format already uses for tags written before `modified` existed, so the
  local preferences win, which is what a merge does today.
- **Merge and Replace keep their meaning.** A file merge still leaves the device-specific
  preferences alone, and a Replace still restores every preference.
- **Older builds are the open case.** By the rules in [backup-format.md](backup-format.md) a new
  optional field is an additive change and `version` stays at 1. That is not enough here. A build
  that does not know the stamps keeps unknown fields and writes them back as they are, so after a
  Replace import of a newer file it carries a stamp it never updates while the preferences under
  it go on changing. When that browser updates, the stale stamp makes its newer preferences lose a
  merge. Decide in #62 before building: either the stamps are treated as a breaking change and
  bump `version`, so an older build refuses the file, or a stamp is trusted only when the build
  that last wrote the preferences is known to maintain it.

### 4.3 Encryption envelope

Two requirements shape it. A wrong passphrase should be told apart from damage as far as that can
honestly be done, because the first is a typo and the second is data loss. And changing the
passphrase should not mean re-encrypting every retained snapshot. An existing standard in which
the passphrase-derived key wraps a random content key gets most of the way: a new passphrase
rewraps one small key, and once the unwrap has succeeded a failed content decryption is a damaged
file.

A failed unwrap proves less. AES key wrap (RFC 3394) reports an integrity failure without saying
what caused it, so a wrong passphrase and damage to the wrapped key, the salt or the parameters in
the header all fail the same way. The app reports it as "wrong passphrase, or the encryption data
of this snapshot is damaged", never as a wrong passphrase alone, and it does not treat the
snapshot as readable or as empty (4.1). Only an independent check may narrow that down. Whether
one exists is for the spike: the same passphrase opening another snapshot shows the passphrase is
right only if both were written under it.

JWE with PBES2 key wrapping is the obvious candidate, and every part of it (PBKDF2, AES key wrap,
AES-GCM) is in WebCrypto. Evaluate it before considering anything homemade; a homemade header
needs a written reason. The salt, algorithm names and iteration count sit in the cleartext header
so the count can be raised later. WebCrypto has no Argon2 or scrypt, so the passphrase key comes from PBKDF2;
time the iteration count on a low-end phone.

## 5. What this unlocks on the roadmap

- **v0.8.0** gains: "Client-side E2EE sync via user-owned storage (Google Drive first)".
- **v1.4.0** gains: "Community backend on a managed provider (Supabase), accounts optional".
- The **Offline Bundle Generator** (v2.0.0) reuses the same export payload format.
