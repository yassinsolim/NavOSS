const fs = require('node:fs');
const path = require('node:path');
const {
  IOSConfig,
  withAppDelegate,
  withEntitlementsPlist,
  withInfoPlist,
  withXcodeProject,
} = require('@expo/config-plugins');
const { withBuildSourceFile } = require('@expo/config-plugins/build/ios/XcodeProjectFile');
const { withBuildProperties } = require('expo-build-properties');
const sourceDirectory = path.join(__dirname, '..', 'carplay', 'ios');
const vehicleArrowSource = path.join(__dirname, '..', 'assets', 'images', 'vehicle-arrow.png');
const vehicleCarSource = path.join(__dirname, '..', 'assets', 'images', 'vehicle-car.png');
/** Sources every build needs: none now that non-CarPlay builds use Expo's own scene delegate. */
const phoneSourceFiles = [];
/** Every source under `carplay/ios`, copied together into CarPlay builds. */
const sourceFiles = [
  'NavOSSCarPlayMapViewController.swift',
  'NavOSSCarPlayManeuverSymbols.swift',
  'NavOSSCarPlayDashboardSceneDelegate.swift',
  'NavOSSCarPlayInstrumentClusterSceneDelegate.swift',
  'NavOSSCarPlaySceneDelegate.swift',
  'NavOSSCarPlayVoiceSearchCoordinator.swift',
  'NavOSSCarPlayVisualHarnessViewController.swift',
  'NavOSSNavigationIntents.swift',
  'NavOSSPhoneSceneDelegate.swift',
];

function configuredApiUrl() {
  const value = process.env.EXPO_PUBLIC_API_URL?.trim();
  if (value === undefined || value.length === 0) {
    throw new Error('EXPO_PUBLIC_API_URL is required for an iOS navigation build.');
  }
  const url = new URL(value);
  if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
    throw new Error('iOS navigation builds require an HTTPS API URL outside local development.');
  }
  return url.toString();
}

/**
 * The Google Places switch and key for the Info.plist. The key is a secret EAS variable: it is
 * present inside the EAS build job (`EAS_BUILD=true`, local builds included) but not when the EAS
 * CLI evaluates this config on the machine that starts the build. Only the build job fails closed
 * on a missing key; config evaluation elsewhere gets a keyless, Google-disabled Info.plist.
 */
function googlePlacesBuildConfiguration(environment = process.env) {
  const enabled = environment.NAVOSS_GOOGLE_PLACES_ENABLED === '1';
  if (!enabled) return { enabled: false };
  const apiKey = environment.GOOGLE_PLACES_IOS_API_KEY?.trim();
  if (apiKey !== undefined && apiKey.length > 0) return { apiKey, enabled: true };
  if (environment.EAS_BUILD === 'true' || environment.EAS_BUILD === '1') {
    throw new Error('GOOGLE_PLACES_IOS_API_KEY is required when NAVOSS_GOOGLE_PLACES_ENABLED=1.');
  }
  return { enabled: false };
}

/**
 * Declares the app's scenes in `infoPlist`. Non-CarPlay builds use Expo's supported SDK 57 scene
 * delegate (`EXExpoAppSceneDelegate` via `expo-build-properties` `ios.enableSceneSupport`);
 * CarPlay builds declare `NavOSSPhoneSceneDelegate` alongside the CarPlay template, Dashboard and
 * instrument-cluster scenes so the phone scene keeps its shipping window move and simulator visual
 * harness hook.
 */
