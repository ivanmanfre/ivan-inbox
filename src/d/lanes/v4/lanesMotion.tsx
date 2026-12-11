/* Re-export shared Motion Studio so Lanes stays 100% compatible and synced with Sales & Content. */
export {
  DEFAULT_MOTION_PREFS,
  MotionStudio,
  SpringNumber,
  useMotionStudio as useLanesMotion,
  writeMotionPrefs as writeLanesMotionPrefs,
  type MotionPreset as LanesMotionPreset,
  type MotionStudioEngine as LanesMotionEngine,
  type MotionStudioPrefs as LanesMotionPrefs,
  type SpringFeel,
} from '../../../ds/motionStudio'
