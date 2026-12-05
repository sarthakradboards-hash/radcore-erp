// lib-ops's routes (RAD-193): projects and the task board.
import { defineRoute } from '@radcore/lib-platform';
import { allocate, boardColumn, endProject, handProject, moveOnBoard, newProject, newTask, openProjects, taskPeople } from '@radcore/lib-ops';
import {
  addProject, addTask, allocateTask, closeProject, listProjects, setProjectOwner, listTaskPeople, listTasks, moveTask,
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
];
