// App entry. Registers the widget save task before the router entry, so a widget can start
// SaveTaskService (Android) and run it without opening the UI. Web has no headless tasks.
// Must be first: it fills theme.color before any screen module evaluates StyleSheet.create.
import './src/ui/bootAppearance';
import { AppRegistry, Platform } from 'react-native';

import { widgetSaveTask } from './src/features/widgets/headless';
import { HEADLESS_TASK } from './src/platform/widgets';

if (Platform.OS === 'android') AppRegistry.registerHeadlessTask(HEADLESS_TASK, () => widgetSaveTask);

import 'expo-router/entry';