function applySceneManifest(infoPlist, carPlayEnabled) {
  if (!carPlayEnabled) {
    const manifest = infoPlist.UIApplicationSceneManifest;
    if (manifest !== undefined) {
      const configurations = manifest.UISceneConfigurations;
      if (
        configurations?.UIWindowSceneSessionRoleApplication?.[0]?.UISceneDelegateClassName ===
        'NavOSSPhoneSceneDelegate'
      ) {
        delete infoPlist.UIApplicationSceneManifest;
      } else {
        delete manifest.CPSupportsDashboardNavigationScene;
        delete manifest.CPSupportsInstrumentClusterNavigationScene;
        delete configurations?.CPTemplateApplicationSceneSessionRoleApplication;
        delete configurations?.CPTemplateApplicationDashboardSceneSessionRoleApplication;
        delete configurations?.CPTemplateApplicationInstrumentClusterSceneSessionRoleApplication;
        manifest.UIApplicationSupportsMultipleScenes = false;
      }
    }
    return infoPlist;
  }

  const manifest = infoPlist.UIApplicationSceneManifest ?? {};
  const configurations = manifest.UISceneConfigurations ?? {};
  configurations.UIWindowSceneSessionRoleApplication = [
    {
      UISceneClassName: 'UIWindowScene',
      UISceneConfigurationName: 'NavOSS Phone',
      UISceneDelegateClassName: 'NavOSSPhoneSceneDelegate',
    },
  ];
  configurations.CPTemplateApplicationSceneSessionRoleApplication = [
    {
      UISceneClassName: 'CPTemplateApplicationScene',
      UISceneConfigurationName: 'NavOSS CarPlay',
      UISceneDelegateClassName: 'NavOSSCarPlaySceneDelegate',
    },
  ];
  configurations.CPTemplateApplicationDashboardSceneSessionRoleApplication = [
    {
      UISceneClassName: 'CPTemplateApplicationDashboardScene',
      UISceneConfigurationName: 'NavOSS CarPlay Dashboard',
      UISceneDelegateClassName: 'NavOSSCarPlayDashboardSceneDelegate',
    },
  ];
  // Instrument-cluster and HUD maps use Apple's public cluster scene (iOS 15.4+) under the same
  // `carplay-maps` entitlement. The vehicle decides whether a cluster connects.
  configurations.CPTemplateApplicationInstrumentClusterSceneSessionRoleApplication = [
    {
      UISceneClassName: 'CPTemplateApplicationInstrumentClusterScene',
      UISceneConfigurationName: 'NavOSS CarPlay Instrument Cluster',
      UISceneDelegateClassName: 'NavOSSCarPlayInstrumentClusterSceneDelegate',
    },
  ];
  manifest.CPSupportsDashboardNavigationScene = true;
  manifest.CPSupportsInstrumentClusterNavigationScene = true;
  manifest.UIApplicationSupportsMultipleScenes = true;
  manifest.UISceneConfigurations = configurations;
  infoPlist.UIApplicationSceneManifest = manifest;
  return infoPlist;
}

const TEMPLATE_APP_DELEGATE = 'class AppDelegate: ExpoAppDelegate {';
const EXPO_SCENE_APP_DELEGATE =
  'class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {';
const FACTORY_ASSIGNMENT = '    reactNativeFactory = factory';
const TEMPLATE_REACT_NATIVE_START = `#if os(iOS) || os(tvOS)
    window = UIWindow(frame: UIScreen.main.bounds)
    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: launchOptions)
#endif
`;
const LEGACY_SCENE_REACT_NATIVE_START =
  '    // NavOSSPhoneSceneDelegate starts React Native when the phone scene connects.\n';

/**
 * Gives `AppDelegate.swift` back the SDK 57 template React Native start when `expo prebuild
 * --no-clean` runs over a project an earlier prebuild deferred. A project from before Expo scene
 * support defers it behind the NavOSS marker, which neither flavour can keep: CarPlay builds need
 * the template start, and Expo's `ios.enableSceneSupport` only converts the template (it refuses
 * the marker). CarPlay builds also restore it from Expo's own deferred start; builds without
 * CarPlay leave that, and anything else, to Expo's scene support.
 */
function applyReactNativeStart(contents, carPlayEnabled) {
  const expoSceneSupport = contents.includes(EXPO_SCENE_APP_DELEGATE);
  if (contents.includes(TEMPLATE_REACT_NATIVE_START) && !expoSceneSupport) {
    return contents;
  }
  if (contents.includes(LEGACY_SCENE_REACT_NATIVE_START) && (carPlayEnabled || !expoSceneSupport)) {
    return contents.replace(LEGACY_SCENE_REACT_NATIVE_START, TEMPLATE_REACT_NATIVE_START);
  }
  if (!carPlayEnabled) return contents;
  if (expoSceneSupport) {
    return contents
      .replace(EXPO_SCENE_APP_DELEGATE, TEMPLATE_APP_DELEGATE)
      .replace(
        `${FACTORY_ASSIGNMENT}\n\n`,
        `${FACTORY_ASSIGNMENT}\n\n${TEMPLATE_REACT_NATIVE_START}`,
      );
  }
  throw new Error(
    'AppDelegate.swift does not contain the Expo SDK 57 React Native start or scene support state.',
  );
}

