/* ==========================================================================
   src/d/intel/types.ts: the Intel desk and library read model.
   One file of shapes shared by the data hook, the desk, the library and the
   card pane. It mirrors db/20261212_intel_rpcs.sql field for field.
   Types and closed lists only: no logic, no imports.
   ========================================================================== */

/** What a pass can say about a card. Stored on intel_checks.status.
 *  proposed = a proposal nobody adopted. It is closed history: Library only, never on the desk. */
export const CHECK_STATUSES = [
  'do', 'test', 'parked', 'line', 'built', 'tested_no', 'covered', 'clean', 'repeat', 'ruled', 'off', 'moot', 'noted', 'proposed',
] as const
export type CheckStatus = (typeof CHECK_STATUSES)[number]

/** What the screen shows: a check status, or one of three states worked out from the card itself. */
export type EffStatus = CheckStatus | 'unchecked' | 'seen_only' | 'dropped'

/** The desk groups, in the order the rows arrive.
 *  yours: an open check with owed_by = 'ivan' (never a default). new: the results the daily check picked for Ivan,
 *  at most 3 a day (db/20261223; before it, every not-checked card). last: the newest pass,
 *  minus its nothing-to-do rows. owed: other open checks. lines: line checks. closed: nothing to do, 7 days. */
export const DESK_GROUPS = ['yours', 'new', 'last', 'owed', 'lines', 'closed'] as const
export type DeskGroup = (typeof DESK_GROUPS)[number]

/** Ivan's three areas. Stored on the card with its source. Null when no judge or pass has set it. */
export const BUCKETS = ['sales', 'content', 'system'] as const
export type Bucket = (typeof BUCKETS)[number]

export type OwedBy = 'ivan' | 'claude' | 'client'
export type CheckedBy = 'claude' | 'ivan' | 'rule'
/** live: written during a pass. exact, high: recovered from an old pass note. rule: set by a rule, nobody checked. */
export type Confidence = 'live' | 'exact' | 'high' | 'rule'
/** Where a check comes from. auto: the daily check (db/20261223). It owes nobody anything until Ivan asks for it. */
export type PassSource = 'chat' | 'backfill' | 'rule' | 'auto'
/** Who set the bucket. Never a keyword rule. */
export type LabelSrc = 'judge' | 'batch' | 'pass'

/** The newest check on a card, as list rows carry it. */
export type RowCheck = {
  id: string
  status: CheckStatus
  checked_at: string
  checked_by: CheckedBy
  /** Missing on a database from before db/20261223. */
  source?: PassSource | null
  confidence: Confidence
  reason: string
  finding: string | null
  owed: string | null
  /** On do, test and parked this is null only for the daily check: else the database fills claude when the check names nobody. */
  owed_by: OwedBy | null
  line: string | null
  wake_on: string | null
  proof: Record<string, unknown> | null
}

/** One card in a list. The same shape on the desk and in the library. It has no url on purpose. */
export type IntelRow = {
  id: string
  /** First 8 characters of id. This is the handle a pass uses. */
  id8: string
  verdict: 'keep' | 'drop'
  /** youtube | podcast | github | reddit | blog | kyle. An unknown kind must still render. */
  kind: string
  source_name: string
  /** 'yt:<video id>' on a video. A video row draws its thumbnail from this, with no url. */
  external_id: string
  duration_sec: number | null
  /** The headline, or the source title when the headline is empty. Never empty. */
  title: string
  what_new: string | null
  try_this: string | null
  applies_to: string | null
  drop_reason: string | null
  type: 'try' | 'know' | null
  score: number
  /** Null unless a judge or a pass set it (label_src is then set too). */
  bucket: Bucket | null
  label_src: LabelSrc | null
  created_at: string
  published_at: string | null
  seen_at: string | null
  eff_status: EffStatus
  /** Null when the card is not on the desk (seen only, proposed, closed over 7 days ago, dropped). */
  group: DeskGroup | null
  /** True on do, test and parked when the check is over 14 days old.
   *  True on a not-checked card that was already there at the last pass (an older card, folded with its date). */
  stale: boolean
  n_notes: number
  check: RowCheck | null
}

export type DeskCounts = {
  /** Open checks with owed_by = 'ivan', 14 days old or less. 0 means: draw no "Waiting on you" at all. */
  yours: number
  yours_stale: number
  /** Not-checked cards that came after the last pass. */
  new: number
  /** Not-checked cards that were already there at the last pass. */
  new_older: number
  /** Kept cards the daily check has not reached. They are not on the desk. Missing on a database from before db/20261223,
   *  where new and new_older count them. */
  waiting?: number
  /** Rows of the newest pass that are not nothing-to-do. */
  last: number
  /** Open checks not owed by Ivan, 14 days old or less, wherever they are drawn. "Claude owes N". */
  owed: number
  owed_stale: number
  lines: number
  closed_7d: number
}

export type DeskTotals = {
  keeps: number
  drops: number
  /** Kept cards with at least one check. */
  checked: number
  /** Kept cards marked seen that no pass has a finding for. */
  seen_only: number
  built: number
  proposed: number
  notes: number
}

