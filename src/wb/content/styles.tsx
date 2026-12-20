/* ==========================================================================
   S06 — STYLES. The style roster, read live, previewed per lane.

   Copied from `src/exp/v2c/StylesList.tsx` and the `StyleRoster`,
   `stripMarkdown`, `blurbOf` and `drawableThumb` pieces of
   `src/exp/v2c/ContentSections.tsx`. Same fetch, same per-lane preview
   computation, same strings; the view is rebuilt on the design system.

   THIS SURFACE WRITES NOTHING. It is a read-only roster, so no row here is a
   button and no card carries an action — the only controls on the screen are
   the lane switch and the filter.
   ========================================================================== */
import { useRef, useState } from 'react'
import { usePullToRefresh } from '../../hooks/usePullToRefresh'
import { useContent, useStyleRoster } from '../../hooks/useContent'
import {
  LANE_POSSESSIVE, type ContentDraft, type ContentLane,
} from '../../lib/content'
import { useLanes } from '../../hooks/useLanes'
import { clientOptions } from './laneChips'
import {
  cleanStyleTitle, previewKeyFor, previewsByStyle, styleBlurbOf, type StylePrompt,
} from '../../lib/styles'
import {
  applyFilters, buildFacets, splitFacets, STYLE_PROMINENT, styleSpecs,
  type FilterState,
} from '../../lib/contentFilters'
import { relTime } from '../../exp/v2c/fmt'
import { SectionCard, Segmented } from '../../ds'
import { Bar, Body, Head, Screen } from '../kit'
import { Failed, FilteredEmpty, PullIndicator } from './parts'
import { FilterRow } from './filters'
import './content.css'

// A Google Drive /file/…/view URL is a SHARE PAGE — HTML, not an image — so the
// browser blocks it and the <img> draws the broken glyph. Six of the sixteen
// example thumbs on this surface were exactly that. The row is not repaired
// here (image_urls is written elsewhere); the thumb is dropped, because a
// broken glyph claims a published example that cannot be shown.
function drawableThumb(u: string): boolean {
  return !/^https?:\/\/(?:[a-z0-9-]+\.)*drive\.google\.com\/file\//i.test(u)
}

function StyleCard({ p, preview }: {
  p: StylePrompt
  preview: { count: number; imageUrls: string[] } | undefined
}) {
  const thumbs = preview ? preview.imageUrls.filter(drawableThumb) : []
  const blurb = styleBlurbOf(p.body)
  return (
    <SectionCard
      label={p.family}
      tail={<span className="a-dim a-mono">{relTime(p.updated_at)}</span>}
      className="a-st-card"
    >
      <div className="a-st-t">{cleanStyleTitle(p.title)}</div>
      {blurb && <div className="a-st-b">{blurb}</div>}
      {preview
        ? (
          <>
            <div className="a-ct-sub">
              {preview.count} published {preview.count === 1 ? 'post' : 'posts'}
            </div>
            {thumbs.length > 0 && (
              <div className="a-st-i">
                {/* Second guard, because the first one only knows the shapes we
                    have already met: anything else that fails to decode removes
                    ITSELF rather than leaving a broken-image glyph in the strip. */}
                {thumbs.map((u, i) => (
                  <img
                    src={u} alt="" key={`${u}-${i}`}
                    onError={e => { e.currentTarget.style.display = 'none' }}
                  />
                ))}
              </div>
            )}
          </>
        )
        : <div className="a-ct-sub">No published example in this lane yet.</div>}
    </SectionCard>
  )
}

function StyleRoster({ roster, laneRows, lane, loading, error, refresh }: {
  roster: StylePrompt[]
  laneRows: ContentDraft[]
  lane: ContentLane
  loading: boolean
  error: string | null
  refresh: () => void
}) {
  const [filters, setFilters] = useState<FilterState>({})
  // Computed from the PUBLISHED rows of the lane you are in, so the same roster
  // reads differently per lane — which is the honest outcome.
  const previews = previewsByStyle(laneRows)
  const specs = styleSpecs(previews as Map<string, unknown>, previewKeyFor)
  const { prominent, demoted } = splitFacets(buildFacets(roster, specs), STYLE_PROMINENT)
  const shown = applyFilters(roster, specs, filters)

  // Never a hardcoded fallback list: three historical hardcoded catalogues were
  // each wrong the day after they were written.
  if (error) return <Failed what="The style roster" message={error} onRetry={refresh} loadedAt={null} />
  if (loading && roster.length === 0) return <div className="a-ct-sub">Reading the style roster…</div>

  return (
    <div className="a-stack">
      <div className="a-ct-sub">
        Live prompt styles with published examples from {LANE_POSSESSIVE[lane]} posts.
      </div>
      <Bar>
        <FilterRow
          prominent={prominent} demoted={demoted}
          state={filters} setState={setFilters}
          shown={shown.length} loaded={roster.length} total={null} noun="styles"
        />
      </Bar>
      {shown.length === 0
        ? <FilteredEmpty noun="styles" onClear={() => setFilters({})} />
        : (
          <div className="a-st-list">
            {shown.map(p => (
              // previewKeyFor, never normalizeStyleKey: the families collide on
              // 'before-after' and a family-blind key hands the image family's
              // examples to the structure card.
              <StyleCard key={p.slug} p={p} preview={previews.get(previewKeyFor(p))} />
            ))}
          </div>
        )}
    </div>
  )
}

export function StylesList({ lane, setLane }: {
  lane: ContentLane
  setLane: (l: ContentLane) => void
}) {
  const lanes = useLanes()
  const roster = useStyleRoster()
  const { drafts } = useContent(lane)
  const rowsRef = useRef<HTMLDivElement>(null)
  const ptr = usePullToRefresh(rowsRef, () => roster.refresh())

  const embeddedInD = typeof location !== 'undefined' && /^#exp\/d\/content\//.test(location.hash)

  return (
    <Screen className="a-ct" lanes={lanes.state}>
      {!embeddedInD && <Head title="Styles" />}
      <Bar>
        <Segmented
          label="Client"
          markerId="a-st-lane"
          value={lane}
          onChange={k => setLane(k as ContentLane)}
          options={clientOptions(lanes.lanes)}
        />
      </Bar>
      <Body innerRef={rowsRef}>
        <PullIndicator pull={ptr.pull} refreshing={ptr.refreshing} trigger={ptr.trigger} />
        <StyleRoster
          roster={roster.rows} laneRows={drafts} lane={lane}
          loading={roster.loading} error={roster.error} refresh={roster.refresh}
        />
      </Body>
    </Screen>
  )
}
