// lib-platform's routes (ADR-001 §6). Sign-in and the password routes are built at start (createAuth's routes).
import {
  changeUserRole, createCustomRole, deactivatePerson, defineRoute, deleteCustomRole, endAnySession, endCurrentSession, endOwnSession,
  endPersonSessions, getMyself, listAllSessions, markNotificationsRead, myNotificationsPage, unreadNotifications,
  exportDownload, exportStatus, listAuditedTablesList, listAuditTrailPage, listOwnSessions, listSecurityEventsPage,
  invitePerson, listPeople, listRolesFor, permissionMatrix, reactivatePerson, renameRole, requestPasswordReset, resendPersonInvite,
  resetRoleToTemplate, setRoleGrants, startMastersExport,
} from '@radcore/lib-platform';
import * as contract from '@radcore/lib-platform/contract';

export default [
  defineRoute(contract.signOut, endCurrentSession),
  defineRoute(contract.getMe, getMyself),
  defineRoute(contract.countMyNotifications, unreadNotifications),
  defineRoute(contract.listMyNotifications, myNotificationsPage),
  defineRoute(contract.markMyNotificationsRead, markNotificationsRead),
  defineRoute(contract.listMySessions, listOwnSessions),
  defineRoute(contract.endMySession, endOwnSession),
  defineRoute(contract.listSessions, listAllSessions),
  defineRoute(contract.endSession, endAnySession),
  defineRoute(contract.endUserSessions, endPersonSessions),
  defineRoute(contract.requestPasswordReset, requestPasswordReset),
  defineRoute(contract.listAuditTrail, listAuditTrailPage),
  defineRoute(contract.listAuditedTables, listAuditedTablesList),
  defineRoute(contract.listSecurityEvents, listSecurityEventsPage),
  defineRoute(contract.getExport, exportStatus),
  defineRoute(contract.downloadExport, exportDownload),
  defineRoute(contract.listRoles, listRolesFor),
  defineRoute(contract.getPermissionMatrix, permissionMatrix),
  defineRoute(contract.setRolePermissions, setRoleGrants),
  defineRoute(contract.setUserRole, changeUserRole),
  defineRoute(contract.listUsers, listPeople),
  defineRoute(contract.inviteUser, invitePerson),
  defineRoute(contract.resendInvite, resendPersonInvite),
  defineRoute(contract.deactivateUser, deactivatePerson),
  defineRoute(contract.reactivateUser, reactivatePerson),
  defineRoute(contract.createRole, createCustomRole),
  defineRoute(contract.updateRole, renameRole),
  defineRoute(contract.deleteRole, deleteCustomRole),
  defineRoute(contract.resetRole, resetRoleToTemplate),
  // The masters workbook's start route (RAD-92); the worker joins its sheets.
  defineRoute(contract.mastersExport.start, startMastersExport),
];
