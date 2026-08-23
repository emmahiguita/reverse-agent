import fs from 'node:fs/promises';
import path from 'node:path';

export type ProjectKind = 'android' | 'flutter' | 'node' | 'rust' | 'python' | 'gradle' | 'unknown';
export type ExecutionPlatform = 'win32' | 'posix';

export interface CommandSpec {
  label: string;
  command: string;
}

export interface ProjectProfile {
  kind: ProjectKind;
  root: string;
  languages: string[];
  buildSystem?: string;
  packageManager?: string;
  modules: string[];
  applicationId?: string;
  minSdk?: number;
  targetSdk?: number;
  hasGradleWrapper: boolean;
  hasAndroidManifest: boolean;
  hasTests: boolean;
  commands: {
    build?: CommandSpec;
    test?: CommandSpec;
    lint?: CommandSpec;
  };
  detectedFiles: string[];
}

export class ProjectDetector {
  constructor(private readonly root: string, private readonly executionPlatform: ExecutionPlatform = process.platform === 'win32' ? 'win32' : 'posix') {}

  async detect(): Promise<ProjectProfile> {
    const detectedFiles: string[] = [];
    const exists = async (relative: string): Promise<boolean> => {
      const ok = await fs.access(path.join(this.root, relative)).then(() => true).catch(() => false);
      if (ok) detectedFiles.push(relative.replaceAll(path.sep, '/'));
      return ok;
    };

    const hasGradlew = await exists('gradlew');
    const hasGradlewBat = await exists('gradlew.bat');
    const hasGradleWrapper = hasGradlew || hasGradlewBat;
    const hasSettingsKts = await exists('settings.gradle.kts');
    const hasSettings = hasSettingsKts || await exists('settings.gradle');
    const hasBuildKts = await exists('build.gradle.kts');
    const hasBuildGradle = hasBuildKts || await exists('build.gradle');
    const hasPubspec = await exists('pubspec.yaml');
    const hasPackageJson = await exists('package.json');
    const hasCargo = await exists('Cargo.toml');
    const hasPyproject = await exists('pyproject.toml');
    const hasRequirements = await exists('requirements.txt');

    const manifests = await findFiles(this.root, 'AndroidManifest.xml', 5, 30, ['.git', '.gradle', 'build', 'node_modules', '.agentbridge']);
    const hasAndroidManifest = manifests.length > 0;
    detectedFiles.push(...manifests.map((file) => path.relative(this.root, file).replaceAll(path.sep, '/')));

    if (hasPubspec) return await this.flutterProfile({ detectedFiles, hasAndroidManifest, hasGradleWrapper });
    if (hasAndroidManifest && (hasSettings || hasBuildGradle || hasGradleWrapper)) {
      return await this.androidProfile({ detectedFiles, hasAndroidManifest, hasGradleWrapper, hasSettingsKts });
    }
    if (hasCargo) return await this.rustProfile(detectedFiles);
    if (hasPackageJson) return await this.nodeProfile(detectedFiles);
    if (hasPyproject || hasRequirements) return await this.pythonProfile(detectedFiles);
    if (hasSettings || hasBuildGradle || hasGradleWrapper) {
      const gradle = this.gradleExecutable(hasGradlewBat);
      return {
        kind: 'gradle', root: this.root, languages: [], buildSystem: 'Gradle', modules: await this.readGradleModules(hasSettingsKts),
        hasGradleWrapper, hasAndroidManifest, hasTests: true,
        commands: {
          build: { label: 'Gradle', command: `${gradle} build` },
          test: { label: 'Gradle', command: `${gradle} test` }
        },
        detectedFiles: unique(detectedFiles)
      };
    }

    return {
      kind: 'unknown', root: this.root, languages: [], modules: [], hasGradleWrapper: false,
      hasAndroidManifest: false, hasTests: false, commands: {}, detectedFiles: unique(detectedFiles)
    };
  }