function withNavOSSCarPlay(config) {
  const carPlayEnabled = process.env.NAVOSS_CARPLAY_ENABLED === '1';
  const googlePlaces = googlePlacesBuildConfiguration();

  if (!carPlayEnabled) {
    // Non-CarPlay builds adopt Expo's supported SDK 57 scene lifecycle (`EXExpoAppSceneDelegate`),
    // which refuses a scene manifest or an AppDelegate start it did not write. Mods run in reverse
    // order of registration, so registered first it runs after this plugin's Info.plist and
    // AppDelegate mods: across `--no-clean` switches `applySceneManifest` has cleared any prior
    // CarPlay/NavOSSPhoneSceneDelegate manifest and `applyReactNativeStart` has put back the
    // template start before Expo's scene support checks them.
    config = withBuildProperties(config, { ios: { enableSceneSupport: true } });
  }

  config = withInfoPlist(config, (modConfig) => {
    modConfig.modResults.NavOSSAPIURL = configuredApiUrl();
    if (googlePlaces.enabled) {
      modConfig.modResults.NavOSSGooglePlacesEnabled = true;
      modConfig.modResults.NavOSSGooglePlacesAPIKey = googlePlaces.apiKey;
    } else {
      delete modConfig.modResults.NavOSSGooglePlacesEnabled;
      delete modConfig.modResults.NavOSSGooglePlacesAPIKey;
    }
    const backgroundModes = new Set([
      ...(modConfig.modResults.UIBackgroundModes ?? []),
      'location',
    ]);
    if (carPlayEnabled) {
      modConfig.modResults.NSMicrophoneUsageDescription =
        'NavOSS uses your microphone only when you press the CarPlay voice search button. Audio is recognized on this device and is not retained.';
      modConfig.modResults.NSSpeechRecognitionUsageDescription =
        'NavOSS recognizes a CarPlay destination on this device only after you press the voice search button. Audio and transcripts are not retained.';
      backgroundModes.add('audio');
    } else {
      delete modConfig.modResults.NSMicrophoneUsageDescription;
      delete modConfig.modResults.NSSpeechRecognitionUsageDescription;
      backgroundModes.delete('audio');
    }
    modConfig.modResults.UIBackgroundModes = [...backgroundModes];

    applySceneManifest(modConfig.modResults, carPlayEnabled);
    return modConfig;
  });

  config = withEntitlementsPlist(config, (modConfig) => {
    if (carPlayEnabled && process.env.NAVOSS_CARPLAY_ENTITLEMENT_ENABLED === '1') {
      modConfig.modResults['com.apple.developer.carplay-maps'] = true;
    } else {
      delete modConfig.modResults['com.apple.developer.carplay-maps'];
    }
    return modConfig;
  });

  config = withAppDelegate(config, (modConfig) => {
    modConfig.modResults.contents = applyReactNativeStart(
      modConfig.modResults.contents,
      carPlayEnabled,
    );
    return modConfig;
  });

  if (!carPlayEnabled) {
    return config;
  }

  for (const filePath of sourceFiles) {
    config = withBuildSourceFile(config, {
      contents: fs.readFileSync(path.join(sourceDirectory, filePath), 'utf8'),
      filePath,
      overwrite: true,
    });
  }

  config = withXcodeProject(config, (modConfig) => {
    // `getProjectName` infers the name by probing for an AppDelegate, which does not exist yet
    // during `expo prebuild --clean`. The mod request already carries the name, so use it and keep
    // the probe only as a fallback for older mod shapes.
    const projectName =
      modConfig.modRequest.projectName ??
      IOSConfig.XcodeUtils.getProjectName(modConfig.modRequest.platformProjectRoot);
    IOSConfig.XcodeUtils.addFramework({
      project: modConfig.modResults,
      projectName,
      framework: 'Speech.framework',
    });
    const resourceDirectory = path.join(modConfig.modRequest.platformProjectRoot, 'Resources');
    const resourcePath = path.join(resourceDirectory, 'vehicle-arrow.png');
    const carResourcePath = path.join(resourceDirectory, 'vehicle-car.png');
    fs.mkdirSync(resourceDirectory, { recursive: true });
    fs.copyFileSync(vehicleArrowSource, resourcePath);
    fs.copyFileSync(vehicleCarSource, carResourcePath);
    IOSConfig.XcodeUtils.ensureGroupRecursively(modConfig.modResults, 'Resources');
    if (!modConfig.modResults.hasFile('Resources/vehicle-arrow.png')) {
      IOSConfig.XcodeUtils.addResourceFileToGroup({
        filepath: 'Resources/vehicle-arrow.png',
        groupName: 'Resources',
        isBuildFile: true,
        project: modConfig.modResults,
        verbose: true,
      });
    }
    if (!modConfig.modResults.hasFile('Resources/vehicle-car.png')) {
      IOSConfig.XcodeUtils.addResourceFileToGroup({
        filepath: 'Resources/vehicle-car.png',
        groupName: 'Resources',
        isBuildFile: true,
        project: modConfig.modResults,
        verbose: true,
      });
    }
    return modConfig;
  });

  return config;
}

module.exports = withNavOSSCarPlay;
module.exports.applyReactNativeStart = applyReactNativeStart;
module.exports.applySceneManifest = applySceneManifest;
module.exports.googlePlacesBuildConfiguration = googlePlacesBuildConfiguration;
module.exports.phoneSourceFiles = phoneSourceFiles;
module.exports.sourceFiles = sourceFiles;
