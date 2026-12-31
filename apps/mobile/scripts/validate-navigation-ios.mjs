#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { copyFile, cp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { carPlayProofDecisionApplied } from './carplay-proof-decision.mjs';

import {
  isRetryableMaestroInfrastructureFailure,
  readMaestroDebugOutput,
} from './maestro-retry.mjs';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const mobileDirectory = resolve(scriptDirectory, '..');
const rootDirectory = resolve(mobileDirectory, '../..');
const finalArtifacts = resolve(
  rootDirectory,
  process.env.NAVOSS_ARTIFACTS_DIR ?? 'artifacts/navigation-validation',
);
const temporaryArtifacts = `${finalArtifacts}.tmp`;
const logsDirectory = join(temporaryArtifacts, 'logs');
const screenshotsDirectory = join(temporaryArtifacts, 'screenshots');
const pixelsDirectory = join(temporaryArtifacts, 'pixels');
const stagedAppDirectory = resolve(`/tmp/navoss-navigation-validation-app-${String(process.pid)}`);
const stagedAppPath = join(stagedAppDirectory, 'NavOSS.app');
const simulatorName = process.env.NAVOSS_SIMULATOR_NAME ?? 'NavOSS iPhone 15 Pro Max';
const developerDirectory =
  process.env.DEVELOPER_DIR ?? '/Applications/Xcode.app/Contents/Developer';
const carPlayFollowups = process.argv.includes('--carplay-followups');
const carPlayOnly = process.argv.includes('--carplay-only') || carPlayFollowups;
const phoneOnly = process.argv.includes('--phone-only');
const reuseBuild = process.argv.includes('--reuse-build');
// Also captures CarPlay on the installed offline style. Needs a region installed on the simulator
// beforehand (docs/testing/navigation-validation.md), so it is opt-in.
const offlineStyles = process.argv.includes('--offline');
const phases = [];
const failures = [];
const children = new Set();
const startedAt = new Date();
let simulatorId;
let appPath;
let cleanupPromise;

const environment = {
  ...process.env,
  DEVELOPER_DIR: developerDirectory,
  EXPO_PUBLIC_API_URL: 'http://127.0.0.1:3001',
  MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED: 'true',
  MAESTRO_CLI_NO_ANALYTICS: '1',
  MAESTRO_DRIVER_STARTUP_TIMEOUT: '120000',
  NAVOSS_API_URL: 'http://127.0.0.1:3001',
  NAVOSS_CARPLAY_ENABLED: '1',
  NAVOSS_CARPLAY_ENTITLEMENT_ENABLED: '0',
  NAVOSS_GOOGLE_PLACES_ENABLED: '0',
  NAVOSS_SIMULATOR_NAME: simulatorName,
  PATH: `${process.env.PATH ?? ''}:${process.env.HOME}/.maestro/bin`,
};

function delay(milliseconds) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

function commandString(command, args) {
  return [command, ...args].map((value) => JSON.stringify(value)).join(' ');
}

function terminateProcessGroup(child, signal = 'SIGTERM') {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
}

async function run(command, args, options = {}) {
  const logPath = options.logPath;
  const log = logPath === undefined ? undefined : createWriteStream(logPath, { flags: 'a' });
  const started = Date.now();
  return await new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? rootDirectory,
      detached: true,
      env: { ...environment, ...options.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.add(child);
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let terminatedForOutput = false;
    let forceKillTimer;
    const timer = setTimeout(() => {
      timedOut = true;
      terminateProcessGroup(child);
      forceKillTimer = setTimeout(() => terminateProcessGroup(child, 'SIGKILL'), 5_000);
    }, options.timeoutMs ?? 300_000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      log?.write(chunk);
      if (options.echo) process.stdout.write(chunk);
      if (!terminatedForOutput && options.terminateOnOutput?.(`${stdout}\n${stderr}`)) {
        terminatedForOutput = true;
        terminateProcessGroup(child);
        forceKillTimer = setTimeout(() => terminateProcessGroup(child, 'SIGKILL'), 5_000);
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      log?.write(chunk);
      if (options.echo) process.stderr.write(chunk);
      if (!terminatedForOutput && options.terminateOnOutput?.(`${stdout}\n${stderr}`)) {
        terminatedForOutput = true;
        terminateProcessGroup(child);
        forceKillTimer = setTimeout(() => terminateProcessGroup(child, 'SIGKILL'), 5_000);
      }
    });
    child.on('error', rejectRun);
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      if (timedOut || terminatedForOutput) terminateProcessGroup(child, 'SIGKILL');
      if (forceKillTimer !== undefined) clearTimeout(forceKillTimer);
      children.delete(child);
      log?.end();
      const result = { code: code ?? 1, durationMs: Date.now() - started, signal, stderr, stdout };
      if (timedOut) {
        rejectRun(
          Object.assign(
            new Error(
              `Timed out after ${String(options.timeoutMs ?? 300_000)} ms: ${commandString(command, args)}`,
            ),
            { result },
          ),
        );
      } else if (terminatedForOutput) {
        rejectRun(
          Object.assign(
            new Error(`${commandString(command, args)} terminated after infrastructure failure`),
            { result },
          ),
        );
      } else if (code === 0) resolveRun(result);
      else
        rejectRun(
          Object.assign(
            new Error(
              `${commandString(command, args)} exited ${String(code)}${signal ? ` (${signal})` : ''}`,
            ),
            { result },
          ),
        );
    });
  });
}

