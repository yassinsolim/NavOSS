import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const withNavOSSCarPlay = require('../plugins/with-navoss-carplay.cjs');
const { applyReactNativeStart, applySceneManifest, phoneSourceFiles, sourceFiles } =
  withNavOSSCarPlay;

const phoneScene = {
  UISceneClassName: 'UIWindowScene',
  UISceneConfigurationName: 'NavOSS Phone',
  UISceneDelegateClassName: 'NavOSSPhoneSceneDelegate',
};

describe('CarPlay config plugin sources', () => {
  // A Swift file under carplay/ios that the plugin does not copy never reaches the app target, so
  // its types silently vanish from CarPlay builds (or the build fails far from the cause).
  it('copies every CarPlay Swift source and nothing that does not exist', () => {
    const onDisk = readdirSync(resolve(import.meta.dirname, '..', 'carplay', 'ios'))
      .filter((name) => name.endsWith('.swift'))
      .sort();
    expect([...sourceFiles].sort()).toEqual(onDisk);
  });

  it('does not copy custom phone scene sources into builds without CarPlay', () => {
    expect(phoneSourceFiles).toEqual([]);
  });
});

// Non-CarPlay builds use Expo's supported SDK 57 scene delegate (`EXExpoAppSceneDelegate` via
// `expo-build-properties` `ios.enableSceneSupport`). CarPlay builds keep `NavOSSPhoneSceneDelegate`
// alongside the CarPlay scenes.
describe('scene manifest', () => {
  it('leaves the scene manifest to Expo when CarPlay is disabled', () => {
    expect(applySceneManifest({}, false).UIApplicationSceneManifest).toBeUndefined();
  });

  it('declares the phone, CarPlay, Dashboard and instrument cluster scenes in one manifest', () => {
    const manifest = applySceneManifest({}, true).UIApplicationSceneManifest;
    expect(manifest.UIApplicationSupportsMultipleScenes).toBe(true);
    expect(manifest.CPSupportsDashboardNavigationScene).toBe(true);
    expect(manifest.CPSupportsInstrumentClusterNavigationScene).toBe(true);
    const configurations = manifest.UISceneConfigurations;
    expect(configurations.UIWindowSceneSessionRoleApplication).toEqual([phoneScene]);
    expect(
      Object.fromEntries(
        Object.entries(configurations).map(([role, [scene]]) => [
          role,
          scene.UISceneDelegateClassName,
        ]),
      ),
    ).toEqual({
      CPTemplateApplicationDashboardSceneSessionRoleApplication:
        'NavOSSCarPlayDashboardSceneDelegate',
      CPTemplateApplicationInstrumentClusterSceneSessionRoleApplication:
        'NavOSSCarPlayInstrumentClusterSceneDelegate',
      CPTemplateApplicationSceneSessionRoleApplication: 'NavOSSCarPlaySceneDelegate',
      UIWindowSceneSessionRoleApplication: 'NavOSSPhoneSceneDelegate',
    });
  });

  it('clears the CarPlay/NavOSS scene manifest when CarPlay is turned off so Expo owns it', () => {
    const carPlay = applySceneManifest({}, true);
    expect(applySceneManifest(carPlay, false).UIApplicationSceneManifest).toBeUndefined();
  });

  it('preserves Expo own scene manifest when CarPlay is disabled', () => {
    const expoManifest = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          {
            UISceneConfigurationName: 'Default Configuration',
            UISceneDelegateClassName: 'EXExpoAppSceneDelegate',
          },
        ],
      },
    };
    expect(
      applySceneManifest({ UIApplicationSceneManifest: expoManifest }, false)
        .UIApplicationSceneManifest,
    ).toEqual(expoManifest);
  });
});

// The Expo SDK 57 AppDelegate as `expo prebuild` generated it (unchanged by any NavOSS plugin).
const templateAppDelegate = readFileSync(
  resolve(import.meta.dirname, 'fixtures', 'expo-57-app-delegate.swift'),
  'utf8',
);

// The template's React Native start, and the marker the NavOSS plugin on `main` put in its place in
// builds without CarPlay before Expo scene support (`ios/` projects generated then still have it).
const templateStart = `#if os(iOS) || os(tvOS)\n    window = UIWindow(frame: UIScreen.main.bounds)\n    factory.startReactNative(\n      withModuleName: "main",\n      in: window,\n      launchOptions: launchOptions)\n#endif\n`;
const legacyDeferredAppDelegate = templateAppDelegate.replace(
  templateStart,
  '    // NavOSSPhoneSceneDelegate starts React Native when the phone scene connects.\n',
);

