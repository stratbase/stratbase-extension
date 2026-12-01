import { BUTTON_ANCHORS, matchIdFromUrl, type Placement, placementFromUrl, requestMatchState } from '@/utils/faceit';
import type { ContentScriptContext } from 'wxt/utils/content-script-context';
import { type ImportButton, mountImportButton } from './button';
import './style.css';

/** How long the room's anchor has to stay the same before a live match is checked again. */
const SETTLE_MS = 2_000;
/** The least time between two checks on one room, however often the button changes. */
const MIN_CHECK_GAP_MS = 30_000;

/**
 * Adds the Import to Stratbase button to finished FACEIT match rooms: under the demo buttons
 * on the overview, and as a banner on the stats tab, which has none. FACEIT is a single-page
 * app, so the button follows navigation, waits for the game to end (a room open during
 * check-in, veto or the game itself has no demo yet) and waits for FACEIT to render the room.
 */
export default defineContentScript({
  matches: ['https://www.faceit.com/*'],
  cssInjectionMode: 'ui',
  async main(ctx) {
    let ui: ShadowRootContentScriptUi<ImportButton> | null = null;
    /** The room (match and tab) this script is showing or waiting on. */
    let shownKey: string | null = null;
    /** Counts navigations, so work started for an earlier room stops. */
    let generation = 0;
    /** Stops watching a live room for the end of its game. */
    let stopWatching: (() => void) | null = null;
    // Where the page is going. On Chromium WXT reports a navigation before location changes.
    let url = location.href;

    /** The match and the tab it's shown on, or null outside a match room. */
    function where(): { key: string; matchId: string; placement: Placement } | null {
      const matchId = matchIdFromUrl(url);
      const placement = placementFromUrl(url);

      return matchId ? { key: `${matchId}:${placement}`, matchId, placement } : null;
    }

    async function sync() {
      const target = where();

      if (shownKey === (target?.key ?? null)) {
        return;
      }

      shownKey = target?.key ?? null;
      const current = ++generation;
      stopWatching?.();
      stopWatching = null;
      ui?.remove();
      ui = null;

      if (target) {
        await showWhenFinished(target, current);
      }
    }

    async function showWhenFinished(target: NonNullable<ReturnType<typeof where>>, current: number) {
      const { matchId, placement } = target;
      const checkedAt = Date.now();
      // Taken before asking, so the game ending while FACEIT answers still counts as a change.
      const anchorBefore = anchorText(placement);
      const state = await requestMatchState(matchId);

      // The player may have moved on while FACEIT answered.
      if (current !== generation || state === 'cancelled') {
        return;
      }

      if (state === 'live' || state === 'unreachable') {
        stopWatching = watchRoom(ctx, placement, anchorBefore, () => {
          stopWatching?.();
          // A change soon after the last check waits its turn, so a bug can't flood FACEIT.
          const next = ctx.setTimeout(() => void showWhenFinished(target, current), Math.max(0, checkedAt + MIN_CHECK_GAP_MS - Date.now()));
          stopWatching = () => clearTimeout(next);
        });

        return;
      }

      const made = await createShadowRootUi<ImportButton>(ctx, {
        name: 'stratbase-import',
        position: 'inline',
        anchor: BUTTON_ANCHORS[placement],
        append: 'after',
        onMount: (container) => mountImportButton(container, matchId, placement),
        onRemove: (button) => button?.destroy(),
      });

      // Or while the UI was made.
      if (current !== generation || ui !== null) {
        made.remove();

        return;
      }

      ui = made;
      made.autoMount();
    }

    ctx.onInvalidated(() => stopWatching?.());
    ctx.addEventListener(window, 'wxt:locationchange', (event) => {
      url = event.newUrl.href;
      void sync();
    });
    await sync();
  },
});

/**
 * Calls `onChange` once the anchor the Import button goes on differs from `seen`, its text
 * when the match was last checked, and settles, or when the player comes back to the tab.
 * On the overview that's the lobby button, which FACEIT swaps for "Watch demo" when the
 * game ends; FACEIT drawing the anchor after a failed check counts too. Only the change
 * matters, not what it says, so FACEIT's other languages work the same; the match API still
 * decides whether the game is over. Returns a function that stops watching.
 */
function watchRoom(ctx: ContentScriptContext, placement: Placement, seen: string | null, onChange: () => void): () => void {
  let settle: number | undefined;

  // Waiting for the button to settle skips FACEIT's re-renders and ticking countdowns.
  const changed = () => {
    clearTimeout(settle);
    settle = ctx.setTimeout(onChange, SETTLE_MS);
  };

  const check = () => {
    const text = anchorText(placement);

    if (text !== seen) {
      seen = text;

      if (text !== null) {
        changed();
      }
    }
  };

  const observer = new MutationObserver(check);

  const onVisible = () => {
    if (document.visibilityState === 'visible') {
      changed();
    }
  };

  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  document.addEventListener('visibilitychange', onVisible);
  check();

  return () => {
    observer.disconnect();
    clearTimeout(settle);
    document.removeEventListener('visibilitychange', onVisible);
  };
}

/** The text of the anchor the Import button goes on, or null when it isn't on the page. */
function anchorText(placement: Placement): string | null {
  return document.querySelector(BUTTON_ANCHORS[placement])?.textContent ?? null;
}
