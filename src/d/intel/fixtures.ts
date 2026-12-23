/* ==========================================================================
   src/d/intel/fixtures.ts: the one invented fixture pack for the Intel desk.
   Every web test and the screenshot harness use only this pack.
   Every string here is made up. No card, person, company, channel, repo or
   headline comes from a real feed. The ids are fake on purpose.
   Not imported by app code, so it never reaches the bundle.
   ========================================================================== */
import type {
  Bucket, CardCheck, CardDetail, CardItem, CheckStatus, DeskGroup, DeskSnap, EffStatus, IntelRow, LabelSrc, LibrarySnap, NoteBody, RowCheck,
} from './types'

/** The moment the pack is written for. Pass it as `now` so ages in tests do not drift. */
export const FIXTURE_NOW: number = Date.UTC(2026, 11, 12, 12, 30)

const pad = (n: number, w: number): string => String(n).padStart(w, '0')
const uid = (pack: string, n: number): string => `${pack}${pad(n, 4)}-0000-4000-8000-${pad(n, 12)}`
/** An ISO time `days` before 12 Dec 2026, at `hour`:`min` UTC. */
const at = (days: number, hour: number = 12, min: number = 0): string => new Date(Date.UTC(2026, 11, 12 - days, hour, min)).toISOString()

const TOPICS: readonly string[] = [
  'cold notes', 'a reply sorting repo', 'first lines that name the trigger', 'call openers', 'hooks with a number',
  'a judge that reads the full thread', 'carousel covers', 'follow-up timing', 'a prompt cache trick', 'proof before the pitch',
  'comment replies', 'lead magnet gates', 'profile headlines', 'a retry queue', 'client review calls',
  'voice notes', 'a weekly teardown', 'inbound forms', 'story posts', 'a scoring rubric',
  'short video intros', 'audit pages', 'a diff tool for prompts', 'booking page copy', 'reply routing',
  'a hold queue', 'thread summaries', 'objection notes', 'post timing', 'a test rig for judges',
  'case study layout', 'connection notes with no pitch', 'a memory index', 'newsletter openers', 'the second message',
  'screenshots as proof', 'a rate limit guard', 'a referral ask', 'list posts', 'warm intros',
  'an eval set from real threads', 'call recaps', 'poll posts', 'a draft checker', 'no-show follow-ups',
  'a background job runner', 'webinar clips', 'search by meaning', 'a fallback model', 'one-question replies',
  'quote posts', 'a log reader', 'the first call question', 'founder stories', 'a queue monitor',
  'comment keywords', 'the scan offer', 'batch labels', 'a browser test rig', 'reposts with a take',
  'check-back messages', 'a saved-copy cache', 'teardown threads', 'demo loops', 'a schema guard',
  'reply speed', 'the last slide', 'status pages', 'a dedupe key', 'thank-you replies',
]

const WHAT: readonly ((t: string) => string)[] = [
  t => `One team cut ${t} down to a single idea and counted replies for two weeks.`,
  t => `A walk through ${t} with the numbers shown on screen.`,
  t => `They rebuilt ${t} three times and show what changed each time.`,
  t => `A short case on ${t}: what they tried, what moved, what did not.`,
  t => `The author argues most advice on ${t} skips the first step and shows that step.`,
  t => `A side by side of two ways to handle ${t}, run on the same list.`,
]
const TRY: readonly ((t: string) => string)[] = [
  t => `Run 20 sends with the new take on ${t} and compare replies.`,
  t => `Replay last week through ${t} and read ten results by hand.`,
  t => `Change one thing about ${t} on one seat for a week.`,
  t => `Write the check for ${t} first, then see if what we run passes it.`,
]
const APPLIES: readonly string[] = ['Outreach', 'Content', 'Sales calls', 'The system', 'Inbound']

const SOURCES: Record<string, readonly string[]> = {
  youtube: ['Channel One', 'Channel Two', 'Channel Three'],
  github: ['Repo Three', 'Repo Seven'],
  blog: ['Blog Two', 'Blog Six'],
  reddit: ['Forum Four'],
  podcast: ['Podcast Five'],
  kyle: ['Coaching call'],
  newsletter: ['Letter Eight'],
}