function startService(name, command, args, cwd, env = {}) {
  const log = createWriteStream(join(logsDirectory, `${name}.log`), { flags: 'a' });
  const child = spawn(command, args, {
    cwd,
    detached: true,
    env: { ...environment, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.add(child);
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  child.on('close', () => {
    children.delete(child);
    log.end();
  });
  return child;
}

async function phase(name, action, { critical = false } = {}) {
  const entry = { name, startedAt: new Date().toISOString(), status: 'running' };
  phases.push(entry);
  const phaseStarted = Date.now();
  try {
    await action();
    entry.status = 'passed';
  } catch (error) {
    entry.status = 'failed';
    entry.error = error instanceof Error ? error.message : String(error);
    failures.push(`${name}: ${entry.error}`);
    if (critical) throw error;
  } finally {
    entry.durationMs = Date.now() - phaseStarted;
  }
}

async function waitForUrl(url, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {}
    await delay(500);
  }
  throw new Error(`Service did not become ready: ${url}`);
}

function findSimulator() {
  const result = spawnSync('xcrun', ['simctl', 'list', '--json', 'devices', 'available'], {
    encoding: 'utf8',
    env: environment,
  });
  if (result.status !== 0) throw new Error(result.stderr || 'simctl list failed');
  const devices = Object.values(JSON.parse(result.stdout).devices).flat();
  const simulator = devices.find((device) => device.isAvailable && device.name === simulatorName);
  if (simulator === undefined) throw new Error(`Simulator not found: ${simulatorName}`);
  return simulator.udid;
}

async function screenshot(name) {
  const destination = join(screenshotsDirectory, `${name}.png`);
  await run('xcrun', ['simctl', 'io', simulatorId, 'screenshot', destination], {
    logPath: join(logsDirectory, 'screenshots.log'),
    timeoutMs: 30_000,
  });
  return destination;
}

async function setLocationPrivacy(action) {
  // A stale TCC entry silently defeats `grant`: the permission prompt still appears and obscures
  // the captured screenshots, which fails pixel validation on a run whose app is otherwise fine.
  // Clearing the entry first makes the grant deterministic on a freshly installed app.
  if (action === 'grant') {
    await run('xcrun', ['simctl', 'privacy', simulatorId, 'reset', 'all', 'org.navoss.mobile'], {
      timeoutMs: 30_000,
    }).catch(() => undefined);
  }
  const command = ['simctl', 'privacy', simulatorId, action, 'location', 'org.navoss.mobile'];
  try {
    await run('xcrun', command, { timeoutMs: 30_000 });
  } catch {
    await run('xcrun', ['simctl', 'shutdown', simulatorId], { timeoutMs: 30_000 }).catch(
      () => undefined,
    );
    await run(
      'xcrun',
      ['simctl', 'terminate', simulatorId, 'dev.mobile.maestro-driver-iosUITests.xctrunner'],
      { timeoutMs: 30_000 },
    ).catch(() => undefined);
    await run('xcrun', ['simctl', 'boot', simulatorId], { timeoutMs: 30_000 });
    // A boot on a busy hosted runner can take minutes: the nightly run 53050906530 hit this
    // cap after a 15-minute cold build while the runner was still shedding its load.
    await run('xcrun', ['simctl', 'bootstatus', simulatorId, '-b'], { timeoutMs: 300_000 });
    await run('xcrun', command, { timeoutMs: 30_000 });
  }
  if (action === 'grant') {
    await run(
      'xcrun',
      ['simctl', 'privacy', simulatorId, 'grant', 'location-always', 'org.navoss.mobile'],
      { timeoutMs: 30_000 },
    );
  }
}

async function installSimulatorApp() {
  const command = ['simctl', 'install', simulatorId, appPath];
  try {
    await run('xcrun', command, { timeoutMs: 60_000 });
  } catch {
    await run('xcrun', ['simctl', 'shutdown', simulatorId], { timeoutMs: 30_000 }).catch(
      () => undefined,
    );
    await run('xcrun', ['simctl', 'boot', simulatorId], { timeoutMs: 30_000 });
    await run('xcrun', ['simctl', 'bootstatus', simulatorId, '-b'], { timeoutMs: 300_000 });
    await run('xcrun', command, { timeoutMs: 60_000 });
  }
}

async function resetSimulatorApp() {
  await run('xcrun', ['simctl', 'terminate', simulatorId, 'org.navoss.mobile'], {
    timeoutMs: 15_000,
  }).catch(() => undefined);
  await run('xcrun', ['simctl', 'uninstall', simulatorId, 'org.navoss.mobile'], {
    timeoutMs: 30_000,
  }).catch(() => undefined);
  await installSimulatorApp();
  await run('xcrun', ['simctl', 'launch', simulatorId, 'org.navoss.mobile'], {
    timeoutMs: 30_000,
  });
}

async function runMaestroFlow(flowPath, logPath, timeoutMs) {
  const debugPath = `${logPath}.debug`;
  const args = ['--device', simulatorId, 'test', '--debug-output', debugPath, flowPath];
  const options = {
    logPath,
    terminateOnOutput: isRetryableMaestroInfrastructureFailure,
    timeoutMs,
  };
  try {
    await rm(debugPath, { force: true, recursive: true });
    await run('maestro', args, options);
  } catch (error) {
    const logOutput = await readFile(logPath, 'utf8').catch(() => '');
    const debugOutput = await readMaestroDebugOutput(debugPath);
    const output = `${error.result?.stdout ?? ''}\n${error.result?.stderr ?? ''}\n${logOutput}\n${debugOutput}`;
    if (!isRetryableMaestroInfrastructureFailure(output)) throw error;
    await run('xcrun', ['simctl', 'shutdown', simulatorId], { timeoutMs: 30_000 }).catch(
      () => undefined,
    );
    await run('killall', ['-9', 'com.apple.CoreSimulator.CoreSimulatorService'], {
      timeoutMs: 30_000,
    }).catch(() => undefined);
    // Showing the device is a convenience: Maestro drives a headless simulator, and Xcode 27
    // ships no Simulator.app (as in `run-maestro-ios.sh`). A missing window must not fail the
    // retry.
    await run('open', ['-a', 'Simulator', '--args', '-CurrentDeviceUDID', simulatorId], {
      timeoutMs: 30_000,
    }).catch(() => undefined);
    await run('xcrun', ['simctl', 'boot', simulatorId], { timeoutMs: 30_000 });
    await run('xcrun', ['simctl', 'bootstatus', simulatorId, '-b'], { timeoutMs: 300_000 });
    await run('xcrun', ['simctl', 'launch', simulatorId, 'org.navoss.mobile'], {
      timeoutMs: 30_000,
    });
    await rm(debugPath, { force: true, recursive: true });
    await run('maestro', args, options);
  }
}

/** Each CarPlay capture's map rectangle in screenshot pixels, keyed by file name. */
const carPlayMapFrames = {};
const carPlayProofCaptures = [];

async function waitForCarPlayScenarioReady(name, scenario, outputPath, timeoutMs = 300_000) {
  const token = `NAVOSS_CARPLAY_VISUAL_READY ${scenario}`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const output = await readFile(outputPath, 'utf8').catch(() => '');
    if (output.includes(token)) {
      // The harness prints where the CarPlay map sits in the screenshot, in pixels, just before
      // the ready token: positions are measured against it, not against the letterbox around it.
      const frameLine = output
        .split('\n')
        .find((line) => line.startsWith('NAVOSS_CARPLAY_VISUAL_MAP_FRAME '));
      if (frameLine === undefined)
        throw new Error(`CarPlay visual scenario printed no map frame: ${name}`);
      return JSON.parse(frameLine.slice('NAVOSS_CARPLAY_VISUAL_MAP_FRAME '.length));
    }
    const failure = output
      .split('\n')
      .find((line) => line.startsWith('NAVOSS_CARPLAY_VISUAL_FAILED'));
    if (failure !== undefined)
      throw new Error(`CarPlay visual scenario failed: ${name}: ${failure}`);
    await delay(250);
  }
  throw new Error(
    `CarPlay visual scenario never signalled ready: ${name} (expected "${token}" in ${outputPath})`,
  );
}

async function launchCarPlayScenario(name, scenario, appearance, extraEnvironment = {}) {
  // The harness prints a ready token once its scenario has rendered. Screenshotting after a fixed
  // delay instead captured the splash screen on hosted runners, which are slower to launch than a
  // developer Mac, and two such checkpoints came out byte-identical.
  const outputPath = join(logsDirectory, `carplay-${name}.out`);
  await rm(outputPath, { force: true });
  await run('xcrun', ['simctl', 'terminate', simulatorId, 'org.navoss.mobile'], {
    logPath: join(logsDirectory, 'carplay.log'),
    timeoutMs: 15_000,
  }).catch(() => undefined);
  await run(
    'xcrun',
    [
      'simctl',
      'launch',
      `--stdout=${outputPath}`,
      `--stderr=${outputPath}`,
      '--terminate-running-process',
      simulatorId,
      'org.navoss.mobile',
    ],
    {
      env: {
        SIMCTL_CHILD_NAVOSS_CARPLAY_VISUAL_APPEARANCE: appearance,
        SIMCTL_CHILD_NAVOSS_CARPLAY_VISUAL_SCENARIO: scenario,
        // Recorded /v2/routes responses for the real-* scenarios; the simulator reads host paths.
        SIMCTL_CHILD_NAVOSS_ROUTE_FIXTURES_DIR: join(mobileDirectory, 'test/fixtures/routes-v2'),
        ...extraEnvironment,
      },
      logPath: join(logsDirectory, 'carplay.log'),
      // The first launch on a newly created hosted-runner simulator can exceed 30 s, and on a
      // busy runner (run 53050906530) much longer: give the whole scenario launch the budget.
      timeoutMs: 300_000,
    },
  );
  return outputPath;
}

async function captureCarPlayScenario(name, scenario, appearance, readyTimeoutMs = 300_000) {
  const outputPath = await launchCarPlayScenario(name, scenario, appearance);
  carPlayMapFrames[`${name}.png`] = await waitForCarPlayScenarioReady(
    name,
    scenario,
    outputPath,
    readyTimeoutMs,
  );
  await screenshot(name);
  return outputPath;
}

function readCarPlayProofOutput(output) {
  const lines = output.split('\n');
  const failure = lines.find((line) => line.startsWith('NAVOSS_CARPLAY_VISUAL_FAILED'));
  if (failure !== undefined) throw new Error(failure);
  const stateLine = lines.findLast((line) => line.startsWith('NAVOSS_CARPLAY_PROOF_STATE '));
  const frameLine = lines.findLast((line) => line.startsWith('NAVOSS_CARPLAY_VISUAL_MAP_FRAME '));
  return {
    state: stateLine && JSON.parse(stateLine.slice('NAVOSS_CARPLAY_PROOF_STATE '.length)),
    frame: frameLine && JSON.parse(frameLine.slice('NAVOSS_CARPLAY_VISUAL_MAP_FRAME '.length)),
  };
}

async function waitForCarPlayProofState(outputPath, predicate, checkpoint, timeoutMs = 300_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const observed = readCarPlayProofOutput(await readFile(outputPath, 'utf8').catch(() => ''));
    if (observed.state !== undefined) {
      if (!observed.state.trip) throw new Error(`${checkpoint}: navigation ended unexpectedly.`);
      if (!observed.state.pausedMapClean) {
        throw new Error(`${checkpoint}: paused guidance retained maneuver/road/limit map inputs.`);
      }
      if (observed.frame !== undefined && predicate(observed.state)) return observed;
    }
    await delay(250);
  }
  throw new Error(`CarPlay proof never reached ${checkpoint}; see ${outputPath}`);
}

