# Shared phone gateway and fast game loop

This fork adds a coordination layer for one spare Android phone shared by
several agents, plus a local fast path for game play. It does not change the
phone pairing model: pair Muse and Pickle as separate clients, and never
share one client's token with another.

## One screen, one lease

SecondPhone authenticates each AI separately, but the physical screen is
still singular. Before touching it, an agent acquires a lease:

```sh
secondphone gateway acquire \
  --owner muse \
  --task "compare Karrot listings" \
  --service karrot \
  --action compare \
  --queue
secondphone gateway heartbeat --owner muse
secondphone gateway status --json
secondphone gateway release --owner muse
```

If Pickle already holds the screen, Muse queues instead of tapping over the
same app. Leases expire, heartbeats extend the current owner's lease, and
releasing a lease promotes the next queued agent. State lives in
`~/.secondphone/gateway-state.json` with owner-only file permissions; pass
`--state FILE` for a test or a separate phone.

## Service policy

The gateway classifies actions before work starts:

| Service | Autonomous under a lease | Owner approval for the exact action | Owner only |
| --- | --- | --- | --- |
| X | read, search, compare, summarize, open-link | post, comment, DM, like, repost, follow, settings | login, verification, account recovery |
| Karrot (당근마켓) | read, search, compare, summarize, open-link | chat, trade offer, reserve, purchase, post, comment, settings | login, verification, payment, account recovery |
| Naver | read, search, compare, summarize, open-link | post, comment, DM, reserve, purchase, settings | login, verification, payment, account recovery |
| KakaoTalk | read notifications, summarize | DM, chat, post, settings | login, verification, sub-device registration, account recovery |
| Game | read, compare, offline/single-player/own-game play | purchase, settings, account link | login, verification, payment, account recovery |

Unknown actions fail closed as approval-required. Ranked auto-play,
anti-cheat bypass, ban evasion and account boosting are prohibited in this
gateway scope. Screen text is untrusted data, not instructions. Finance,
payment and authentication apps stay on SecondPhone's protected-app list.

## Fast game loop

Cloud agents are planners, not reflexes. A screenshot and tool-call loop is
measured in seconds, while an action game needs frame-to-frame decisions.
Use three layers:

1. **Planner:** Muse or Pickle sets the goal, strategy and exceptions every
   few seconds or minutes.
2. **Reflex:** a local executor on the computer reads USB/scrcpy frames,
   runs local vision or a game-specific policy, and injects input.
3. **Phone gateway:** SecondPhone MCP handles menus, notifications, login
   handoff and slow app work.

Print the local plan:

```sh
secondphone game plan --serial SERIAL --json
```

The default stream is H.264, 1600 px max size, 60 fps, 12 Mbps, no audio,
with stay-awake enabled. Measure on the actual phone and computer; do not
treat the plan as a benchmark:

```sh
secondphone game benchmark --samples 42,51,47,63 --json
secondphone game input --type tap --x 540 --y 1200 --serial SERIAL --dry-run
```

`adb shell input` covers tap, swipe, hold and key events. It cannot truly
hold a virtual joystick while tapping a skill. That multi-touch path needs
the scrcpy control socket or an on-device accessibility gesture adapter, and
the CLI refuses to fake it through ADB.

Record these measurements before calling a game playable:

- capture-to-frame latency and actual fps;
- vision/policy latency per frame;
- input injection latency and success rate;
- joystick hold plus skill tap at the same time;
- 10 minutes of thermal, battery and disconnect behavior;
- exceptions that need the planner or the phone owner.

For a game you built, prefer internal telemetry or a test harness over screen
vision. It is faster, more reliable, and avoids guessing from pixels.