const REASON: Record<CheckStatus, (t: string) => string> = {
  do: t => `Checked the live flow for ${t}. A real gap.`,
  test: t => `Checked ${t} against what we run. We do not test this yet.`,
  parked: t => `Good idea on ${t}, but it waits on something else.`,
  line: t => `A fact about ${t} worth handing to a writer.`,
  built: t => `We built this after reading the card on ${t}.`,
  tested_no: t => `Tested ${t} on real threads. No lift.`,
  covered: t => `We already do this for ${t}.`,
  clean: t => `Read it against ${t} in the system. Nothing to change.`,
  repeat: t => `Same idea as an earlier card on ${t}.`,
  ruled: t => `Ruled out earlier for ${t}.`,
  off: t => `The lane that ${t} needs is off.`,
  moot: t => `The lane that ${t} was for has ended.`,
  noted: t => `Noted for later. No action on ${t}.`,
  proposed: t => `An old review proposed a test of ${t}. No result was written.`,
}
const OWED: readonly ((t: string) => string)[] = [
  t => `Run 20 notes with the new take on ${t}`,
  t => `Replay one week of threads through ${t}`,
  t => `Write the check for ${t} and run it once`,
]
const OPEN_STATUSES: readonly string[] = ['do', 'test', 'parked']

/** The feed's own id for a card, in the shape each source writes it (all invented): yt:<video>, gh:<owner>/<repo>,
 *  rd:<post>, rss:<address>, kyle:<call>. The copied list works the link out from this. A call has no link. */
function extId(kind: string, k: number): string {
  const tail = pad(k, 4)
  if (kind === 'youtube') return `yt:fxvideo${tail}`
  if (kind === 'github') return `gh:fixture-org/repo-${tail}`
  if (kind === 'reddit') return `rd:fx${tail}`
  if (kind === 'blog') return `rss:https://example.com/fixture/post-${tail}`
  return `${kind}:fixture-${tail}`
}

type Seed = {
  kind?: string
  at: string
  status?: EffStatus
  group?: DeskGroup | null
  stale?: boolean
  check?: Partial<RowCheck> & { status: CheckStatus; checked_at: string }
  bucket?: Bucket
  label_src?: LabelSrc
  notes?: number
  seen?: string | null
  drop_reason?: string
  type?: 'try' | 'know' | null
  title?: string
}

function mk(pack: string, shift: number, n: number, s: Seed): IntelRow {
  const topic = TOPICS[(shift + n - 1) % TOPICS.length]
  const kind = s.kind ?? 'blog'
  const names = SOURCES[kind] ?? ['Source Nine']
  const check: RowCheck | null = s.check
    ? {
        id: uid(`c${pack.slice(0, 3)}`, n),
        checked_by: 'claude',
        confidence: 'live',
        reason: REASON[s.check.status](topic),
        finding: null,
        owed: OPEN_STATUSES.includes(s.check.status) ? OWED[n % OWED.length](topic) : null,
        owed_by: OPEN_STATUSES.includes(s.check.status) ? 'claude' : null,
        line: null,
        wake_on: null,
        proof: null,
        ...s.check,
      }
    : null
  const status: EffStatus = s.status ?? check?.status ?? 'unchecked'
  const dropped = status === 'dropped'
  const id = uid(pack, n)
  return {
    id,
    id8: id.slice(0, 8),
    verdict: dropped ? 'drop' : 'keep',
    kind,
    source_name: names[n % names.length],
    external_id: extId(kind, shift + n),
    duration_sec: kind === 'youtube' || kind === 'podcast' ? 420 + ((n * 137) % 2400) : null,
    title: s.title ?? `Card about ${topic}`,
    what_new: dropped ? null : WHAT[n % WHAT.length](topic),
    try_this: dropped || s.type === 'know' ? null : TRY[n % TRY.length](topic),
    applies_to: dropped ? null : APPLIES[n % APPLIES.length],
    drop_reason: s.drop_reason ?? null,
    type: s.type === undefined ? (dropped ? null : 'try') : s.type,
    score: dropped ? 20 + (n % 30) : 55 + (n % 40),
    bucket: s.bucket ?? null,
    label_src: s.bucket ? (s.label_src ?? 'judge') : null,
    created_at: s.at,
    published_at: s.at,
    seen_at: s.seen === undefined ? (check || status === 'seen_only' ? s.at : null) : s.seen,
    eff_status: status,
    group: s.group ?? null,
    stale: s.stale ?? false,
    n_notes: s.notes ?? 0,
    check,
  }
}