async function waitForCarPlayProofDecision(outputPath, expected) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const output = await readFile(outputPath, 'utf8');
    if (carPlayProofDecisionApplied(output, expected)) return;
    await delay(250);
  }
  throw new Error(`CarPlay proof did not acknowledge ${expected.action}; see ${outputPath}`);
}

async function captureCarPlayProof(name, outputPath, predicate) {
  const before = await waitForCarPlayProofState(outputPath, predicate, name);
  await screenshot(name);
  const after = readCarPlayProofOutput(await readFile(outputPath, 'utf8'));
  if (after.state === undefined || !predicate(after.state)) {
    throw new Error(
      `${name}: state changed during capture; preserve logs and rerun this scenario.`,
    );
  }
  carPlayMapFrames[`${name}.png`] = before.frame;
  carPlayProofCaptures.push({ file: `${name}.png`, before: before.state, after: after.state });
  return after.state;
}

async function driveCarPlayProofTrace(configuration, trace) {
  await run(
    'xcrun',
    [
      'simctl',
      'location',
      simulatorId,
      'start',
      `--speed=${configuration.speedMetersPerSecond}`,
      `--distance=${configuration.sampleDistanceMeters}`,
      ...configuration[trace],
    ],
    { logPath: join(logsDirectory, 'carplay-proof-location.log'), timeoutMs: 30_000 },
  );
}

async function clearCarPlayProofLocation() {
  await run('xcrun', ['simctl', 'location', simulatorId, 'clear'], {
    logPath: join(logsDirectory, 'carplay-proof-location.log'),
    timeoutMs: 30_000,
  });
}

async function runCarPlayFollowups() {
  const configuration = JSON.parse(
    await readFile(join(mobileDirectory, 'test/fixtures/carplay-followups/scenarios.json'), 'utf8'),
  );
  const selectedIds = process.env.NAVOSS_CARPLAY_PROOF_SCENARIOS?.split(',').filter(Boolean);
  if (selectedIds?.some((id) => !configuration.scenarios.some((scenario) => scenario.id === id))) {
    throw new Error('NAVOSS_CARPLAY_PROOF_SCENARIOS contains an unknown scenario ID.');
  }
  const scenarios = configuration.scenarios.filter(
    (scenario) => selectedIds === undefined || selectedIds.includes(scenario.id),
  );
  await writeFile(
    join(temporaryArtifacts, 'carplay-followup-configuration.json'),
    `${JSON.stringify({ ...configuration, scenarios }, null, 2)}\n`,
  );
  try {
    for (const scenario of scenarios) {
      // Each seed starts on its route. Cleared alone, the simulator could still give the relaunched
      // app the previous scenario's last (off-route) fix, and Automatic rerouted the seed trip on it.
      await run('xcrun', ['simctl', 'location', simulatorId, 'set', configuration.seedTrace[0]], {
        logPath: join(logsDirectory, 'carplay-proof-location.log'),
        timeoutMs: 30_000,
      });
      const launchEnvironment = {
        SIMCTL_CHILD_NAVOSS_CARPLAY_PROOF_MODE: scenario.mode,
        SIMCTL_CHILD_NAVOSS_CARPLAY_PROOF_PHASE: 'seed',
      };
      let outputPath = await launchCarPlayScenario(
        `${scenario.id}-seed`,
        scenario.id,
        'light',
        launchEnvironment,
      );
      await waitForCarPlayProofState(outputPath, (state) => state.trip, `${scenario.id} seeded`);
      await driveCarPlayProofTrace(configuration, 'seedTrace');
      const seeded = (state) =>
        state.guidance && state.position && state.checkpointReady && !state.routeChanged;
      await waitForCarPlayProofState(outputPath, seeded, `${scenario.id} early progress`);
      await clearCarPlayProofLocation();
      await captureCarPlayProof(`carplay-proof-${scenario.id}-seed`, outputPath, seeded);
      if (scenario.restoreAfterSeconds !== undefined) {
        await run('xcrun', ['simctl', 'terminate', simulatorId, 'org.navoss.mobile'], {
          logPath: join(logsDirectory, 'carplay.log'),
          timeoutMs: 30_000,
        });
        // More than the native 15 s live-fix window, so the simulator's cached seed cannot
        // resolve the restored trip before the locating capture. Countercase 7b uses 40 s.
        await delay(scenario.restoreAfterSeconds * 1_000);
        outputPath = await launchCarPlayScenario(`${scenario.id}-restore`, scenario.id, 'light', {
          ...launchEnvironment,
          SIMCTL_CHILD_NAVOSS_CARPLAY_PROOF_PHASE: 'observe',
        });
        await captureCarPlayProof(
          `carplay-proof-${scenario.id}-locating`,
          outputPath,
          (state) =>
            state.navigating && !state.guidance && state.pause === 'locating' && !state.position,
        );
      }
      await driveCarPlayProofTrace(configuration, scenario.trace);
      await captureCarPlayProof(
        `carplay-proof-${scenario.id}-first-fix`,
        outputPath,
        (state) => state.navigating && state.position,
      );
      if (scenario.decision !== undefined) {
        const proposed = (state) => state.proposal && !state.guidance && state.pause !== '';
        await waitForCarPlayProofState(outputPath, proposed, `${scenario.id} paused proposal`);
        await clearCarPlayProofLocation();
        const proposalState = await captureCarPlayProof(
          `carplay-proof-${scenario.id}-proposal`,
          outputPath,
          proposed,
        );
        const decisionOffset = (await readFile(outputPath, 'utf8')).length;
        await runMaestroFlow(
          join(
            rootDirectory,
            `.maestro/navigation-validation/carplay-proof-${scenario.decision}.yaml`,
          ),
          join(logsDirectory, `carplay-proof-${scenario.id}-decision.log`),
          60_000,
        );
        await waitForCarPlayProofDecision(outputPath, {
          action: scenario.decision,
          proposalID: proposalState.proposalID,
          after: decisionOffset,
        });
        const decided = (state) =>
          !state.proposal &&
          (scenario.decision === 'accept'
            ? state.routeChanged && state.guidance
            : !state.routeChanged && !state.guidance && state.rerouteDeclined === true);
        await captureCarPlayProof(
          `carplay-proof-${scenario.id}-${scenario.decision}`,
          outputPath,
          decided,
        );
        if (scenario.decision === 'decline') {
          await driveCarPlayProofTrace(configuration, 'rejoinTrace');
          await captureCarPlayProof(
            `carplay-proof-${scenario.id}-rejoin`,
            outputPath,
            (state) => state.guidance && !state.routeChanged && state.pause === '',
          );
        }
      } else {
        await captureCarPlayProof(
          `carplay-proof-${scenario.id}-rerouted`,
          outputPath,
          (state) => state.routeChanged && state.guidance && state.pause === '',
        );
      }
    }
  } finally {
    await clearCarPlayProofLocation();
    await writeFile(
      join(temporaryArtifacts, 'carplay-followup-captures.json'),
      `${JSON.stringify(carPlayProofCaptures, null, 2)}\n`,
    );
  }
}

