import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const {
  applyReactNativeStart,
  applySceneManifest,
  phoneSourceFiles,
  sourceFiles,
} = require('../plugins/with-navoss-carplay.cjs');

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

// Non-CarPlay builds defer React Native startup via Expo's `ios.enableSceneSupport`. CarPlay
// builds must always keep or restore the SDK 57 template start, including after
// `expo prebuild --no-clean` switches flavours.
describe('React Native start in AppDelegate', () => {
  const expoSceneAppDelegate = templateAppDelegate
    .replace(
      'class AppDelegate: ExpoAppDelegate {',
      'class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {',
    )
    .replace(
      `#if os(iOS) || os(tvOS)\n    window = UIWindow(frame: UIScreen.main.bounds)\n    factory.startReactNative(\n      withModuleName: "main",\n      in: window,\n      launchOptions: launchOptions)\n#endif\n`,
      '',
    );

  it('leaves non-CarPlay AppDelegate handling to Expo scene support', () => {
    expect(applyReactNativeStart(templateAppDelegate, false)).toBe(templateAppDelegate);
    expect(applyReactNativeStart(expoSceneAppDelegate, false)).toBe(expoSceneAppDelegate);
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