// Non-CarPlay builds defer React Native startup via Expo's `ios.enableSceneSupport`. CarPlay
// builds must always keep or restore the SDK 57 template start, including after
// `expo prebuild --no-clean` switches flavours.
describe('React Native start in AppDelegate', () => {
  const expoSceneAppDelegate = templateAppDelegate
    .replace(
      'class AppDelegate: ExpoAppDelegate {',
      'class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {',
    )
    .replace(templateStart, '');

  it('leaves non-CarPlay AppDelegate handling to Expo scene support', () => {
    expect(applyReactNativeStart(templateAppDelegate, false)).toBe(templateAppDelegate);
    expect(applyReactNativeStart(expoSceneAppDelegate, false)).toBe(expoSceneAppDelegate);
  });

  it('old off -> off (legacy marker): restores the template for Expo scene support to convert', () => {
    expect(applyReactNativeStart(legacyDeferredAppDelegate, false)).toBe(templateAppDelegate);
  });

  it('old off -> on (legacy marker): restores the template byte for byte', () => {
    expect(applyReactNativeStart(legacyDeferredAppDelegate, true)).toBe(templateAppDelegate);
  });

  it('off -> on (from Expo scene support): restores the template byte for byte', () => {
    expect(applyReactNativeStart(expoSceneAppDelegate, true)).toBe(templateAppDelegate);
  });

  it('on -> on: leaves the template untouched', () => {
    expect(applyReactNativeStart(templateAppDelegate, true)).toBe(templateAppDelegate);
  });

  it('fails loudly in CarPlay mode when neither the template start nor scene state is present', () => {
    const changed = templateAppDelegate.replace('withModuleName', 'moduleName');
    expect(() => applyReactNativeStart(changed, true)).toThrow(/React Native start/);
  });
});

// The plugin's own mods and Expo's scene support (`expo-build-properties`) as `expo prebuild
// --no-clean` runs them over an existing `ios/` project: each file through its whole mod chain.
describe('prebuild without CarPlay over an earlier project', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function prebuilt(mod, modResults) {
    vi.stubEnv('NAVOSS_CARPLAY_ENABLED', undefined);
    vi.stubEnv('NAVOSS_GOOGLE_PLACES_ENABLED', undefined);
    vi.stubEnv('EXPO_PUBLIC_API_URL', 'https://navoss-api.yassin.app');
    const projectRoot = resolve(import.meta.dirname, '..');
    const config = withNavOSSCarPlay({
      _internal: { projectRoot },
      name: 'NavOSS',
      slug: 'navoss',
    });
    const result = await config.mods.ios[mod]({
      ...config,
      modRequest: {
        introspect: false,
        modName: mod,
        platform: 'ios',
        platformProjectRoot: resolve(projectRoot, 'ios'),
        projectRoot,
      },
      modResults,
    });
    return result.modResults;
  }

  const appDelegate = async (contents) =>
    (await prebuilt('appDelegate', { contents, language: 'swift', path: 'AppDelegate.swift' }))
      .contents;

  it('old off -> off: converts the legacy AppDelegate as Expo converts a fresh template', async () => {
    const fresh = await appDelegate(templateAppDelegate);
    expect(fresh).toContain('ExpoReactNativeFactoryProvider');
    expect(fresh).not.toContain('startReactNative');
    expect(await appDelegate(legacyDeferredAppDelegate)).toBe(fresh);
    // A later prebuild leaves Expo's own AppDelegate as it is.
    expect(await appDelegate(fresh)).toBe(fresh);
  });

  it("old off -> off and on -> off: Expo's scene manifest replaces a NavOSS one", async () => {
    const expoManifest = (await prebuilt('infoPlist', {})).UIApplicationSceneManifest;
    expect(
      expoManifest.UISceneConfigurations.UIWindowSceneSessionRoleApplication[0]
        .UISceneDelegateClassName,
    ).toBe('EXExpoAppSceneDelegate');
    const legacyManifest = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: { UIWindowSceneSessionRoleApplication: [phoneScene] },
    };
    for (const earlier of [
      legacyManifest,
      applySceneManifest({}, true).UIApplicationSceneManifest,
    ]) {
      const infoPlist = await prebuilt('infoPlist', { UIApplicationSceneManifest: earlier });
      expect(infoPlist.UIApplicationSceneManifest).toEqual(expoManifest);
    }
  });
});
