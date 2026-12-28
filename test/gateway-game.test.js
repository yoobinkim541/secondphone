import assert from 'node:assert/strict';
import test from 'node:test';
import {acquireLease, classifyAction, emptyGatewayState, gatewayStatus, heartbeatLease, releaseLease} from '../lib/gateway.js';
import {buildAdbInputArgs, buildScrcpyArgs, gamePlan, reflexBudget, summarizeLatency} from '../lib/game.js';
import {parseArgs} from '../lib/commands.js';

test('shared screen lease queues the second agent and promotes it on release', () => {
  const first = acquireLease(emptyGatewayState(), {
    owner: 'muse', task: 'compare Karrot listings', service: 'karrot', action: 'compare', now: 1000, ttlMs: 60000,
  });
  assert.equal(first.granted, true);
  assert.equal(first.policy.decision, 'autonomous');

  const second = acquireLease(first.state, {
    owner: 'pickle', task: 'search Naver', service: 'naver', action: 'search', now: 2000, ttlMs: 60000, queue: true,
  });
  assert.equal(second.granted, false);
  assert.equal(second.queued, true);
  assert.equal(second.position, 1);
  assert.equal(second.lease.owner, 'muse');

  const released = releaseLease(second.state, {owner: 'muse', now: 3000});
  assert.equal(released.released, true);
  assert.equal(released.next.owner, 'pickle');
  assert.equal(gatewayStatus(released.state, {now: 4000}).lease.owner, 'pickle');
});

test('lease heartbeat extends only the current owner and expiry promotes the queue', () => {
  const first = acquireLease(emptyGatewayState(), {
    owner: 'muse', task: 'read X', service: 'x', action: 'read', now: 0, ttlMs: 10000,
  });
  const queued = acquireLease(first.state, {
    owner: 'pickle', task: 'read KakaoTalk notifications', service: 'kakaotalk', action: 'read-notifications',
    now: 1000, ttlMs: 10000, queue: true,
  });
  assert.equal(heartbeatLease(queued.state, {owner: 'pickle', now: 2000}).ok, false);
  const beat = heartbeatLease(queued.state, {owner: 'muse', now: 9000});
  assert.equal(beat.ok, true);
  assert.equal(beat.lease.expiresAt, 19000);
  assert.equal(gatewayStatus(beat.state, {now: 19001}).lease.owner, 'pickle');
});

test('service policy separates autonomous reading from approval, owner-only and prohibited actions', () => {
  assert.equal(classifyAction('x', 'search').decision, 'autonomous');
  assert.equal(classifyAction('karrot', 'chat').decision, 'approval-required');
  assert.equal(classifyAction('naver', 'login').decision, 'owner-only');
  assert.equal(classifyAction('kakaotalk', 'dm').decision, 'approval-required');
  assert.equal(classifyAction('game', 'offline-play').decision, 'autonomous');
  assert.equal(classifyAction('game', 'ranked-auto-play').decision, 'prohibited');
  assert.equal(classifyAction('x', 'unknown-action').decision, 'approval-required');
});

test('fast game helpers build scrcpy and ADB input commands without faking multi-touch', () => {
  assert.deepEqual(buildScrcpyArgs({serial: 'S20', maxSize: 1280, maxFps: 60}), [
    '--serial=S20', '--max-size=1280', '--max-fps=60', '--video-bit-rate=12M',
    '--video-codec=h264', '--no-audio', '--stay-awake',
  ]);
  assert.deepEqual(buildAdbInputArgs({type: 'tap', x: 540.4, y: 1200}, {serial: 'S20'}),
    ['-s', 'S20', 'shell', 'input', 'tap', '540', '1200']);
  assert.deepEqual(buildAdbInputArgs({type: 'hold', x: 200, y: 800, durationMs: 700}),
    ['shell', 'input', 'swipe', '200', '800', '200', '800', '700']);
  assert.throws(() => buildAdbInputArgs({type: 'multi-touch'}), /scrcpy control socket/);
  assert.equal(gamePlan({serial: 'S20'}).architecture[1].layer, 'reflex');
});

test('latency summary and reflex budget use measured samples', () => {
  const summary = summarizeLatency([40, 50, 60, 200]);
  assert.equal(summary.medianMs, 50);
  assert.equal(summary.p95Ms, 200);
  assert.equal(summary.medianFps, 20);
  assert.deepEqual(reflexBudget({captureMs: 45, visionMs: 25, inputMs: 15, targetMs: 100}).verdict, 'within-target');
  assert.equal(reflexBudget({captureMs: 90, visionMs: 80, inputMs: 30, targetMs: 150}).verdict, 'over-target');
});

test('gateway and game commands parse their safety flags', () => {
  const gateway = parseArgs(['gateway', 'acquire', '--owner', 'muse', '--task', 'compare listings',
    '--service', 'karrot', '--action', 'compare', '--queue', '--ttl', '120']);
  assert.equal(gateway.command, 'gateway');
  assert.equal(gateway.options.ttlMs, 120000);
  assert.equal(gateway.options.queue, true);

  const game = parseArgs(['game', 'input', '--type', 'tap', '--x', '540', '--y', '1200', '--dry-run']);
  assert.equal(game.command, 'game');
  assert.equal(game.options.inputType, 'tap');
  assert.throws(() => parseArgs(['game', 'input', '--type', 'tap', '--x', '1', '--y', '2']), /--dry-run/);
});
