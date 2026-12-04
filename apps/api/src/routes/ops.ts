// lib-ops's routes (RAD-192).
import { defineRoute } from '@radcore/lib-platform';
import { myOpenTasks, routineActive, routineAdd, routineHolders, routineList, tick } from '@radcore/lib-ops';
import { addRoutine, listRoutineHolders, listRoutines, myWork, setRoutineActive, tickTask } from '@radcore/lib-ops/contract';

export default [
  defineRoute(listRoutines, routineList),
  defineRoute(listRoutineHolders, routineHolders),
  defineRoute(addRoutine, routineAdd),
  defineRoute(setRoutineActive, routineActive),
  defineRoute(myWork, myOpenTasks),
  defineRoute(tickTask, tick),
];
