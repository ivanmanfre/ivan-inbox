import type { Decision } from '../../components/DecisionNote'
import type { PlanBrain, PlanEvidence } from '../../lib/contentPlan'
import { holdoutText } from '../../lib/earlyReads'
import { when, words } from '../../lib/decisionEvidence'
import { waitsForIvan, type IdeaItem } from './ideaModel'

function points(n: number) {
  return n > 0 && n < 0.001 ? 'under 0.001' : String(Number(n.toFixed(3)))
}

/** Keep the scorer's breakdown separate from UI order (shortlists, saved ideas, filters and newer-first sort). */
export function ideaDecision(it: IdeaItem): Decision {
  const pattern = it.patternRead?.state === 'ready' ? it.patternRead.pattern : null
  const p = pattern?.client_id === it.lane ? pattern : null
  const rank = it.rank, base = it.originalRank, bonus = it.patternBonus
  const breakdown = rank != null && base != null && bonus != null &&
    [rank, base, bonus].every(n => Number.isFinite(n) && n >= 0) && Math.abs(base + bonus - rank) < 0.000001
  const supported = breakdown && bonus > 0 && p && p.n >= 25
  const source = words(it.proof) || words(it.src)
  const pending = waitsForIvan(it)
  const mismatch = base != null && bonus != null && !breakdown
  const limits = pending ? 'A detail only Ivan can supply is still missing.'
    : mismatch ? 'The stored components do not add up to the displayed score. The reason for the difference is unknown.'
    : it.outlier ? 'The engagement belongs to the original author. It cannot predict how our audience will respond.'
    : p && (p.n < 25 || it.patternRead?.smallSample) ? 'There are few comparable posts, so the estimate may move sharply.'
    : supported ? 'The bonus reflects historical engagement. It cannot predict enquiries or attribute results to this feature.'
    : it.lane === 'swishdm' && rank == null ? 'This idea bank has no calibrated ranking yet.'
    : !source && !it.evidenceQuote ? 'No source evidence is attached.'
    : 'A high position reflects the ranking inputs. It cannot establish demand for the topic.'
  return {
    rows: [
      ['Selection', it.saved ? 'Saved ideas appear before fresh suggestions, regardless of score.' :
        rank != null ? 'The ranking weighs evidence and recency. A saved pick or a different sort can change the order you see.' : 'From this account’s idea bank. No ranking score was supplied.'],
      ['Source', source],
      ['Ranked', when(it.rankedAt)],
      ['Score breakdown', breakdown ? 'Base ' + points(base) + ' + pattern bonus ' + points(bonus) + ' = ' + points(rank) + ' points (rounded)'
        : rank != null && !mismatch ? points(rank) + ' points. The breakdown was not saved.' : null],
      ['Past results', p && p.n >= 25 && Number.isFinite(p.base_rate) ? p.breakouts + ' of ' + p.n + ' comparable posts broke out. The comparison baseline was ' + (p.base_rate * 100).toFixed(1) + '%.' : null],
      ['Recent posts', p && it.patternRead?.holdout ? holdoutText(it.patternRead.holdout) : null],
      ['Still uncertain', limits],
    ],
    change: pending ? 'Reassess the idea once the missing detail is supplied.'
      : mismatch ? 'Check a fresh ranking before using the score to choose between ideas.'
      : supported ? 'With the same base score and no pattern bonus this idea would have ' + points(base) + ' points. A new performance sample could change the bonus.'
      : it.outlier ? 'A first-hand example from this account would give the borrowed angle stronger support.'
      : it.client?.reuse_of ? 'Check whether the examples and numbers still hold before reusing this subject.'
      : it.evidenceQuote ? 'A correction in the original conversation would change the case for this angle.'
      : 'A dated example or a direct customer quote would make the case for this topic easier to judge.',
    caution: mismatch || pending,
  }
}

export function planDecision(brain: PlanBrain | null, evidence: PlanEvidence[]): Decision {
  const failed = brain?.facts?.pass === false || brain?.flags?.fact_fail
  const pending = brain?.quote_pending
  const read = brain?.read
  const source = evidence?.find(e => words(e?.label))
  const uncertain = failed ? 'A fact check failed. The saved source does not support every claim.'
    : pending ? 'The supporting quote is still pending.'
    : brain?.edited ? 'The post was edited. Its original evidence may describe an earlier version.'
    : read?.small ? 'This pattern comes from a small sample.'
    : brain?.result?.young ? 'This post is still accumulating views.'
    : !brain?.facts ? 'No fact-check result is recorded for this post.' : 'A passed fact check covers the claims it tested. Audience response is still a separate question.'
  return {
    rows: [
      ['Plan evidence', source ? [words(source.label), when(source.at)].filter(Boolean).join(' · ') :
        brain?.brief?.author ? 'Based on a post by ' + brain.brief.author : brain?.quote ? 'A supporting quote is attached.' : 'No named source is recorded.'],
      ['Timing', brain?.time_set_by === 'hand' ? 'The time was set manually.' : brain?.time_set_by === 'planner' ? 'The planner selected the time.' : null],
      ['Pattern evidence', read && read.n > 0 ? read.n + ' posts in this comparison. ' + (read.proven ? 'The pattern passed the evidence check.' : 'The pattern is still unconfirmed.') : null],
      ['Check', uncertain],
    ],
    change: failed || pending || brain?.edited ? 'Match the current wording to the original source. Remove or correct any unsupported claim.'
      : brain?.result?.young ? 'Revisit the comparison when this post has had as much time as the others.'
      : !source && !brain?.quote && !brain?.brief?.author ? 'A named source or a direct quote would make the recommendation easier to verify.'
      : 'If the source has changed since planning, recheck the angle and any time-sensitive claims.',
    caution: Boolean(failed || pending),
  }
}
