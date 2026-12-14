import { useLocalSearchParams } from 'expo-router';
import { DataGate } from '../../src/features/categories/DataGate';
import { ScheduleEditScreen } from '../../src/features/schedules/ScheduleEditScreen';

/** A schedule (from Coming up, a scheduled row's "Edit schedule" or a reminder). */
export default function ScheduleRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <DataGate>
      <ScheduleEditScreen id={id} />
    </DataGate>
  );
}
