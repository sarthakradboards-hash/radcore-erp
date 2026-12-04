// The ops module's library (ADR-001 §5): its services, which apps/api's routes/ops.ts mounts.
export { allocate, boardColumn, moveOnBoard, newProject, newTask, openProjects, taskPeople } from './services/board.ts';
