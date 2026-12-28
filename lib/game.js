// Fast game loop helpers.
//
// Cloud agents are planners, not reflexes: a screenshot/tool-call loop is far
// too slow for action games. The fast path is local: USB + scrcpy video,
// local vision/policy, and ADB/scrcpy input. These helpers build and validate
// that path and summarize measured latency; they do not bypass anti-cheat,
// account rules, or game terms.

const SERIAL_RE = /^[A-Za-z0-9._:-]+$/;

function checkSerial(serial) {
  if (serial === undefined) return undefined;
  if (!SERIAL_RE.test(serial)) throw new Error('Invalid device serial.');
  return serial;
}

function intIn(name, value, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(name + ' must be an integer from ' + min + ' to ' + max + '.');
  }
  return value;
}

function coord(name, value) {
  if (!Number.isFinite(value) || value < 0 || value > 10000) {
    throw new Error(name + ' must be a number from 0 to 10000.');
  }
  return Math.round(value);
}

export function buildScrcpyArgs({
  serial,
  maxSize = 1600,
  maxFps = 60,
  bitRate = '12M',
  audio = false,
  stayAwake = true,
} = {}) {
  checkSerial(serial);
  intIn('maxSize', maxSize, 320, 3840);
  intIn('maxFps', maxFps, 1, 240);
  if (!/^\d+(?:\.\d+)?[KM]$/.test(bitRate)) throw new Error('bitRate takes a value such as 8M or 12000K.');
  return [
    ...(serial ? ['--serial=' + serial] : []),
    '--max-size=' + maxSize,
    '--max-fps=' + maxFps,
    '--video-bit-rate=' + bitRate,
    '--video-codec=h264',
    ...(audio ? [] : ['--no-audio']),
    ...(stayAwake ? ['--stay-awake'] : []),
  ];
}

/**
 * Build one ADB input command. True multi-touch is deliberately not faked
 * through `adb shell input`: it needs the scrcpy control socket or an
 * on-device accessibility gesture adapter.
 */
export function buildAdbInputArgs(action, {serial} = {}) {
  checkSerial(serial);
  const prefix = [...(serial ? ['-s', serial] : []), 'shell', 'input'];
  if (!action || typeof action !== 'object') throw new Error('action is required.');
  switch (action.type) {
    case 'tap':
      return [...prefix, 'tap', String(coord('x', action.x)), String(coord('y', action.y))];
    case 'swipe': {
      const duration = intIn('durationMs', action.durationMs ?? 120, 1, 10000);
      return [...prefix, 'swipe', String(coord('x1', action.x1)), String(coord('y1', action.y1)),
        String(coord('x2', action.x2)), String(coord('y2', action.y2)), String(duration)];
    }
    case 'hold': {
      const duration = intIn('durationMs', action.durationMs ?? 500, 1, 30000);
      const x = String(coord('x', action.x));
      const y = String(coord('y', action.y));
      return [...prefix, 'swipe', x, y, x, y, String(duration)];
    }
    case 'key': {
      if (!/^[A-Z0-9_]{1,40}$/.test(action.key ?? '')) throw new Error('key takes an Android key name such as BACK or DPAD_CENTER.');
      return [...prefix, 'keyevent', action.key];
    }
    case 'multi-touch':
      throw new Error('multi-touch needs the scrcpy control socket or an on-device gesture adapter; adb shell input cannot hold a joystick and tap a skill at once.');
    default:
      throw new Error('Unknown game input type: ' + action.type + '.');
  }
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

export function summarizeLatency(samplesMs) {
  if (!Array.isArray(samplesMs) || !samplesMs.length) throw new Error('samplesMs must be a non-empty array.');
  const samples = samplesMs.map(Number);
  if (samples.some(value => !Number.isFinite(value) || value < 0)) throw new Error('samplesMs takes non-negative numbers.');
  const sorted = [...samples].sort((a, b) => a - b);
  const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
  const median = percentile(sorted, 50);
  return {
    count: samples.length,
    minMs: sorted[0],
    medianMs: median,
    p95Ms: percentile(sorted, 95),
    maxMs: sorted[sorted.length - 1],
    meanMs: Math.round(mean * 100) / 100,
    medianFps: median > 0 ? Math.round((1000 / median) * 100) / 100 : null,
  };
}

export function reflexBudget({captureMs, visionMs, inputMs, targetMs = 150} = {}) {
  for (const [name, value] of Object.entries({captureMs, visionMs, inputMs, targetMs})) {
    if (!Number.isFinite(value) || value < 0) throw new Error(name + ' must be a non-negative number.');
  }
  const totalMs = captureMs + visionMs + inputMs;
  return {
    captureMs, visionMs, inputMs, targetMs, totalMs,
    headroomMs: targetMs - totalMs,
    verdict: totalMs <= targetMs ? 'within-target' : 'over-target',
    note: totalMs <= targetMs
      ? 'Fast enough for the chosen reflex target; still verify input success on the device.'
      : 'Move perception/policy local, lower stream size/fps, or use a game-specific adapter.',
  };
}

export function gamePlan(options = {}) {
  const scrcpyArgs = buildScrcpyArgs(options);
  return {
    architecture: [
      {layer: 'planner', who: 'Muse / Pickle', cadence: 'seconds to minutes', job: 'goal, strategy, exceptions, owner approval'},
      {layer: 'reflex', who: 'local executor on the computer', cadence: 'frame to frame', job: 'scrcpy frames, local vision/policy, input injection'},
      {layer: 'phone gateway', who: 'SecondPhone MCP', cadence: 'task to task', job: 'menus, notifications, login handoff, slow app work'},
    ],
    scrcpy: {program: 'scrcpy', args: scrcpyArgs},
    input: {
      adb: ['tap', 'swipe', 'hold', 'key'],
      multiTouch: 'scrcpy control socket or on-device accessibility gesture adapter',
    },
    measure: [
      'capture-to-frame latency and actual fps',
      'vision/policy latency per frame',
      'input injection latency and success rate',
      'joystick hold plus skill tap at the same time',
      '10 minute thermal, battery and disconnect behavior',
      'exceptions that need a planner or the owner',
    ],
    scope: {
      allowed: ['offline games', 'single-player games', 'games you built', 'games whose terms allow automation'],
      excluded: ['ranked auto-play', 'anti-cheat bypass', 'ban evasion', 'account boosting'],
    },
  };
}