/* -------------------------------------------------------------------------
   Day one: the shape of the first day after the old passes were loaded.
   Few new cards, verdicts recovered from old notes, nothing waiting on Ivan.
   ------------------------------------------------------------------------- */
const D = (n: number, s: Seed): IntelRow => mk('aaaa', 0, n, s)
const PASS_DAY = at(1, 12)
const backfill = (status: CheckStatus, when: string = PASS_DAY, more: Partial<RowCheck> = {}) =>
  ({ status, checked_at: when, confidence: 'high' as const, ...more })

const dayOneNew: IntelRow[] = [
  D(1, { kind: 'youtube', at: at(0, 6, 10), group: 'new', bucket: 'sales', notes: 1 }),
  D(2, { kind: 'github', at: at(0, 6, 5), group: 'new', bucket: 'system' }),
  D(3, { kind: 'youtube', at: at(0, 5, 40), group: 'new', bucket: 'content', type: 'know' }),
  D(4, { kind: 'blog', at: at(0, 5, 20), group: 'new' }),
  D(5, { kind: 'youtube', at: at(1, 16, 30), group: 'new' }),
  D(6, { kind: 'kyle', at: at(1, 16, 20), group: 'new', type: 'know' }),
  D(7, { kind: 'youtube', at: at(1, 16, 0), group: 'new' }),
  D(8, { kind: 'youtube', at: at(1, 15, 30), group: 'new' }),
]
const OLDER_KINDS = ['youtube', 'reddit', 'blog', 'podcast', 'github', 'youtube', 'kyle', 'blog', 'youtube', 'github', 'reddit', 'blog']
const dayOneOlder: IntelRow[] = OLDER_KINDS.map((kind, i) =>
  D(9 + i, { kind, at: at(2 + Math.floor(i * 1.7), 7, 20), group: 'new', stale: true, bucket: i === 2 ? 'content' : undefined }))
const dayOneLast: IntelRow[] = [
  D(21, { kind: 'youtube', at: at(9), group: 'last', notes: 1, check: backfill('built', PASS_DAY, { finding: 'Shipped in the reply router.' }) }),
  D(22, { kind: 'github', at: at(12), group: 'last', check: backfill('built', PASS_DAY, { finding: 'The hold queue now does this.' }) }),
  D(23, { kind: 'blog', at: at(15), group: 'last', check: backfill('tested_no', PASS_DAY, { confidence: 'exact' }) }),
  D(24, { kind: 'youtube', at: at(18), group: 'last', check: backfill('test', PASS_DAY, { owed: 'Run 20 notes with the new opener' }) }),
]
const dayOneOwed: IntelRow[] = [
  D(25, { kind: 'blog', at: at(10), group: 'owed', check: backfill('test', at(4)) }),
  D(26, { kind: 'youtube', at: at(12), group: 'owed', bucket: 'sales', label_src: 'batch', check: backfill('test', at(7)) }),
  D(27, { kind: 'reddit', at: at(14), group: 'owed', check: backfill('parked', at(9), { owed_by: 'client', wake_on: 'The client signs off on the new opener' }) }),
  D(28, { kind: 'github', at: at(16), group: 'owed', check: backfill('do', at(11), { confidence: 'exact' }) }),
  D(29, { kind: 'blog', at: at(30), group: 'owed', stale: true, check: backfill('test', at(22)) }),
  D(30, { kind: 'youtube', at: at(36), group: 'owed', stale: true, check: backfill('parked', at(28)) }),
  D(31, { kind: 'podcast', at: at(44), group: 'owed', stale: true, check: backfill('test', at(34)) }),
]
const CLOSED_DAY_ONE: CheckStatus[] = ['covered', 'covered', 'covered', 'clean', 'clean', 'moot', 'noted', 'repeat']
const dayOneClosed: IntelRow[] = [
  ...CLOSED_DAY_ONE.map((status, i) => D(32 + i, { kind: i % 3 === 0 ? 'youtube' : i % 3 === 1 ? 'blog' : 'github', at: at(8 + i), group: 'closed', check: backfill(status) })),
  D(40, { kind: 'reddit', at: at(20), group: 'closed', check: backfill('ruled', at(4), { confidence: 'exact' }) }),
]

