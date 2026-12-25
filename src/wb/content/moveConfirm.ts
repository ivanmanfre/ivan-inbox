import { LANE_OWNER, type ContentDraft, type ContentLane } from '../../lib/content'
import { boardStateOf } from '../../lib/clientBoardState'

// ---------------------------------------------------------------------------
// WHAT A CALENDAR MOVE REALLY DOES, said in the confirm.
//
// The move writes the date and nothing else. On Ivan's lane that is all it
// is. On a client lane it is not: the client publishers (RISE and ARCH) post
// any board-visible, unpublished row at review or scheduled once it has a
// date (clientScheduleArmed). So dating a post that is already on the client's
// board schedules it to go out, and the old confirm ("Status and board
// visibility stay as they are") hid that. The write is unchanged; only the
// words are. SwishDM joined on 2026-12-24: his publisher has posted since
// 20 Oct, and only for posts already scheduled.
// ---------------------------------------------------------------------------

export type MoveConfirm = { title: string; message: string; confirmText: string }

type MoveRow = Pick<ContentDraft, 'client_id' | 'board_visible' | 'status' | 'published_at'> & { id?: string }

/** True when a date on this row makes the client's publisher post it. */
export function movePublishesForClient(r: MoveRow | null | undefined): boolean {
  return !!r
    && !!r.client_id
    && r.board_visible === true
    && !r.published_at
    // Jonathan's publisher sends only status=scheduled, and a date does not change his status.
    && (r.status === 'scheduled' || (r.status === 'review' && r.client_id !== 'swishdm'))
}

/**
 * The confirm for moving `r` to `day` at `time` (both already formatted for a
 * reader). A client post on the board gets the honest version; everything else
 * keeps the plain move.
 */
export function moveConfirmCopy(r: MoveRow | null | undefined, day: string, time: string): MoveConfirm {
  if (movePublishesForClient(r)) {
    const owner = LANE_OWNER[r!.client_id as ContentLane] || 'the client'
    // 2026-10-08: ARCH sends only after Davorin approves on his panel; RISE is armed by the date (db/242).
    if (r!.client_id === 'arch') {
      const ok = boardStateOf((r as { id?: string }).id ?? '')?.approval === 'approve'
      return {
        title: 'Set the date?',
        message: ok
          ? `${owner} has approved this on his panel, so it goes out on ${day} at ${time}.`
          : `It goes out on ${day} at ${time} once ${owner} approves it on his panel. Until then his publisher holds it.`,
        confirmText: 'Set the date',
      }
    }
    // SwishDM: an approved, scheduled post goes out at the new time. His publisher still needs the board approval.
    if (r!.client_id === 'swishdm') {
      return {
        title: 'Change when this posts?',
        message: `This post is scheduled. Once approved on ${owner}’s board, it goes out on his LinkedIn on ${day} at ${time}.`,
        confirmText: 'Change the time',
      }
    }
    return {
      title: 'Schedule this to post?',
      message: `This post is on ${owner}’s board, so a date schedules it. His publisher will post it on ${day} at ${time}.`,
      confirmText: 'Schedule to post',
    }
  }
  return {
    title: 'Move this post?',
    message: `Moves to ${day}. Status and board visibility stay as they are.`,
    confirmText: 'Move it',
  }
}
