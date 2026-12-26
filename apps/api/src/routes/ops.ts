// lib-ops's routes (RAD-193): projects and the task board; (RAD-192): routines and My work.
import { defineRoute } from '@radcore/lib-platform';
import {
  assetAdd, assetChange, assetList, assetPeople, planActive, planAdd, planList,
  allocate, boardColumn, endProject, handProject, moveOnBoard, myOpenTasks, newProject, newTask, openProjects, routineActive, routineAdd, routineHolders,
  routineList, taskPeople, tick,
} from '@radcore/lib-ops';
import {
  addAsset, addPlan, changeAsset, listAssetPeople, listAssets, listPlans, setPlanActive,
  addProject, addRoutine, addTask, allocateTask, closeProject, listProjects, listRoutineHolders, listRoutines, setProjectOwner, listTaskPeople,
  listTasks, moveTask, myWork, setRoutineActive, tickTask,
} from '@radcore/lib-ops/contract';

export default [
  defineRoute(listProjects, openProjects),
  defineRoute(addProject, newProject),
  defineRoute(closeProject, endProject),
  defineRoute(setProjectOwner, handProject),
  defineRoute(listTaskPeople, taskPeople),
  defineRoute(listTasks, boardColumn),
  defineRoute(addTask, newTask),
  defineRoute(moveTask, moveOnBoard),
  defineRoute(allocateTask, allocate),
  defineRoute(listRoutines, routineList),
  defineRoute(listRoutineHolders, routineHolders),
  defineRoute(addRoutine, routineAdd),
  defineRoute(setRoutineActive, routineActive),
  defineRoute(myWork, myOpenTasks),
  defineRoute(tickTask, tick),
  defineRoute(listAssets, assetList),
  defineRoute(listAssetPeople, assetPeople),
  defineRoute(addAsset, assetAdd),
  defineRoute(changeAsset, assetChange),
  defineRoute(listPlans, planList),
  defineRoute(addPlan, planAdd),
  defineRoute(setPlanActive, planActive),
];