export const dayOneDesk: DeskSnap = {
  v: 1,
  generated_at: at(0, 12, 30),
  feed_read_at: at(0, 6, 20),
  counts: { yours: 0, yours_stale: 0, new: 8, new_older: 12, last: 4, owed: 5, owed_stale: 3, lines: 0, closed_7d: 9 },
  totals: { keeps: 781, drops: 3469, checked: 232, seen_only: 529, built: 30, proposed: 101, notes: 2 },
  closed_by_status: { covered: 3, clean: 2, moot: 1, noted: 1, repeat: 1, ruled: 1 },
  last_pass: {
    pass_key: 'backfill:2026-12-11',
    ran_at: '2026-12-11T12:00:00Z',
    source: 'backfill',
    n_cards: 12,
    counts: { built: 2, tested_no: 1, test: 1, covered: 3, clean: 2, moot: 1, noted: 1, repeat: 1 },
    asked: 'Recovered from the pass record',
  },
  rows: [...dayOneNew, ...dayOneOlder, ...dayOneLast, ...dayOneOwed, ...dayOneClosed],
}

/* -------------------------------------------------------------------------
   After a live pass: one check names Ivan, nothing new is left, the pass
   built one thing, left tests open and handed over one line.
   ------------------------------------------------------------------------- */
const A = (n: number, s: Seed): IntelRow => mk('bbbb', 40, n, s)
const LIVE = at(0, 10, 5)
const live = (status: CheckStatus, more: Partial<RowCheck> = {}, when: string = LIVE) => ({ status, checked_at: when, ...more })
const CLOSED_AFTER: CheckStatus[] = ['clean', 'clean', 'clean', 'clean', 'clean', 'clean', 'clean', 'clean', 'covered', 'covered', 'covered', 'repeat', 'repeat']

export const afterPassDesk: DeskSnap = {
  v: 1,
  generated_at: at(0, 12, 30),
  feed_read_at: at(0, 6, 20),
  counts: { yours: 1, yours_stale: 0, new: 0, new_older: 0, last: 6, owed: 5, owed_stale: 2, lines: 1, closed_7d: 13 },
  totals: { keeps: 781, drops: 3469, checked: 252, seen_only: 529, built: 31, proposed: 101, notes: 2 },
  closed_by_status: { clean: 8, covered: 3, repeat: 2 },
  last_pass: {
    pass_key: 'chat:2026-12-12T10:05Z',
    ran_at: '2026-12-12T10:05:00Z',
    source: 'chat',
    n_cards: 20,
    counts: { do: 1, built: 1, tested_no: 1, test: 2, parked: 1, line: 1, clean: 8, covered: 3, repeat: 2 },
    asked: 'check the intel cards',
  },
  rows: [
    A(1, { kind: 'kyle', at: at(1, 16, 20), group: 'yours', bucket: 'sales', label_src: 'pass', check: live('do', { owed: 'Record the new call opener', owed_by: 'ivan' }) }),
    A(2, { kind: 'github', at: at(0, 6, 5), group: 'last', bucket: 'system', check: live('built', { finding: 'Shipped in the reply router.', proof: { pr: 12, repo: 'inbox' } }) }),
    A(3, { kind: 'blog', at: at(0, 5, 20), group: 'last', check: live('tested_no') }),
    A(4, { kind: 'youtube', at: at(0, 6, 10), group: 'last', bucket: 'sales', check: live('test', { owed: 'Run 20 notes with the new opener' }) }),
    A(5, { kind: 'youtube', at: at(1, 16, 30), group: 'last', check: live('test') }),
    A(6, { kind: 'reddit', at: at(3, 7, 20), group: 'last', check: live('parked', { owed_by: 'client', wake_on: 'The client approves the new offer line' }) }),
    A(7, { kind: 'youtube', at: at(0, 5, 40), group: 'last', type: 'know', bucket: 'content', check: live('line', { line: 'Most replies come from the second message, not the first.' }) }),
    A(8, { kind: 'blog', at: at(10), group: 'owed', check: live('test', { confidence: 'high' }, at(4)) }),
    A(9, { kind: 'youtube', at: at(12), group: 'owed', check: live('parked', { confidence: 'high' }, at(7)) }),
    A(10, { kind: 'blog', at: at(30), group: 'owed', stale: true, check: live('test', { confidence: 'high' }, at(22)) }),
    A(11, { kind: 'podcast', at: at(44), group: 'owed', stale: true, check: live('test', { confidence: 'high' }, at(34)) }),
    A(12, { kind: 'blog', at: at(6), group: 'lines', type: 'know', check: live('line', { line: 'A reply inside one hour books twice as often as one the next day.' }, at(3)) }),
    ...CLOSED_AFTER.map((status, i) => A(13 + i, { kind: i % 4 === 0 ? 'youtube' : i % 4 === 1 ? 'blog' : i % 4 === 2 ? 'github' : 'reddit', at: at(1 + i), group: 'closed', check: live(status) })),
  ],
}

