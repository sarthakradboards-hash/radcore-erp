// lib-ops's routes (RAD-193): projects and the task board.
import { defineRoute } from '@radcore/lib-platform';
import { allocate, boardColumn, moveOnBoard, newProject, newTask, openProjects, taskPeople } from '@radcore/lib-ops';
import {
  addProject, addTask, allocateTask, listProjects, listTaskPeople, listTasks, moveTask,
} from '@radcore/lib-ops/contract';

export default [
  defineRoute(listProjects, openProjects),
  defineRoute(addProject, newProject),
  defineRoute(listTaskPeople, taskPeople),
  defineRoute(listTasks, boardColumn),
  defineRoute(addTask, newTask),
  defineRoute(moveTask, moveOnBoard),
  defineRoute(allocateTask, allocate),
];