async function sha256(path) {
  const data = await readFile(path);
  return createHash('sha256').update(data).digest('hex');
}

function cleanup() {
  cleanupPromise ??= (async () => {
    if (simulatorId !== undefined) {
      spawnSync('xcrun', ['simctl', 'location', simulatorId, 'clear'], { env: environment });
      spawnSync('xcrun', ['simctl', 'terminate', simulatorId, 'org.navoss.mobile'], {
        env: environment,
      });
      spawnSync(
        'xcrun',
        ['simctl', 'terminate', simulatorId, 'dev.mobile.maestro-driver-iosUITests.xctrunner'],
        { env: environment },
      );
    }
    const activeChildren = [...children];
    for (const child of activeChildren) terminateProcessGroup(child);
    if (activeChildren.length > 0) await delay(5_000);
    for (const child of activeChildren) terminateProcessGroup(child, 'SIGKILL');
    await rm(stagedAppDirectory, { force: true, recursive: true });
  })();
  return cleanupPromise;
}

for (const [signal, exitCode] of [
  ['SIGINT', 130],
  ['SIGTERM', 143],
]) {
  process.once(signal, () => {
    void cleanup().finally(() => process.exit(exitCode));
  });
}

await rm(temporaryArtifacts, { force: true, recursive: true });
await mkdir(logsDirectory, { recursive: true });
await mkdir(screenshotsDirectory, { recursive: true });
await mkdir(pixelsDirectory, { recursive: true });