/* -------------------------------------------------------------------------
   With the daily check (db/20261223): the new group holds what it picked, and
   the cards nobody has checked are only counted.
   ------------------------------------------------------------------------- */
const P = (n: number, s: Seed): IntelRow => mk('eeee', 10, n, s)
const auto = (status: CheckStatus, finding: string, owed: string) => ({ status, checked_at: at(0, 3), source: 'auto' as const, owed_by: null, finding, owed })

export const dailyDesk: DeskSnap = {
  ...afterPassDesk,
  counts: { ...afterPassDesk.counts, new: 2, waiting: 7 },
  rows: [
    P(1, { kind: 'youtube', at: at(1, 16), group: 'new', seen: null, check: auto('test', 'We sent 40 notes last week and 3 name the trigger.', 'Name the trigger in the next 20 notes') }),
    P(2, { kind: 'blog', at: at(1, 7), group: 'new', seen: null, check: auto('do', 'Two jobs read half of the list.', 'Make both jobs read the whole list') }),
    ...afterPassDesk.rows,
  ],
}

export const emptyDesk: DeskSnap = {
  v: 1,
  generated_at: at(0, 12, 30),
  feed_read_at: null,
  counts: { yours: 0, yours_stale: 0, new: 0, new_older: 0, last: 0, owed: 0, owed_stale: 0, lines: 0, closed_7d: 0 },
  totals: { keeps: 0, drops: 0, checked: 0, seen_only: 0, built: 0, proposed: 0, notes: 0 },
  closed_by_status: {},
  last_pass: null,
  rows: [],
}

/* -------------------------------------------------------------------------
   Library: 40 kept rows that cover every status a kept card can have.
   Many are "seen, no finding": most old cards were stamped seen with no
   verdict written down. total is larger than the rows on purpose.
   ------------------------------------------------------------------------- */
const L = (n: number, s: Seed): IntelRow => mk('cccc', 20, n, s)
const LIB_KINDS = ['youtube', 'blog', 'github', 'reddit', 'podcast']
const libKind = (n: number): string => (n === 5 ? 'newsletter' : n === 12 || n === 31 ? 'kyle' : LIB_KINDS[n % LIB_KINDS.length])
const LIB_BUCKET: Record<number, Bucket> = { 2: 'sales', 6: 'content', 9: 'system', 14: 'sales', 22: 'sales', 27: 'content' }
const LIB_STATUS: readonly EffStatus[] = [
  'unchecked', 'unchecked', 'unchecked', 'do', 'test', 'test', 'test', 'parked', 'parked', 'line',
  'built', 'built', 'built', 'built', 'tested_no', 'tested_no', 'covered', 'covered', 'covered', 'clean',
  'clean', 'repeat', 'ruled', 'off', 'moot', 'moot', 'noted', 'proposed', 'proposed', 'proposed',
  'proposed', 'seen_only', 'seen_only', 'seen_only', 'seen_only', 'seen_only', 'seen_only', 'seen_only', 'seen_only', 'seen_only',
]

function libRow(status: EffStatus, i: number): IntelRow {
  const n = i + 1
  const made = at(i < 3 ? 0 : 2 + i * 2, 7, 20 - (i % 20))
  const base: Seed = { kind: libKind(n), at: made, bucket: LIB_BUCKET[n], label_src: n === 14 ? 'batch' : n === 22 ? 'pass' : 'judge' }
  if (status === 'unchecked') return L(n, { ...base, group: 'new' })
  if (status === 'seen_only') return L(n, { ...base, status, seen: at(i, 9) })
  const st = status as CheckStatus
  const more: Partial<RowCheck> =
    st === 'line' ? { confidence: 'live', line: 'Short first lines get read. Long ones get skipped.' }
    : st === 'built' ? (n === 11 ? { confidence: 'live', finding: 'Shipped as a nightly job.', proof: { job: 'nightly-replay', file: 'tools/replay.py' } } : { confidence: n === 12 ? 'exact' : 'high', finding: 'In the system since the autumn.' })
    : st === 'do' ? { confidence: 'live' }
    : st === 'off' ? { confidence: 'rule', checked_by: 'rule' }
    : { confidence: n % 2 ? 'high' : 'exact' }
  const group: DeskGroup | null = OPEN_STATUSES.includes(st) ? 'owed' : st === 'line' ? 'lines' : null
  return L(n, { ...base, group, notes: n === 11 ? 2 : 0, check: { status: st, checked_at: at(1 + i, 12), ...more } })
}