  private async androidProfile(input: { detectedFiles: string[]; hasAndroidManifest: boolean; hasGradleWrapper: boolean; hasSettingsKts: boolean }): Promise<ProjectProfile> {
    const modules = await this.readGradleModules(input.hasSettingsKts);
    const appBuild = await firstExisting(this.root, [
      'app/build.gradle.kts', 'app/build.gradle',
      ...modules.flatMap((module) => [`${module}/build.gradle.kts`, `${module}/build.gradle`])
    ]);
    let applicationId: string | undefined;
    let minSdk: number | undefined;
    let targetSdk: number | undefined;
    if (appBuild) {
      const text = await fs.readFile(appBuild, 'utf8').catch(() => '');
      applicationId = matchString(text, /\bapplicationId\s*(?:=\s*)?["']([^"']+)["']/);
      minSdk = matchNumber(text, /\bminSdk(?:Version)?\s*(?:=\s*)?(\d+)/);
      targetSdk = matchNumber(text, /\btargetSdk(?:Version)?\s*(?:=\s*)?(\d+)/);
    }
    if (!applicationId) applicationId = await this.manifestPackage();
    const gradle = this.gradleExecutable(await fileExists(path.join(this.root, 'gradlew.bat')));
    const testDirs = await Promise.all(['app/src/test', 'app/src/androidTest', 'src/test'].map((p) => fileExists(path.join(this.root, p))));
    return {
      kind: 'android', root: this.root, languages: ['Kotlin', 'Java', 'XML'], buildSystem: 'Gradle', modules,
      ...(applicationId ? { applicationId } : {}),
      ...(minSdk !== undefined ? { minSdk } : {}),
      ...(targetSdk !== undefined ? { targetSdk } : {}),
      hasGradleWrapper: input.hasGradleWrapper,
      hasAndroidManifest: true, hasTests: testDirs.some(Boolean),
      commands: {
        build: { label: 'Android/Gradle', command: `${gradle} assembleDebug` },
        test: { label: 'Android/Gradle', command: `${gradle} test` },
        lint: { label: 'Android Lint', command: `${gradle} lint` }
      },
      detectedFiles: unique(input.detectedFiles.concat(appBuild ? [path.relative(this.root, appBuild).replaceAll(path.sep, '/')] : []))
    };
  }

  private async flutterProfile(input: { detectedFiles: string[]; hasAndroidManifest: boolean; hasGradleWrapper: boolean }): Promise<ProjectProfile> {
    const hasTestDir = await fileExists(path.join(this.root, 'test'));
    const hasAndroid = await fileExists(path.join(this.root, 'android'));
    let applicationId: string | undefined;
    if (hasAndroid) {
      const androidBuild = await firstExisting(this.root, ['android/app/build.gradle.kts', 'android/app/build.gradle']);
      if (androidBuild) {
        const text = await fs.readFile(androidBuild, 'utf8').catch(() => '');
        applicationId = matchString(text, /\bapplicationId\s*(?:=\s*)?["']([^"']+)["']/);
      }
      if (!applicationId) applicationId = await this.manifestPackage();
    }
    return {
      kind: 'flutter', root: this.root, languages: ['Dart', ...(hasAndroid ? ['Kotlin', 'Java'] : [])],
      buildSystem: 'Flutter', packageManager: 'pub', modules: [], hasGradleWrapper: input.hasGradleWrapper,
      ...(applicationId ? { applicationId } : {}),
      hasAndroidManifest: input.hasAndroidManifest, hasTests: hasTestDir,
      commands: {
        build: { label: 'Flutter', command: 'flutter build apk --debug' },
        test: { label: 'Flutter', command: hasTestDir ? 'flutter test' : 'flutter analyze' },
        lint: { label: 'Flutter Analyze', command: 'flutter analyze' }
      },
      detectedFiles: unique(input.detectedFiles)
    };
  }