export type LastPass = {
  pass_key: string
  ran_at: string
  source: 'chat' | 'backfill' | 'rule'
  n_cards: number
  counts: Partial<Record<CheckStatus, number>>
  asked: string | null
}

/** intel_desk_v1(). The counts are never capped. The rows are: every yours, new and last; 150 owed; 40 lines; 60 closed.
 *  Row order: yours, new (fresh then older, newest first), last (built first), owed, lines, closed. */
export type DeskSnap = {
  v: 1
  generated_at: string
  /** When the feed last wrote a card. Null on an empty table. */
  feed_read_at: string | null
  counts: DeskCounts
  totals: DeskTotals
  /** Cards in the closed group, by status. */
  closed_by_status: Partial<Record<CheckStatus, number>>
  /** The newest pass that recorded a card, from any source. Null before the first one. */
  last_pass: LastPass | null
  rows: IntelRow[]
}

export type LibraryScope = 'keeps' | 'drops' | 'all'
/** A status from the closed list, or open (do, test, parked), or checked (any check). */
export type LibraryStatus = EffStatus | 'open' | 'checked'

/** Arguments of fetchLibrary. Every key is optional. They map to p_scope, p_status and so on.
 *  There is no search key: the search runs in the app over the rows already loaded. */
export type LibraryArgs = {
  scope?: LibraryScope
  status?: LibraryStatus | null
  bucket?: Bucket | 'none' | null
  kind?: string | null
  notes?: boolean
  /** 1 to 1000. Default 1000. */
  limit?: number
  offset?: number
}

/** intel_library_v1(...). Newest first. The facets count the scope, before the status and bucket filters. */
export type LibrarySnap = {
  v: 1
  scope: LibraryScope
  total: number
  facets: {
    status: Partial<Record<EffStatus, number>>
    bucket: Partial<Record<Bucket | 'none', number>>
  }
  rows: IntelRow[]
}

export type CardCheck = RowCheck & {
  duplicate_of: string | null
  ivan_quote: string | null
  pass: {
    pass_key: string
    source: PassSource
    asked: string | null
    ran_at: string
    note_file: string | null
  }
}

export type NoteRef = {
  id: string
  kind: 'deep_read' | 'insight'
  title: string
  at_label: string | null
  tag: 'NEW' | 'BETTER' | 'CONFIRMS' | 'CONTENT' | null
  area: string | null
  why: string | null
  chars: number
  /** The text of an insight. Null on a deep read: fetch that with fetchNoteBody. */
  body: string | null
}

export type MemoryRef = { path: string; title: string; updated_at: string }

export type NoteValue = 'implement' | 'test' | 'know' | 'remember'
export type Segment = {
  at?: string; who?: string; detail?: string; call?: string; offset?: number
  topic?: string; value?: NoteValue
  /** Zero-based index of the primary observation in the original segments array. */
  repeat_of?: number
}

export type ReviewScope = {
  medium?: string
  available_chars?: number
  read_chars?: number
  notes?: number
  topics?: number
  topics_read?: number
  topics_with_notes?: number
  completeness?: 'complete' | 'partial' | 'unavailable' | 'not_run'
  completeness_notes?: number
  visuals?: 'sampled' | 'unavailable'
  visual_frames?: number
  visual_method?: 'video' | 'storyboard' | 'preview'
  visual_source?: 'preview' | 'timed'
  explanation?: 'linked' | 'summary only' | 'retrospective'
  /** Zero-based index of the evidence in the original segments array. */
  evidence_index?: number
  limitations?: string[]
}

export type CardItem = IntelRow & {
  /** Null on a Kyle card. The app never links a Kyle card out. */
  url: string | null
  source_title: string
  quote: string | null
  watch_from_sec: number | null
  found_via: string
  segments: Segment[] | null
  review_scope?: ReviewScope | null
}

/** intel_card_v1(p_id). item is null when the id is unknown. The check that counts comes first, then the others, newest first. */
export type CardDetail = {
  v: 1
  item: CardItem | null
  checks: CardCheck[]
  notes: NoteRef[]
  memory: MemoryRef[]
}

/** intel_note_body_v1(p_note_id | p_memory_path). */
export type NoteBody = {
  v: 1
  found: boolean
  kind: 'note' | 'memory' | null
  title: string | null
  body: string | null
  path: string | null
  updated_at: string | null
}

export type NoteAsk = { noteId: string } | { memoryPath: string }

/** The three loaders the views take as props. Each answers null when the read failed. */
export type LoadLibrary = (args: LibraryArgs) => Promise<LibrarySnap | null>
export type LoadCard = (id: string) => Promise<CardDetail | null>
export type LoadNoteBody = (ask: NoteAsk) => Promise<NoteBody | null>

/** Which view the Intel place shows. Chosen by the route only: no query = desk, view=library, view=classic
 *  (or any tab key) = the page as it was before 2026-12-12. */
export type IntelView = 'desk' | 'library' | 'benchmarks' | 'weekly' | 'classic'