export const libraryKept: LibrarySnap = {
  v: 1,
  scope: 'keeps',
  total: 781,
  facets: {
    status: {
      unchecked: 20, seen_only: 529, proposed: 101, built: 30, test: 5, parked: 2, do: 1, line: 1,
      tested_no: 12, covered: 34, clean: 18, repeat: 6, ruled: 5, off: 3, moot: 13, noted: 1,
    },
    bucket: { sales: 3, content: 2, system: 1, none: 775 },
  },
  rows: LIB_STATUS.map(libRow),
}

const DROP_REASONS: readonly string[] = [
  'Off topic: advice on hiring, not on our three areas.',
  'Already built: the reply router does this.',
  'A pitch for a tool. Nothing to test.',
  'Too thin: one tip and no numbers.',
  'Already tested: no lift on real threads.',
  'Repeat of an earlier card.',
  'Not about our kind of work.',
  'An ad, not a post.',
]
const X = (n: number, s: Seed): IntelRow => mk('dddd', 50, n, s)

export const libraryDropped: LibrarySnap = {
  v: 1,
  scope: 'drops',
  total: 3469,
  facets: { status: { dropped: 3469 }, bucket: { none: 3469 } },
  rows: DROP_REASONS.map((drop_reason, i) =>
    X(i + 1, {
      kind: LIB_KINDS[i % LIB_KINDS.length],
      at: at(i, 7, 20),
      status: 'dropped',
      drop_reason,
      title: i === 3 ? 'Ten quick tips, part four' : undefined,
    })),
}

/* -------------------------------------------------------------------------
   Card details. Each item is a row of the day-one desk plus the card fields.
   ------------------------------------------------------------------------- */
function item(row: IntelRow, more: Partial<CardItem> = {}): CardItem {
  const videoId = row.kind === 'youtube' ? row.external_id.slice(3) : null
  return {
    ...row,
    url: row.kind === 'kyle' ? null : videoId ? `https://www.youtube.com/watch?v=${videoId}` : `https://example.com/fixture/${row.id8}`,
    source_title: `${row.title}: the long source title as the source wrote it`,
    quote: row.verdict === 'drop' ? null : 'We changed one line and the replies doubled in a week.',
    watch_from_sec: videoId ? 365 : null,
    found_via: 'source',
    segments: null,
    ...more,
  }
}

const videoRow = dayOneLast[0]
const videoCheck = videoRow.check as RowCheck
const passOf = (key: string, ran: string, source: 'chat' | 'backfill' | 'rule'): CardCheck['pass'] =>
  ({ pass_key: key, source, asked: source === 'chat' ? 'check the intel cards' : 'Recovered from the pass record', ran_at: ran, note_file: null })

export const cardVideo: CardDetail = {
  v: 1,
  item: item(videoRow, {
    segments: [
      { at: '06:05', detail: 'Shows the before and after of the sorting step.' },
      { at: '14:40', detail: 'Reads three real replies and says where each one went.' },
    ],
  }),
  checks: [
    { ...videoCheck, duplicate_of: null, ivan_quote: null, pass: passOf('backfill:2026-12-11', '2026-12-11T12:00:00Z', 'backfill') },
    {
      id: uid('caaa', 921), status: 'test', checked_at: at(24), checked_by: 'claude', confidence: 'high',
      reason: 'Checked reply routing against what we run. We did not sort by intent yet.',
      finding: null, owed: 'Sort one week of replies by intent and count the misses', owed_by: 'claude', line: null, wake_on: null, proof: null,
      duplicate_of: null, ivan_quote: 'yes test that one', pass: passOf('backfill:2026-11-18', '2026-11-18T12:00:00Z', 'backfill'),
    },
  ],
  notes: [
    { id: uid('eeee', 1), kind: 'deep_read', title: 'Full write-up: the reply sorting video', at_label: null, tag: null, area: null, why: null, chars: 8400, body: null },
  ],
  memory: [{ path: 'project/fixture-reply-router-note.md', title: 'Reply router: what shipped', updated_at: at(20) }],
}

