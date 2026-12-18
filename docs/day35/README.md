# Day 35 — We did it!

The 35-day AI Engineering Challenge ends with an Easter egg in the web workspace. Find the fox below the navigation tabs. Hover or use Tab to reveal both choices. Clicking the fox directly starts **GO!**.

## Try it

| Mode | Controls | What to expect |
| --- | --- | --- |
| Grand Finale | **GO!** | The fox, dinosaurs and robot send pieces of the current screen flying. The cast gathers before the fireworks and **WE DID IT!** banner. The sequence takes about 25 seconds. |
| Destruction Mode | **PLAY**, arrow keys or WASD, Space | Move the fox and swing at the outlined target. Misses leave the score unchanged. Clearing a panel counts its nested controls. Reach 100% to start the victory scene. |
| Animated Actions | **Labs → Chat → Conversations → Sessions** | Enable **Animated Actions** above the list. Expand **Sessions** first on narrow screens. Create a disposable session, then delete it through its menu and confirm. |

Use **Replay** to restart the selected mode. **Escape** or **Back to App** closes it and returns focus to the fox. **Mute** controls the shared sound effects for the current page. Destruction Mode requires a keyboard.

## What changes in the workspace

The two full-screen modes are visual. The [launcher](../../web/grand-finale/GrandFinale.tsx) opens a dialog over the mounted workspace. Canvas sprites and reversible Web Animations act on visible elements. The game uses screen geometry to choose targets. Closing it cancels the animations and restores the interface. In-flight application requests can continue.

**Session creation and deletion are real operations.** The normal confirmation and error handling apply. Only a successful operation triggers the [animation manager](../../web/grand-finale/AnimatedActionManager.tsx). The artist reveals the new row with brushstrokes. The demolition fox strikes an inert visual copy of the deleted row. Both share a roughly 5.8-second round trip from a distant burrow, with fading paw prints on each walk. Interacting with the app can dismiss the animation without undoing the operation.

The toggle defaults to off and is saved in this browser when local storage is available. A newer action can replace an unfinished scene. Hidden rows, insufficient space for a separate burrow or an animation failure fall back to the regular interface. With reduced motion enabled, the finale shows a still celebration, the game keeps its controls with fewer effects, and chat animations and sound are suppressed.

## Local verification

Use the [project setup](../../README.md#local-development) and a local Chrome installation. The browser checks use an existing Playwright installation. Set `PLAYWRIGHT_MODULE` to its absolute module path if it is outside the project. Run from the repository root.

```sh
pnpm typecheck
pnpm build
pnpm test --maxWorkers=1
node scripts/routing-ui-smoke.cjs --finale
node tests/animated-actions-browser.mjs
```

- [Finale and game checks](../../tests/grand-finale-browser.mjs) cover choreography, keyboard controls, misses, completion, replay, reduced motion, focus restoration and a request held open across launch.
- [Chat checks](../../tests/animated-actions-browser.mjs) use a temporary SQLite database and a loopback API. They cover the preference, failed and canceled requests, rapid actions, animation failure, both journeys, audio cleanup and narrow layouts.

These checks use isolated fixtures and require no live model or production account. Keep optional screenshots outside the repository.
