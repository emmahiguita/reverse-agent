import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { Tool } from '../../domain/interfaces.js';
import { ErrorClassifier } from '../project/error-classifier.js';
import { ProjectDetector } from '../project/project-detector.js';
import { ProcessRunner } from './process-runner.js';
import { Workspace } from './workspace.js';

abstract class AdbToolBase {
  protected readonly classifier = new ErrorClassifier();
  constructor(protected readonly workspace: Workspace, protected readonly runner: ProcessRunner) {}
  protected async adb(args: string[], timeoutMs = 60_000) {
    const result = await this.runner.run('adb', args, { cwd: this.workspace.root, timeoutMs });
    if (result.timedOut) throw new Error('adb command timed out');
    return result;
  }
}

export class AdbDevicesTool extends AdbToolBase implements Tool {
  readonly name = 'adb_devices';
  readonly description = 'List Android devices/emulators visible to adb. args: {}';
  async execute(): Promise<unknown> {
    const result = await this.adb(['devices', '-l'], 30_000);
    if (result.exitCode !== 0) throw new Error(result.stderr || 'adb devices failed');
    const devices = result.stdout.split(/\r?\n/).slice(1).map((line) => line.trim()).filter(Boolean).map((line) => {
      const [serial = '', state = '', ...details] = line.split(/\s+/);
      return { serial, state, details: details.join(' ') };
    });
    return { devices };
  }
}

export class AdbInstallTool extends AdbToolBase implements Tool {
  readonly name = 'adb_install';
  readonly description = 'Install an APK from the workspace using adb install -r. If apkPath is omitted, finds newest debug APK. args: {apkPath?, serial?, timeoutMs?}';
  async execute(raw: Record<string, unknown>): Promise<unknown> {
    const args = z.object({ apkPath: z.string().optional(), serial: z.string().max(200).optional(), timeoutMs: z.number().int().positive().max(600_000).default(180_000) }).parse(raw);
    const apk = args.apkPath ? await this.workspace.resolveExisting(args.apkPath) : await findNewestApk(this.workspace.root);
    if (!apk) throw new Error('No APK found. Run build_project/verify_project first or provide apkPath.');
    const adbArgs = [...serialArgs(args.serial), 'install', '-r', apk];
    const result = await this.adb(adbArgs, args.timeoutMs);
    if (result.exitCode !== 0 || !/Success/i.test(result.stdout)) throw new Error(result.stderr || result.stdout || 'adb install failed');
    return { installed: true, apkPath: this.workspace.relative(apk), serial: args.serial, output: result.stdout };
  }
}

export class AdbLaunchTool extends AdbToolBase implements Tool {
  readonly name = 'adb_launch';
  readonly description = 'Launch Android app on a connected device. Uses explicit component when activity is supplied, otherwise launcher intent via monkey. args: {packageName?, activity?, serial?}';
  async execute(raw: Record<string, unknown>): Promise<unknown> {
    const args = z.object({ packageName: z.string().max(300).optional(), activity: z.string().max(500).optional(), serial: z.string().max(200).optional() }).parse(raw);
    const profile = await new ProjectDetector(this.workspace.root).detect();
    const packageName = args.packageName ?? profile.applicationId;
    if (!packageName) throw new Error('Unable to determine Android package/applicationId; provide packageName.');
    const adbArgs = args.activity
      ? [...serialArgs(args.serial), 'shell', 'am', 'start', '-W', '-n', `${packageName}/${args.activity}`]
      : [...serialArgs(args.serial), 'shell', 'monkey', '-p', packageName, '-c', 'android.intent.category.LAUNCHER', '1'];
    const result = await this.adb(adbArgs, 60_000);
    if (result.exitCode !== 0) throw new Error(result.stderr || result.stdout || 'adb launch failed');
    return { launched: true, packageName, activity: args.activity, output: result.stdout };
  }
}

export class AdbLogcatTool extends AdbToolBase implements Tool {
  readonly name = 'adb_logcat';
  readonly description = 'Dump recent Android logcat and classify crashes/exceptions. args: {serial?, lines?, filterSpecs?}';
  async execute(raw: Record<string, unknown>): Promise<unknown> {
    const args = z.object({ serial: z.string().max(200).optional(), lines: z.number().int().min(50).max(5000).default(800), filterSpecs: z.array(z.string().max(100)).max(20).default([]) }).parse(raw);
    const adbArgs = [...serialArgs(args.serial), 'logcat', '-d', '-t', String(args.lines), ...args.filterSpecs];
    const result = await this.adb(adbArgs, 60_000);
    if (result.exitCode !== 0) throw new Error(result.stderr || 'adb logcat failed');
    const classification = this.classifier.classify({ stdout: result.stdout, exitCode: 0 });
    const crashLines = result.stdout.split(/\r?\n/).filter((line) => /FATAL EXCEPTION|AndroidRuntime|Caused by:|ANR in /i.test(line)).slice(-120);
    return { crashDetected: classification.errors.some((error) => error.category === 'android_runtime') || crashLines.length > 0, classification, crashExcerpt: crashLines.join('\n'), output: result.stdout };
  }
}

export class AdbClearLogcatTool extends AdbToolBase implements Tool {
  readonly name = 'adb_clear_logcat';
  readonly description = 'Clear Android logcat buffer before a runtime validation. args: {serial?}';
  async execute(raw: Record<string, unknown>): Promise<unknown> {
    const args = z.object({ serial: z.string().max(200).optional() }).parse(raw);
    const result = await this.adb([...serialArgs(args.serial), 'logcat', '-c'], 30_000);
    if (result.exitCode !== 0) throw new Error(result.stderr || 'adb logcat -c failed');
    return { cleared: true };
  }
}