  private async nodeProfile(detectedFiles: string[]): Promise<ProjectProfile> {
    const raw = JSON.parse(await fs.readFile(path.join(this.root, 'package.json'), 'utf8')) as { scripts?: Record<string, string>; packageManager?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const scripts = raw.scripts ?? {};
    const deps = { ...(raw.dependencies ?? {}), ...(raw.devDependencies ?? {}) };
    const packageManager = raw.packageManager?.split('@')[0] ?? (await fileExists(path.join(this.root, 'pnpm-lock.yaml')) ? 'pnpm' : await fileExists(path.join(this.root, 'yarn.lock')) ? 'yarn' : 'npm');
    const run = (script: string) => packageManager === 'npm' ? `npm run ${script}` : `${packageManager} ${script}`;
    const test = scripts.test ? (packageManager === 'npm' ? 'npm test' : `${packageManager} test`) : scripts.typecheck ? run('typecheck') : undefined;
    const build = scripts.build ? run('build') : scripts.typecheck ? run('typecheck') : undefined;
    const lint = scripts.lint ? run('lint') : undefined;
    return {
      kind: 'node', root: this.root, languages: inferNodeLanguages(deps), buildSystem: 'Node', packageManager,
      modules: [], hasGradleWrapper: false, hasAndroidManifest: false, hasTests: Boolean(scripts.test),
      commands: {
        ...(build ? { build: { label: `${packageManager} build`, command: build } } : {}),
        ...(test ? { test: { label: `${packageManager} test`, command: test } } : {}),
        ...(lint ? { lint: { label: `${packageManager} lint`, command: lint } } : {})
      },
      detectedFiles: unique(detectedFiles)
    };
  }

  private async rustProfile(detectedFiles: string[]): Promise<ProjectProfile> {
    return {
      kind: 'rust', root: this.root, languages: ['Rust'], buildSystem: 'Cargo', packageManager: 'cargo', modules: [],
      hasGradleWrapper: false, hasAndroidManifest: false, hasTests: true,
      commands: {
        build: { label: 'Cargo', command: 'cargo build' },
        test: { label: 'Cargo', command: 'cargo test' },
        lint: { label: 'Clippy', command: 'cargo clippy --all-targets --all-features -- -D warnings' }
      },
      detectedFiles: unique(detectedFiles)
    };
  }

  private async pythonProfile(detectedFiles: string[]): Promise<ProjectProfile> {
    const hasPytest = await this.detectPytest();
    return {
      kind: 'python', root: this.root, languages: ['Python'], buildSystem: 'Python', packageManager: 'pip', modules: [],
      hasGradleWrapper: false, hasAndroidManifest: false, hasTests: hasPytest,
      commands: {
        build: { label: 'Python compileall', command: 'python -m compileall .' },
        test: { label: hasPytest ? 'pytest' : 'Python compileall', command: hasPytest ? 'python -m pytest' : 'python -m compileall .' }
      },
      detectedFiles: unique(detectedFiles)
    };
  }

  private gradleExecutable(hasBat: boolean): string {
    if (this.executionPlatform === 'posix') return './gradlew';
    return hasBat ? 'gradlew.bat' : 'gradlew';
  }

  private async readGradleModules(settingsKts: boolean): Promise<string[]> {
    const file = path.join(this.root, settingsKts ? 'settings.gradle.kts' : 'settings.gradle');
    const text = await fs.readFile(file, 'utf8').catch(() => '');
    const modules = new Set<string>();
    for (const match of text.matchAll(/include\s*\(([^)]*)\)|include\s+([^\n]+)/g)) {
      const body = match[1] ?? match[2] ?? '';
      for (const token of body.matchAll(/["'](:[^"']+)["']/g)) {
        const normalized = token[1]!.replace(/^:/, '').replaceAll(':', '/');
        if (normalized) modules.add(normalized);
      }
    }
    if (modules.size === 0 && await fileExists(path.join(this.root, 'app'))) modules.add('app');
    return [...modules];
  }

  private async manifestPackage(): Promise<string | undefined> {
    const manifests = await findFiles(this.root, 'AndroidManifest.xml', 5, 10, ['.git', '.gradle', 'build', 'node_modules', '.agentbridge']);
    for (const manifest of manifests) {
      const text = await fs.readFile(manifest, 'utf8').catch(() => '');
      const pkg = matchString(text, /<manifest[^>]*\bpackage=["']([^"']+)["']/);
      if (pkg) return pkg;
    }
    return undefined;
  }

  private async detectPytest(): Promise<boolean> {
    const pyproject = await fs.readFile(path.join(this.root, 'pyproject.toml'), 'utf8').catch(() => '');
    if (/pytest/i.test(pyproject)) return true;
    return await fileExists(path.join(this.root, 'tests'));
  }
}

async function findFiles(root: string, filename: string, maxDepth: number, maxResults: number, ignored: string[]): Promise<string[]> {
  const output: string[] = [];
  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > maxDepth || output.length >= maxResults) return;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (output.length >= maxResults) break;
      if (entry.isDirectory() && ignored.includes(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isFile() && entry.name === filename) output.push(full);
      else if (entry.isDirectory()) await walk(full, depth + 1);
    }
  }
  await walk(root, 0);
  return output;
}

async function firstExisting(root: string, candidates: string[]): Promise<string | undefined> {
  for (const candidate of candidates) {
    const full = path.join(root, candidate);
    if (await fileExists(full)) return full;
  }
  return undefined;
}

async function fileExists(file: string): Promise<boolean> {
  return fs.access(file).then(() => true).catch(() => false);
}

function matchString(text: string, regex: RegExp): string | undefined {
  return text.match(regex)?.[1];
}

function matchNumber(text: string, regex: RegExp): number | undefined {
  const value = text.match(regex)?.[1];
  return value ? Number(value) : undefined;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function inferNodeLanguages(deps: Record<string, string>): string[] {
  const languages = ['JavaScript'];
  if ('typescript' in deps || '@types/node' in deps) languages.unshift('TypeScript');
  if ('react' in deps) languages.push('JSX/TSX');
  return unique(languages);
}
