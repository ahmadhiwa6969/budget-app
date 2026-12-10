import { PlanScreen } from '../../src/features/plan/PlanScreen';
import { PlanWithRegister } from '../../src/features/shell/PlanWithRegister';
import { useWideLayout } from '../../src/features/shell/useWideLayout';

/** Plan; at ≥1024 px with an account register beside it. */
export default function PlanRoute() {
  return useWideLayout() ? <PlanWithRegister /> : <PlanScreen />;
}