export const cardKyle: CardDetail = {
  v: 1,
  item: item(dayOneNew[5], {
    quote: 'Ask what they tried last before you say what you do.',
    segments: [
      { at: '12:10', who: 'Member A', detail: 'Opens every first call with the same question.', call: 'Group call, week 49' },
      { at: '31:45', who: 'Member B', detail: 'Lost two deals by pitching before asking.', call: 'Group call, week 49' },
    ],
  }),
  checks: [],
  notes: [],
  memory: [],
}

export const cardNoCheck: CardDetail = { v: 1, item: item(dayOneNew[1]), checks: [], notes: [], memory: [] }

/** A kept card that was stamped seen with nothing written down. */
export const cardSeenOnly: CardDetail = { v: 1, item: item(libraryKept.rows[31]), checks: [], notes: [], memory: [] }

/** A card the feed dropped. */
export const cardDropped: CardDetail = { v: 1, item: item(libraryDropped.rows[0]), checks: [], notes: [], memory: [] }

/** What intel_card_v1 answers for an id it does not know. */
export const cardUnknown: CardDetail = { v: 1, item: null, checks: [], notes: [], memory: [] }

export const noteBody: NoteBody = {
  v: 1,
  found: true,
  kind: 'note',
  title: 'Full write-up: the reply sorting video',
  body: [
    'What the video shows',
    '',
    'The team sorts every reply into four piles before anyone writes back. The piles are: yes, not now, wrong person, no.',
    'They show the sorting step on screen at 06:05 and read three real replies at 14:40.',
    '',
    'What we do today',
    '',
    'Our router already splits yes from no. It does not split "not now" from "wrong person".',
    '',
    'What to test',
    '',
    '1. Sort one week of replies by hand into the four piles.',
    '2. Count how many "wrong person" replies got a follow-up they should not have.',
  ].join('\n'),
  path: null,
  updated_at: at(7),
}

/** What intel_note_body_v1 answers when the note is gone. */
export const noteBodyMissing: NoteBody = { v: 1, found: false, kind: null, title: null, body: null, path: null, updated_at: null }

const CARDS: readonly CardDetail[] = [cardVideo, cardKyle, cardNoCheck, cardSeenOnly, cardDropped]
const ALL_ROWS = (): IntelRow[] => [...dayOneDesk.rows, ...afterPassDesk.rows, ...libraryKept.rows, ...libraryDropped.rows]

function libraryAnswer(a: Record<string, unknown>): LibrarySnap {
  const snap = a.p_scope === 'drops' ? libraryDropped : libraryKept
  const status = typeof a.p_status === 'string' ? a.p_status : null
  const bucket = typeof a.p_bucket === 'string' ? a.p_bucket : null
  const rows = snap.rows.filter(r => {
    if (status === 'open' && !OPEN_STATUSES.includes(r.eff_status)) return false
    if (status === 'checked' && !r.check) return false
    if (status && status !== 'open' && status !== 'checked' && r.eff_status !== status) return false
    if (bucket === 'none' && r.bucket) return false
    if (bucket && bucket !== 'none' && r.bucket !== bucket) return false
    return true
  })
  return { ...snap, rows }
}

/** What each read RPC answers from this pack. For test mocks and the screenshot harness.
 *  The desk answers the day-one snap. An unknown function answers null. */
export function fixtureRpc(name: string, args: Record<string, unknown> = {}): unknown {
  if (name === 'intel_desk_v1') return dayOneDesk
  if (name === 'intel_library_v1') return libraryAnswer(args)
  if (name === 'intel_card_v1') {
    const known = CARDS.find(c => c.item?.id === args.p_id)
    if (known) return known
    const row = ALL_ROWS().find(r => r.id === args.p_id)
    if (!row) return cardUnknown
    const check = row.check
    const checks: CardCheck[] = check ? [{ ...check, duplicate_of: null, ivan_quote: null, pass: passOf('backfill:2026-12-11', '2026-12-11T12:00:00Z', 'backfill') }] : []
    return { v: 1, item: item(row), checks, notes: [], memory: [] } satisfies CardDetail
  }
  if (name === 'intel_note_body_v1') {
    return typeof args.p_memory_path === 'string'
      ? { ...noteBody, kind: 'memory', title: 'Reply router: what shipped', path: args.p_memory_path }
      : noteBody
  }
  return null
}
