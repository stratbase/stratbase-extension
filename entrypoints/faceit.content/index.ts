import { BUTTON_ANCHORS, matchIdFromUrl, type Placement, placementFromUrl, requestMatchState } from '@/utils/faceit';
import { type ImportButton, mountImportButton } from './button';
import './style.css';

/** How often to check on a game that's still being played, so the button turns up when it ends. */
const LIVE_RECHECK_MS = 30_000;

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
    let recheck: number | undefined;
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
      clearTimeout(recheck);
      ui?.remove();
      ui = null;

      if (target) {
        await showWhenFinished(target, current);
      }
    }

    async function showWhenFinished(target: NonNullable<ReturnType<typeof where>>, current: number) {
      const { matchId, placement } = target;
      const state = await requestMatchState(matchId);

      // The player may have moved on while FACEIT answered.
      if (current !== generation || state === 'cancelled') {
        return;
      }

      if (state === 'live') {
        recheck = ctx.setTimeout(() => void showWhenFinished(target, current), LIVE_RECHECK_MS);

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

    ctx.addEventListener(window, 'wxt:locationchange', (event) => {
      url = event.newUrl.href;
      void sync();
    });
    await sync();
  },
});
