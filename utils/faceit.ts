/**
 * Everything that depends on FACEIT's website lives here and in
 * entrypoints/faceit-page.content.ts. FACEIT changes its site without notice, so when the
 * button disappears or imports break, this is where to look.
 */

/** A match room: https://www.faceit.com/{language}/cs2/room/{match id}, sometimes with a tab after it. */
const MATCH_ROOM = /^https:\/\/www\.faceit\.com\/[^/]+\/cs2\/room\/(1-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?#]|$)/;

export function matchIdFromUrl(url: string): string | null {
  return MATCH_ROOM.exec(url)?.[1] ?? null;
}

/** Where in a match room the button goes: the overview, or the stats tab FACEIT now opens by default. */
export type Placement = 'overview' | 'stats';

/** The stats tab and its sub-tabs: …/room/{match id}/scoreboard, …/scoreboard/duels and so on. */
const STATS_TAB = /^[^?#]*\/room\/[^/?#]+\/scoreboard(?:[/?#]|$)/;

export function placementFromUrl(url: string): Placement {
  return STATS_TAB.test(url) ? 'stats' : 'overview';
}

/**
 * Where the button goes. A selector rather than a lookup, because WXT's autoMount refuses an
 * anchor that already exists when it starts.
 *
 * - overview: under FACEIT's own "Watch demo" button, in the match room's info panel.
 * - stats: the stats tab has no demo buttons, so a full-width banner goes under its Summary,
 *   Duels and Utility tabs, where FACEIT shows its own "What did you think…" feedback box.
 */
export const BUTTON_ANCHORS: Record<Placement, string> = {
  overview: 'div[name="info"] div:first-child > div:first-child > button',
  stats: 'div[class*="styles__MainNavBar"]',
};

/**
 * Where a match room's game stands, from FACEIT's match API:
 *
 * - finished: the game is over, so there's a demo to import, now or once FACEIT publishes it.
 * - live: check-in, veto, configuring or playing. It may finish while the room is open.
 * - cancelled: it will never have a demo.
 * - unknown: FACEIT answered without a state we know. The button shows anyway, as it did
 *   before this check: Stratbase refuses unfinished matches itself, so a FACEIT change
 *   can't hide the button for good.
 * - unreachable: FACEIT didn't answer. The import needs the same answer, so the button
 *   waits for the room to change and asks again.
 */
export type MatchState = 'finished' | 'live' | 'cancelled' | 'unknown' | 'unreachable';

/** FACEIT's room states that end without a demo. Every other state but FINISHED is still to play. */
const CANCELLED_STATES = new Set(['CANCELLED', 'ABORTED']);

/** Reads the state from the payload of FACEIT's `/api/match/v2/match/{id}`. */
export function matchStateFromPayload(payload: { state?: unknown; status?: unknown } | undefined): MatchState {
  const state = typeof payload?.state === 'string' ? payload.state : typeof payload?.status === 'string' ? payload.status : null;

  if (state === null) {
    return 'unknown';
  }

  const normalised = state.toUpperCase();

  return normalised === 'FINISHED' ? 'finished' : CANCELLED_STATES.has(normalised) ? 'cancelled' : 'live';
}

/**
 * The page script (MAIN world) and the content script (isolated world) talk with
 * window.postMessage. The page can read these too, which is fine: all they carry is a
 * match's state and a download link that Stratbase checks against FACEIT itself.
 */
export const PAGE_MESSAGE_SOURCE = 'stratbase-extension';

export type DownloadLinkResult =
  | { status: 'ok'; url: string }
  | { status: 'not-ready' }
  | { status: 'error'; error: string };

/** What the content script can ask the page script, and what each answers with. */
export interface PageRequests {
  'download-link': DownloadLinkResult;
  'match-state': MatchState;
}

export type PageRequestKind = keyof PageRequests;

export interface PageRequest {
  source: typeof PAGE_MESSAGE_SOURCE;
  kind: 'request';
  request: PageRequestKind;
  id: string;
  matchId: string;
}

export interface PageResponse {
  source: typeof PAGE_MESSAGE_SOURCE;
  kind: 'response';
  id: string;
  result: PageRequests[PageRequestKind];
}

/** Asks the page script something about a match, settling for `fallback` if it doesn't answer in time. */
function askPage<K extends PageRequestKind>(request: K, matchId: string, timeoutMs: number, fallback: PageRequests[K]): Promise<PageRequests[K]> {
  const id = crypto.randomUUID();

  return new Promise((resolve) => {
    const timeout = setTimeout(() => finish(fallback), timeoutMs);

    function onMessage(event: MessageEvent) {
      const data = event.data as Partial<PageResponse> | null;

      if (event.source === window && data?.source === PAGE_MESSAGE_SOURCE && data.kind === 'response' && data.id === id && data.result !== undefined) {
        finish(data.result as PageRequests[K]);
      }
    }

    function finish(result: PageRequests[K]) {
      clearTimeout(timeout);
      window.removeEventListener('message', onMessage);
      resolve(result);
    }

    window.addEventListener('message', onMessage);
    window.postMessage({ source: PAGE_MESSAGE_SOURCE, kind: 'request', request, id, matchId } satisfies PageRequest, location.origin);
  });
}

/**
 * Asks the page script for a signed link to the match's demo, made with the player's own
 * FACEIT session the way FACEIT's "Download demo" button makes one.
 */
export function requestDownloadLink(matchId: string): Promise<DownloadLinkResult> {
  return askPage('download-link', matchId, 120_000, { status: 'error', error: 'FACEIT took too long to give a download link.' });
}

/** Asks the page script whether the match's game is over. */
export function requestMatchState(matchId: string): Promise<MatchState> {
  return askPage('match-state', matchId, 15_000, 'unreachable');
}
