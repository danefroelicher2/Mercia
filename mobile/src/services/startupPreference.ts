import AsyncStorage from '@react-native-async-storage/async-storage';
import type { DrawerSection } from '../context/DrawerContext';

// Settings > Default startup: which side-drawer item (Routine, Gym or Streaks)
// the app opens straight into. Unset (null) means the normal Home start.
// Kept on the device so it's read instantly at launch, before any network.

const KEY = 'mercia_default_startup';
const VALID: DrawerSection[] = ['routine', 'gym', 'streaks'];

export type StartupChoice = DrawerSection | null;

export async function getDefaultStartup(): Promise<StartupChoice> {
  try {
    const value = await AsyncStorage.getItem(KEY);
    return VALID.includes(value as DrawerSection) ? (value as DrawerSection) : null;
  } catch {
    return null;
  }
}

export async function setDefaultStartup(choice: StartupChoice): Promise<void> {
  if (choice) await AsyncStorage.setItem(KEY, choice);
  else await AsyncStorage.removeItem(KEY);
}