export class AdbScreenshotTool extends AdbToolBase implements Tool {
  readonly name = 'adb_screenshot';
  readonly description = 'Capture a device screenshot into the workspace for later inspection. args: {path?, serial?}';
  async execute(raw: Record<string, unknown>): Promise<unknown> {
    const args = z.object({ path: z.string().default('.agent-output/device-screenshot.png'), serial: z.string().max(200).optional() }).parse(raw);
    const target = await this.workspace.resolveForWrite(args.path);
    await fs.mkdir(path.dirname(target), { recursive: true });
    // ProcessRunner is UTF-8 oriented, so use adb pull through a temporary remote file for binary correctness.
    const remote = `/sdcard/agentbridge-${Date.now()}.png`;
    const capture = await this.adb([...serialArgs(args.serial), 'shell', 'screencap', '-p', remote], 60_000);
    if (capture.exitCode !== 0) throw new Error(capture.stderr || 'device screenshot capture failed');
    const pull = await this.adb([...serialArgs(args.serial), 'pull', remote, target], 60_000);
    await this.adb([...serialArgs(args.serial), 'shell', 'rm', remote], 30_000).catch(() => undefined);
    if (pull.exitCode !== 0) throw new Error(pull.stderr || 'adb pull screenshot failed');
    return { path: args.path, captured: true };
  }
}

export class AndroidDeviceCheckTool extends AdbToolBase implements Tool {
  readonly name = 'android_device_check';
  readonly description = 'End-to-end Android smoke validation: choose device, install newest APK, clear logcat, launch app, wait, then detect runtime crash. args: {packageName?, activity?, serial?, waitMs?, apkPath?}';
  async execute(raw: Record<string, unknown>): Promise<unknown> {
    const args = z.object({ packageName: z.string().max(300).optional(), activity: z.string().max(500).optional(), serial: z.string().max(200).optional(), waitMs: z.number().int().min(500).max(30_000).default(3000), apkPath: z.string().optional() }).parse(raw);
    const devicesResult = await this.adb(['devices'], 30_000);
    const online = devicesResult.stdout.split(/\r?\n/).slice(1).map((line) => line.trim()).filter((line) => /\tdevice$/.test(line)).map((line) => line.split(/\s+/)[0]!);
    const serial = args.serial ?? online[0];
    if (!serial) throw new Error('No online adb device/emulator found.');

    const apk = args.apkPath ? await this.workspace.resolveExisting(args.apkPath) : await findNewestApk(this.workspace.root);
    if (!apk) throw new Error('No APK found for device check.');
    const install = await this.adb([...serialArgs(serial), 'install', '-r', apk], 180_000);
    if (install.exitCode !== 0 || !/Success/i.test(install.stdout)) throw new Error(install.stderr || install.stdout || 'APK install failed');

    await this.adb([...serialArgs(serial), 'logcat', '-c'], 30_000);
    const profile = await new ProjectDetector(this.workspace.root).detect();
    const packageName = args.packageName ?? profile.applicationId;
    if (!packageName) throw new Error('Unable to determine packageName for device check.');
    const launch = args.activity
      ? await this.adb([...serialArgs(serial), 'shell', 'am', 'start', '-W', '-n', `${packageName}/${args.activity}`], 60_000)
      : await this.adb([...serialArgs(serial), 'shell', 'monkey', '-p', packageName, '-c', 'android.intent.category.LAUNCHER', '1'], 60_000);
    if (launch.exitCode !== 0) throw new Error(launch.stderr || launch.stdout || 'App launch failed');
    await new Promise((resolve) => setTimeout(resolve, args.waitMs));
    const logs = await this.adb([...serialArgs(serial), 'logcat', '-d', '-t', '1200'], 60_000);
    const classification = this.classifier.classify({ stdout: logs.stdout, exitCode: 0 });
    const relevant = logs.stdout.split(/\r?\n/).filter((line) => line.includes(packageName) || /FATAL EXCEPTION|AndroidRuntime|Caused by:|ANR in /i.test(line)).slice(-180);
    const crashDetected = classification.errors.some((error) => error.category === 'android_runtime') || relevant.some((line) => /FATAL EXCEPTION|ANR in /i.test(line));
    return { passed: !crashDetected, serial, packageName, apkPath: this.workspace.relative(apk), install: install.stdout, launch: launch.stdout, crashDetected, classification, logExcerpt: relevant.join('\n') };
  }
}

function serialArgs(serial?: string): string[] {
  return serial ? ['-s', serial] : [];
}

async function findNewestApk(root: string): Promise<string | undefined> {
  const candidates: Array<{ file: string; mtimeMs: number }> = [];
  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 8) return;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isDirectory() && ['.git', '.gradle', 'node_modules', '.agentbridge'].includes(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full, depth + 1);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.apk')) {
        const stat = await fs.stat(full).catch(() => undefined);
        if (stat) candidates.push({ file: full, mtimeMs: stat.mtimeMs });
      }
    }
  }
  const likely = [path.join(root, 'app', 'build', 'outputs', 'apk'), path.join(root, 'build', 'app', 'outputs', 'flutter-apk')];
  for (const dir of likely) if (await fs.access(dir).then(() => true).catch(() => false)) await walk(dir, 0);
  return candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)[0]?.file;
}
