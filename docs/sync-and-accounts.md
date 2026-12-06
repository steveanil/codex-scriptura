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
- **Payload:** the backup document in [backup-format.md](backup-format.md), unchanged: every record
  carries an id and `modified`, and the format version tells an older client to stop.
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
device, where the newest snapshot of each device is the merge input. One file per device is the
same design with retention set to one and without its safety. The rules that go with it:

- **A sync** lists the snapshots, downloads the newest of each device that it has not merged yet,
  merges by the rules in #62, and uploads one new snapshot of the merged state. Each snapshot
  records which snapshots it merged.
- **Tabs.** One tab syncs at a time, through the browser's Web Locks API. If two tabs upload
  anyway the result is two valid snapshots, not a lost one.
- **Retention.** Keep the newest few snapshots of each device plus a few dated ones (numbers to
  settle). Pruning deletes only snapshots this device has decrypted and merged, never the newest
  of any device.
- **Retired devices.** The device list is read from the snapshots. A device that has not uploaded
  for a long time is shown with its last sync date and leaves the list only when the user removes
  it; nothing forgets a device on a timer. Tombstones are kept while any listed device has not
  merged them. A removed device that comes back is told so and rejoins through a reviewed merge,
  so it cannot quietly bring deleted records back.
- **Undecryptable snapshots** are skipped with a warning. They are never overwritten, never
  pruned automatically, and never treated as "nothing there".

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
moving to a new machine wants. Merging the portable set needs a `modified` stamp for it and a
separate one for the reading position; both are additive changes to the backup document. Not
built before #62.

### 4.3 Encryption envelope

Two requirements shape it. A wrong passphrase has to be told apart from a damaged file, because
the first is a typo and the second is data loss. And changing the passphrase should not mean
re-encrypting every retained snapshot. Both come from an existing standard in which the
passphrase-derived key wraps a random content key: a failed unwrap is a wrong passphrase, a failed
content decryption is a damaged file, and a new passphrase rewraps one small key. JWE with PBES2
key wrapping is the obvious candidate, and every part of it (PBKDF2, AES key wrap, AES-GCM) is in
WebCrypto. Evaluate it before considering anything homemade; a homemade header needs a written
reason. The salt, algorithm names and iteration count sit in the cleartext header so the count
can be raised later. WebCrypto has no Argon2 or scrypt, so the passphrase key comes from PBKDF2;
time the iteration count on a low-end phone.

## 5. What this unlocks on the roadmap

- **v0.8.0** gains: "Client-side E2EE sync via user-owned storage (Google Drive first)".
- **v1.4.0** gains: "Community backend on a managed provider (Supabase), accounts optional".
- The **Offline Bundle Generator** (v2.0.0) reuses the same export payload format.