try {
  await phase(
    'preflight',
    async () => {
      if (Number(process.versions.node.split('.')[0]) !== 24) {
        throw new Error(`Node 24 is required; found ${process.versions.node}`);
      }
      // The focused live proof taps Ask-first actions on the harness's actual map surface.
      // Static --carplay-only scenarios still need no Maestro installation.
      const requiredCommands = ['xcodebuild', 'xcrun', 'corepack', 'swift'];
      if (!carPlayOnly || carPlayFollowups) requiredCommands.push('maestro');
      for (const command of requiredCommands) {
        const result = spawnSync('sh', ['-c', `command -v ${command}`], {
          encoding: 'utf8',
          env: environment,
        });
        if (result.status !== 0) throw new Error(`Missing command: ${command}`);
      }
      simulatorId = findSimulator();
      await writeFile(
        join(temporaryArtifacts, 'environment.json'),
        `${JSON.stringify(
          {
            developerDirectory,
            node: process.version,
            simulatorId,
            simulatorName,
            xcode: spawnSync('xcodebuild', ['-version'], {
              encoding: 'utf8',
              env: environment,
            }).stdout.trim(),
          },
          null,
          2,
        )}\n`,
      );
    },
    { critical: true },
  );

  if (!phoneOnly) {
    await phase('native-tests', async () => {
      await run('corepack', ['pnpm', '--filter', '@navoss/mobile', 'test:native:ios'], {
        logPath: join(logsDirectory, 'native-tests.log'),
        // The full suite compiles for about two minutes and runs for more than three on a
        // loaded macos-26 runner (the generated-route invariants alone take over 30 s), so
        // the whole thing no longer fits in three minutes: nightly run 53050906530 was
        // killed here with 446 cases green and most suites never reached.
        timeoutMs: 600_000,
      });
    });
  }

  await phase(
    'build-simulator-app',
    async () => {
      if (reuseBuild) {
        const installedApp = spawnSync(
          'xcrun',
          ['simctl', 'get_app_container', simulatorId, 'org.navoss.mobile', 'app'],
          { encoding: 'utf8', env: environment },
        );
        appPath = installedApp.stdout.trim();
        if (installedApp.status !== 0 || !existsSync(appPath)) {
          throw new Error('Cannot reuse build because NavOSS is not installed on the simulator.');
        }
        await rm(stagedAppDirectory, { force: true, recursive: true });
        await mkdir(stagedAppDirectory, { recursive: true });
        await cp(appPath, stagedAppPath, { recursive: true });
        appPath = stagedAppPath;
        return;
      }
      await run(
        'corepack',
        ['pnpm', 'exec', 'expo', 'prebuild', '--platform', 'ios', '--clean', '--no-install'],
        {
          cwd: mobileDirectory,
          logPath: join(logsDirectory, 'prebuild.log'),
          timeoutMs: 180_000,
        },
      );
      await run('pod', ['install', '--silent'], {
        cwd: join(mobileDirectory, 'ios'),
        logPath: join(logsDirectory, 'pods.log'),
        timeoutMs: 300_000,
      });
      // Concurrent worktrees on one Mac must not share (and delete) each other's build.
      const derivedData = resolve(
        process.env.NAVOSS_DERIVED_DATA_DIR ?? '/tmp/navoss-navigation-validation-derived',
      );
      await rm(derivedData, { force: true, recursive: true });
      await run(
        'xcodebuild',
        [
          '-workspace',
          'NavOSS.xcworkspace',
          '-scheme',
          'NavOSS',
          '-configuration',
          'Debug',
          '-sdk',
          'iphonesimulator',
          '-destination',
          `platform=iOS Simulator,id=${simulatorId}`,
          '-derivedDataPath',
          derivedData,
          'CODE_SIGNING_ALLOWED=NO',
          'build',
        ],
        {
          cwd: join(mobileDirectory, 'ios'),
          logPath: join(logsDirectory, 'xcodebuild.log'),
          // A cold Debug build on a hosted macOS runner takes over 15 minutes; every nightly
          // CarPlay visuals run from 2026-09-22 was interrupted near the final Swift compile.
          timeoutMs: 2_100_000,
        },
      );
      appPath = join(derivedData, 'Build/Products/Debug-iphonesimulator/NavOSS.app');
      if (!existsSync(appPath)) throw new Error(`Built app not found: ${appPath}`);
      const dashboardSupport = spawnSync(
        '/usr/libexec/PlistBuddy',
        [
          '-c',
          'Print :UIApplicationSceneManifest:CPSupportsDashboardNavigationScene',
          join(appPath, 'Info.plist'),
        ],
        { encoding: 'utf8', env: environment },
      );
      if (dashboardSupport.status !== 0 || dashboardSupport.stdout.trim() !== 'true') {
        throw new Error('Built app is missing CarPlay Dashboard navigation eligibility.');
      }
      await run('codesign', ['--force', '--sign', '-', appPath], {
        logPath: join(logsDirectory, 'codesign.log'),
        timeoutMs: 60_000,
      });
      await rm(stagedAppDirectory, { force: true, recursive: true });
      await mkdir(stagedAppDirectory, { recursive: true });
      await cp(appPath, stagedAppPath, { recursive: true });
      appPath = stagedAppPath;
      await run('xcrun', ['simctl', 'boot', simulatorId], { timeoutMs: 30_000 }).catch(
        () => undefined,
      );
      await run('xcrun', ['simctl', 'bootstatus', simulatorId, '-b'], { timeoutMs: 300_000 });
    },
    { critical: true },
  );

  if (!carPlayOnly) {
    await phase(
      'phone-checkpoints',
      async () => {
        await run('xcrun', ['simctl', 'shutdown', simulatorId], {
          timeoutMs: 30_000,
        }).catch(() => undefined);
        await run('xcrun', ['simctl', 'boot', simulatorId], { timeoutMs: 30_000 });
        await run('xcrun', ['simctl', 'bootstatus', simulatorId, '-b'], {
          timeoutMs: 300_000,
        });
        await resetSimulatorApp();
        await setLocationPrivacy('reset');
        await run('xcrun', ['simctl', 'location', simulatorId, 'set', '51.04427,-114.06309'], {
          timeoutMs: 30_000,
        });
        startService('api', 'corepack', ['pnpm', '--filter', '@navoss/api', 'dev'], rootDirectory, {
          PORT: '3001',
        });
        startService(
          'metro',
          'corepack',
          [
            'pnpm',
            '--filter',
            '@navoss/mobile',
            'exec',
            'expo',
            'start',
            '--dev-client',
            '--host',
            'lan',
            '--port',
            '8081',
          ],
          rootDirectory,
        );
        await Promise.all([
          waitForUrl('http://127.0.0.1:3001/health'),
          waitForUrl('http://localhost:8081/status'),
        ]);
        await runMaestroFlow(
          resolve(rootDirectory, '.maestro/navigation-validation/automatic-location.yaml'),
          join(logsDirectory, 'automatic-location.log'),
          240_000,
        );
        await setLocationPrivacy('grant');
        await run(
          'sh',
          [
            './scripts/run-maestro-ios.sh',
            '../../.maestro/navigation-validation/phone-checkpoints.yaml',
          ],
          {
            cwd: mobileDirectory,
            logPath: join(logsDirectory, 'phone-checkpoints.log'),
            timeoutMs: 240_000,
          },
        );
        for (const name of ['preview', 'guidance', 'report']) {
          const source = `/tmp/navoss-validation-phone-${name}.png`;
          if (!existsSync(source)) throw new Error(`Maestro screenshot missing: ${source}`);
          await copyFile(source, join(screenshotsDirectory, `phone-${name}.png`));
        }
      },
      { critical: true },
    );

    await phase('phone-reroute', async () => {
      await run('sh', ['./scripts/run-reroute-maestro-ios.sh'], {
        cwd: mobileDirectory,
        logPath: join(logsDirectory, 'phone-reroute.log'),
        timeoutMs: 240_000,
      });
      await copyFile(
        '/tmp/navoss-validation-phone-reroute.png',
        join(screenshotsDirectory, 'phone-reroute.png'),
      );
    });

    await phase('phone-arrival', async () => {
      await run('sh', ['./scripts/run-arrival-maestro-ios.sh'], {
        cwd: mobileDirectory,
        env: {
          NAVOSS_SIMULATOR_APP_PATH: appPath,
          NAVOSS_SKIP_SIMULATOR_INSTALL: reuseBuild ? '1' : '0',
        },
        logPath: join(logsDirectory, 'phone-arrival.log'),
        timeoutMs: 240_000,
      });
      await copyFile(
        '/tmp/navoss-validation-phone-arrival.png',
        join(screenshotsDirectory, 'phone-arrival.png'),
      );
    });
  }

  if (!phoneOnly && !carPlayFollowups) {
    await phase('carplay-visuals', async () => {
      if (carPlayOnly && !reuseBuild) {
        await installSimulatorApp();
      }
      if (offlineStyles) {
        const container = spawnSync(
          'xcrun',
          ['simctl', 'get_app_container', simulatorId, 'org.navoss.mobile', 'data'],
          { encoding: 'utf8', env: environment },
        );
        const active = await readFile(
          join(container.stdout.trim(), 'Library/Application Support/NavOSSOffline/active.json'),
          'utf8',
        ).catch(() => undefined);
        if (
          container.status !== 0 ||
          active === undefined ||
          JSON.parse(active).regions.length === 0
        ) {
          throw new Error('--offline needs an offline region installed on the simulator.');
        }
      }
      await setLocationPrivacy('grant');
      await run(
        'xcrun',
        ['simctl', 'launch', '--terminate-running-process', simulatorId, 'org.navoss.mobile'],
        {
          timeoutMs: 60_000,
        },
      );
      await delay(5_000);
      // Some simulator runtimes ignore `simctl privacy grant location`, so the prompt is answered
      // through Maestro where it is installed. `--carplay-only` does not require Maestro (see
      // preflight), and on runners without it the grant above is what earlier runs relied on.
      const maestroAvailable =
        spawnSync('sh', ['-c', 'command -v maestro'], { encoding: 'utf8', env: environment })
          .status === 0;
      if (maestroAvailable) {
        await runMaestroFlow(
          resolve(rootDirectory, '.maestro/navigation-validation/accept-location-prompt.yaml'),
          join(logsDirectory, 'accept-location-prompt.log'),
          120_000,
        );
      }
      const offlineCaptures = offlineStyles
        ? [
            // The installed region's local style, restyled like the hosted one above.
            ['carplay-offline-preview-light', 'offline-preview', 'light'],
            ['carplay-offline-preview-dark', 'offline-preview', 'dark'],
            ['carplay-offline-guidance-light', 'offline-guidance', 'light'],
            ['carplay-offline-guidance-dark', 'offline-guidance', 'dark'],
          ]
        : [];
      for (const [name, scenario, appearance] of [
        ...offlineCaptures,
        ['carplay-preview-light', 'preview', 'light'],
        ['carplay-preview-dark', 'preview', 'dark'],
        ['carplay-preview-short', 'preview-short', 'light'],
        ['carplay-preview-resize', 'preview-resize', 'light'],
        ['carplay-progress-05', 'progress-05', 'light'],
        ['carplay-guidance-position-fallback', 'guidance-position-fallback', 'light'],
        ['carplay-progress-60', 'progress-60', 'light'],
        ['carplay-overview', 'overview', 'light'],
        ['carplay-clear', 'clear', 'light'],
        ['carplay-idle-location', 'idle-location', 'light'],
        ['carplay-hud-wide-chrome', 'hud-wide-chrome', 'light'],
        ['carplay-guidance-maneuver', 'guidance-maneuver', 'light'],
        ['carplay-guidance-night', 'guidance-night', 'dark'],
        // The owner's build 82 case: 5.7 km to the next maneuver, stopped and at 60 km/h.
        ['carplay-guidance-far-stopped', 'guidance-far-stopped', 'light'],
        ['carplay-guidance-far-moving', 'guidance-far-moving', 'light'],
        // A visible map about 250 pt wide; the full current-road name must fit.
        ['carplay-guidance-narrow', 'guidance-narrow', 'light'],
        ['carplay-guidance-annotations', 'guidance-annotations', 'light'],
        ['carplay-community-reports', 'community-reports', 'light'],
        ['carplay-flow-report-private', 'report-private', 'light'],
        ['carplay-flow-report-shared', 'report-shared', 'light'],
        ['carplay-flow-community-settings', 'community-settings', 'dark'],
        ['carplay-maneuver-symbols', 'maneuver-symbols', 'light'],
        // Real recorded /v2/routes responses: lanes, exits and signposts from the router.
        ['carplay-real-calgary-exit', 'real-calgary-exit', 'light'],
        ['carplay-real-calgary-exit-night', 'real-calgary-exit-night', 'dark'],
        ['carplay-real-vancouver-exit', 'real-vancouver-exit', 'light'],
        ['carplay-real-vancouver-lanes-night', 'real-vancouver-lanes-night', 'dark'],
        // Flow scenarios: production map plus a labelled mock of CarPlay's own template, whose
        // content comes from production presentation code. See docs/architecture/carplay.md.
        ['carplay-flow-search-hub', 'search-hub', 'light'],
        ['carplay-flow-search-results', 'search-results', 'light'],
        ['carplay-flow-preview-alternatives', 'preview-alternatives', 'light'],
        ['carplay-flow-guidance-lanes-then', 'guidance-lanes-then', 'light'],
        ['carplay-flow-guidance-roundabout', 'guidance-roundabout', 'dark'],
        ['carplay-flow-reroute-proposal', 'reroute-proposal', 'light'],
        ['carplay-flow-arrival', 'arrival', 'light'],
        ['carplay-flow-end', 'end', 'light'],
        ['carplay-flow-dashboard', 'dashboard', 'light'],
        // A trip under way with no maneuver (a restored trip finding its place, rerouting, off its
        // route with a proposal): the reason in place of the maneuver, the vehicle still followed.
        ['carplay-flow-trip-pause-locating-light', 'trip-pause-locating', 'light'],
        ['carplay-flow-trip-pause-locating-dark', 'trip-pause-locating', 'dark'],
        ['carplay-flow-trip-pause-rerouting-light', 'trip-pause-rerouting', 'light'],
        ['carplay-flow-trip-pause-rerouting-dark', 'trip-pause-rerouting', 'dark'],
        ['carplay-flow-trip-pause-off-route-light', 'trip-pause-off-route', 'light'],
        ['carplay-flow-trip-pause-off-route-dark', 'trip-pause-off-route', 'dark'],
        ['carplay-flow-trip-pause-locating-narrow', 'trip-pause-locating-narrow', 'light'],
        // Free drive (no destination): the guidance vehicle marker and driving camera on the idle
        // map, fed synthetic fixes through the map's real free-drive path.
        ['carplay-free-drive-open-light', 'free-drive-open', 'light'],
        ['carplay-free-drive-open-dark', 'free-drive-open', 'dark'],
        ['carplay-free-drive-straight-light', 'free-drive-straight', 'light'],
        ['carplay-free-drive-straight-dark', 'free-drive-straight', 'dark'],
        ['carplay-free-drive-turn-light', 'free-drive-turn', 'light'],
        ['carplay-free-drive-turn-dark', 'free-drive-turn', 'dark'],
        ['carplay-free-drive-stopped', 'free-drive-stopped', 'light'],
        ['carplay-free-drive-panned', 'free-drive-panned', 'light'],
        ['carplay-free-drive-recenter', 'free-drive-recenter', 'light'],
        ['carplay-free-drive-north-up', 'free-drive-north-up', 'light'],
        ['carplay-free-drive-no-fix', 'free-drive-no-fix', 'light'],
        ['carplay-free-drive-go', 'free-drive-go', 'light'],
        ['carplay-free-drive-end', 'free-drive-end', 'dark'],
        ['carplay-free-drive-dashboard', 'free-drive-dashboard', 'light'],
        ['carplay-free-drive-end-without-heading', 'free-drive-end-without-heading', 'light'],
      ]) {
        await captureCarPlayScenario(name, scenario, appearance);
      }
      // A 60 s simulated drive at 1 Hz; the harness prints render-loop timings. Recorded, not
      // gated: simulator timings vary by Mac and load.
      const pacingOutput = await captureCarPlayScenario(
        'carplay-frame-pacing',
        'frame-pacing',
        'light',
        240_000,
      );
      const pacingLine = (await readFile(pacingOutput, 'utf8'))
        .split('\n')
        .find((line) => line.startsWith('NAVOSS_CARPLAY_FRAME_PACING '));
      if (pacingLine === undefined) throw new Error('Frame pacing drive printed no measurement.');
      const pacing = pacingLine.slice('NAVOSS_CARPLAY_FRAME_PACING '.length);
      await writeFile(join(temporaryArtifacts, 'carplay-frame-pacing.json'), `${pacing}\n`);
      console.log(`CarPlay frame pacing (simulator): ${pacing}`);
    });
  }

  if (carPlayFollowups) {
    await phase('carplay-followups', async () => {
      if (!reuseBuild) await installSimulatorApp();
      await setLocationPrivacy('grant');
      startService('api', 'corepack', ['pnpm', '--filter', '@navoss/api', 'dev'], rootDirectory, {
        PORT: '3001',
      });
      await waitForUrl('http://127.0.0.1:3001/health');
      await runCarPlayFollowups();
    });
  }

  await phase('pixel-validation', async () => {
    const { readdir } = await import('node:fs/promises');
    const screenshotNames = await readdir(screenshotsDirectory);
    const paths = screenshotNames
      .filter((name) => name.endsWith('.png'))
      .map((name) => join(screenshotsDirectory, name));
    if (paths.length === 0) throw new Error('No screenshots were captured.');
    const mapFramesPath = join(pixelsDirectory, 'map-frames.json');
    await writeFile(mapFramesPath, `${JSON.stringify(carPlayMapFrames, null, 2)}\n`);
    const result = await run(
      'swift',
      [
        join(scriptDirectory, 'analyze-navigation-png.swift'),
        '--map-frames',
        mapFramesPath,
        ...paths,
      ],
      {
        logPath: join(logsDirectory, 'pixel-validation.log'),
        // Every screenshot of the run is analyzed at once; on a loaded runner that grows
        // past two minutes (dec25 run timed out here at 30 s for one screenshot alone).
        timeoutMs: 300_000,
      },
    );
    const metrics = JSON.parse(result.stdout);
    await writeFile(join(pixelsDirectory, 'metrics.json'), `${JSON.stringify(metrics, null, 2)}\n`);
    for (const metric of metrics) {
      if (
        metric.nonBackgroundRatio < 0.01 ||
        metric.quantizedColorCount < 32 ||
        metric.luminanceVariance < 20 ||
        metric.dominantRatio > 0.99
      ) {
        throw new Error(`Screenshot appears blank or stale: ${basename(metric.path)}`);
      }
      const recognizedText = metric.recognizedText.join(' ').toLowerCase();
      if (
        recognizedText.includes('development build') ||
        recognizedText.includes('development servers')
      ) {
        throw new Error(`Development launcher obscures screenshot: ${basename(metric.path)}`);
      }
      if (recognizedText.includes('allow') && recognizedText.includes('location')) {
        throw new Error(`Permission dialog obscures screenshot: ${basename(metric.path)}`);
      }
      if (
        recognizedText.includes('would like to send') &&
        recognizedText.includes('notifications')
      ) {
        throw new Error(`Notification dialog obscures screenshot: ${basename(metric.path)}`);
      }
    }
    const hashes = await Promise.all(
      paths.map(async (path) => [basename(path), await sha256(path)]),
    );
    if (new Set(hashes.map(([, hash]) => hash)).size !== hashes.length) {
      throw new Error('Two screenshot checkpoints are byte-identical.');
    }
    const metricsByName = new Map(metrics.map((metric) => [basename(metric.path), metric]));
    const guidanceRouteMetrics = [
      metricsByName.get('carplay-progress-05.png'),
      metricsByName.get('carplay-guidance-position-fallback.png'),
      metricsByName.get('carplay-progress-60.png'),
      metricsByName.get('carplay-overview.png'),
      metricsByName.get('carplay-guidance-maneuver.png'),
      metricsByName.get('carplay-guidance-night.png'),
      metricsByName.get('carplay-guidance-far-stopped.png'),
      metricsByName.get('carplay-guidance-far-moving.png'),
      metricsByName.get('carplay-guidance-narrow.png'),
      metricsByName.get('carplay-flow-guidance-lanes-then.png'),
      metricsByName.get('carplay-flow-guidance-roundabout.png'),
      metricsByName.get('carplay-flow-dashboard.png'),
      metricsByName.get('carplay-real-calgary-exit.png'),
      metricsByName.get('carplay-real-calgary-exit-night.png'),
      metricsByName.get('carplay-real-vancouver-exit.png'),
      metricsByName.get('carplay-real-vancouver-lanes-night.png'),
      metricsByName.get('carplay-offline-guidance-light.png'),
      metricsByName.get('carplay-offline-guidance-dark.png'),
      metricsByName.get('carplay-free-drive-go.png'),
    ].filter((metric) => metric !== undefined);
    // The tilted guidance camera draws the route ahead foreshortened and part of it sits under
    // the card, so a present route covers less of the frame than the old flat camera's did.
    if (guidanceRouteMetrics.some((metric) => metric.routeBlueRatio < 0.0007)) {
      throw new Error('A CarPlay guidance scenario does not contain enough route-blue pixels.');
    }
    // A paused trip shows its reason where the maneuver card sits, and no distance to a maneuver.
    for (const [name, reason, distanceAllowed] of [
      ['carplay-flow-trip-pause-locating-light.png', 'finding your place', false],
      ['carplay-flow-trip-pause-locating-dark.png', 'finding your place', false],
      ['carplay-flow-trip-pause-locating-narrow.png', 'finding your place', false],
      ['carplay-flow-trip-pause-rerouting-light.png', 'finding a new route', false],
      ['carplay-flow-trip-pause-rerouting-dark.png', 'finding a new route', false],
      // The proposal's own subtitle states a distance.
      ['carplay-flow-trip-pause-off-route-light.png', 'off route', true],
      ['carplay-flow-trip-pause-off-route-dark.png', 'off route', true],
    ]) {
      const metric = metricsByName.get(name);
      if (metric === undefined) continue;
      const text = metric.recognizedText.join(' ').toLowerCase();
      if (!text.includes(reason)) throw new Error(`${name} does not show "${reason}".`);
      if (!distanceAllowed && /\b\d+(\.\d+)?\s?(m|km)\b/.test(text)) {
        throw new Error(`${name} shows a distance while the trip has no maneuver.`);
      }
    }
    // The recorded routes' exit numbers come from the router; the turn card must show them.
    for (const [name, exitNumber] of [
      ['carplay-real-calgary-exit.png', '248'],
      ['carplay-real-vancouver-exit.png', '23b'],
    ]) {
      const metric = metricsByName.get(name);
      if (
        metric !== undefined &&
        !metric.recognizedText.join(' ').toLowerCase().includes(exitNumber)
      ) {
        throw new Error(`${name} does not show the recorded exit ${exitNumber}.`);
      }
    }
    const previewRouteMetrics = [
      metricsByName.get('carplay-preview-light.png'),
      metricsByName.get('carplay-preview-dark.png'),
      metricsByName.get('carplay-preview-resize.png'),
      metricsByName.get('carplay-flow-preview-alternatives.png'),
      metricsByName.get('carplay-offline-preview-light.png'),
      metricsByName.get('carplay-offline-preview-dark.png'),
    ].filter((metric) => metric !== undefined);
    // The preview fits the route into the third of the map the route-choice sheet leaves; the
    // correct fit draws 0.00064 (resize) to 0.0016 (alternatives) of the frame in route blue.
    if (previewRouteMetrics.some((metric) => metric.routeBlueRatio < 0.0005)) {
      throw new Error('A widened CarPlay preview does not contain enough route-blue pixels.');
    }
    if (
      previewRouteMetrics.some(
        (metric) => metric.originGreenRatio < 0.00002 || metric.destinationRedRatio < 0.00002,
      )
    ) {
      throw new Error('A widened CarPlay preview is missing an endpoint marker.');
    }
    const previewMetric = metricsByName.get('carplay-preview-light.png');
    const shortPreviewMetric = metricsByName.get('carplay-preview-short.png');
    const clearMetric = metricsByName.get('carplay-clear.png');
    // Only the static CarPlay capture list takes the short preview; --phone-only and
    // --carplay-followups do not run it.
    if (
      !phoneOnly &&
      !carPlayFollowups &&
      (shortPreviewMetric === undefined ||
        // The 600 m route fills the sheet-free third (about 0.0008 of the frame): present, and not
        // blown up past its breathing room.
        shortPreviewMetric.routeBlueRatio < 0.0004 ||
        shortPreviewMetric.routeBlueRatio > 0.002 ||
        shortPreviewMetric.originGreenRatio < 0.00002 ||
        shortPreviewMetric.destinationRedRatio < 0.00002)
    ) {
      throw new Error('Short CarPlay preview is missing or framed too tightly.');
    }
    if (
      previewMetric !== undefined &&
      clearMetric !== undefined &&
      clearMetric.routeBlueRatio > previewMetric.routeBlueRatio * 0.35
    ) {
      throw new Error('CarPlay clear scenario retained the route overlay.');
    }
    // Free drive draws the NavOSS vehicle marker (never MapLibre's own dot) low on the map, and
    // nothing at all without a live fix. Panned away, the vehicle may be anywhere or off screen.
    for (const [name, metric] of metricsByName) {
      if (!name.startsWith('carplay-free-drive-')) continue;
      if (metric.mapLibrePuckRatio > 0.00002) {
        throw new Error(`${name} draws MapLibre's user-location dot.`);
      }
      if (name === 'carplay-free-drive-no-fix.png') {
        if (metric.vehicleMarkerRatio > 0.00002) {
          throw new Error(`${name} draws a vehicle without a live fix.`);
        }
      } else if (name === 'carplay-free-drive-end-without-heading.png') {
        // No sensor bearing: the neutral marker, never the arrow (whose disc is the teal measured).
        if (metric.vehicleMarkerRatio > 0.00002) {
          throw new Error(`${name} draws a directional arrow with no heading.`);
        }
      } else if (
        name !== 'carplay-free-drive-panned.png' &&
        (metric.vehicleMarkerRatio < 0.0001 || metric.vehicleMarkerFrameY < 0.6)
      ) {
        throw new Error(
          `${name} has no vehicle marker in the lower part of the map ` +
            `(ratio ${String(metric.vehicleMarkerRatio)}, height ${String(metric.vehicleMarkerFrameY)}).`,
        );
      }
    }
    // The same map-only marker gate covers live restore/departure captures, not the simulator's
    // location-in-use badge. Presence is required once the native service has a position.
    for (const capture of carPlayProofCaptures) {
      const metric = metricsByName.get(capture.file);
      if (metric === undefined) throw new Error(`Missing CarPlay proof image: ${capture.file}`);
      if (metric.mapLibrePuckRatio > 0.00002) {
        throw new Error(`${capture.file} draws MapLibre's user-location dot inside the map.`);
      }
      if (capture.after.position && metric.vehicleMarkerRatio < 0.0001) {
        throw new Error(`${capture.file} has a native position but no NavOSS vehicle marker.`);
      }
    }
    for (const [first, second] of [
      ['carplay-preview-light.png', 'carplay-preview-dark.png'],
      ['carplay-progress-05.png', 'carplay-progress-60.png'],
      ['carplay-progress-05.png', 'carplay-overview.png'],
      ['carplay-guidance-maneuver.png', 'carplay-guidance-night.png'],
      ['carplay-offline-preview-light.png', 'carplay-offline-preview-dark.png'],
      ['carplay-free-drive-straight-light.png', 'carplay-free-drive-straight-dark.png'],
      ['carplay-free-drive-straight-light.png', 'carplay-free-drive-north-up.png'],
    ]) {
      const firstMetric = metricsByName.get(first);
      const secondMetric = metricsByName.get(second);
      if (firstMetric === undefined || secondMetric === undefined) continue;
      // Compared over the map alone: across the whole phone screenshot two rotations of a plain
      // light basemap differed in only 10 of 144 points, 2 short of the threshold.
      const changedCells = firstMetric.mapSignature.filter(
        (value, index) => Math.abs(value - secondMetric.mapSignature[index]) >= 8,
      ).length;
      if (changedCells / firstMetric.mapSignature.length < 0.08) {
        throw new Error(`Screenshots are not visually distinct: ${first} and ${second}`);
      }
    }
    // The offline style must get the hosted look. Each offline capture renders the same view as
    // a hosted one: on 2026-11-17 they differed in 0-7% of cells (newer hosted OSM data), and with
    // the restyle skipped on the offline style in 24% (guidance, mostly black phone margin) to 97%.
    for (const [offline, hosted] of [
      ['carplay-offline-preview-light.png', 'carplay-preview-light.png'],
      ['carplay-offline-preview-dark.png', 'carplay-preview-dark.png'],
      ['carplay-offline-guidance-light.png', 'carplay-real-calgary-exit.png'],
      ['carplay-offline-guidance-dark.png', 'carplay-real-calgary-exit-night.png'],
    ]) {
      const offlineMetric = metricsByName.get(offline);
      const hostedMetric = metricsByName.get(hosted);
      if (offlineMetric === undefined) continue;
      if (hostedMetric === undefined)
        throw new Error(`${offline} has no hosted capture ${hosted}.`);
      const changedCells = offlineMetric.perceptualSignature.filter(
        (value, index) => Math.abs(value - hostedMetric.perceptualSignature[index]) >= 8,
      ).length;
      if (changedCells / offlineMetric.perceptualSignature.length > 0.12) {
        throw new Error(`Offline style does not look like the hosted one: ${offline} vs ${hosted}`);
      }
    }
    await writeFile(
      join(pixelsDirectory, 'sha256.json'),
      `${JSON.stringify(Object.fromEntries(hashes), null, 2)}\n`,
    );
  });
} catch (error) {
  if (failures.length === 0) failures.push(error instanceof Error ? error.message : String(error));
} finally {
  await cleanup();
  const summary = {
    failures,
    finishedAt: new Date().toISOString(),
    mode: carPlayFollowups
      ? 'carplay-followups'
      : carPlayOnly
        ? 'carplay-only'
        : phoneOnly
          ? 'phone-only'
          : 'all',
    reuseBuild,
    passed: failures.length === 0,
    phases,
    schemaVersion: 1,
    startedAt: startedAt.toISOString(),
  };
  await writeFile(
    join(temporaryArtifacts, 'summary.json'),
    `${JSON.stringify(summary, null, 2)}\n`,
  );
  await rm(finalArtifacts, { force: true, recursive: true });
  await mkdir(dirname(finalArtifacts), { recursive: true });
  await rename(temporaryArtifacts, finalArtifacts);
  console.log(`Navigation validation artifacts: ${finalArtifacts}`);
  console.log(summary.passed ? 'NAVIGATION_VALIDATION_PASSED' : 'NAVIGATION_VALIDATION_FAILED');
}

if (failures.length > 0) process.exitCode = 1;
