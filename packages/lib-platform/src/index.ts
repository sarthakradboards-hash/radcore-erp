export { ConfigError, loadConfig, type AppEnv, type Config, type ProcessName } from './config.ts';
export { principalId, today, type Ctx, type Files, type Owned, type Principal, type SessionCookie, type SignInCookie } from './ctx.ts';
export { holdsKey, roleNeedsSecondFactor } from './auth/principal.ts';
export { changeUserRole, listRolesFor, permissionMatrix, setRoleGrants } from './auth/roles-admin.ts';
export { deactivatePerson, disableSignIn, invitePerson, mayDisableSignIn, reactivatePerson, resendPersonInvite } from './auth/people-admin.ts';
export { createCustomRole, deleteCustomRole, renameRole, resetRoleToTemplate } from './auth/roles-custom.ts';
export { listPeople } from './auth/people-list.ts';
export { assignRole } from './auth/roles.ts';
export { createClientErrors, ERROR_CLASSES, pageOf, WEB_PAGES } from './client-errors.ts';
export { AppError, found, insertOne, RecordedRefusal, refuseStale, rowOf, wrongStatus } from './errors.ts';
export {
  ADDRESS_LIMITS, createRequestGuards, isRateLimitClass, PERSON_LIMIT, type RateLimitClass, type RequestGuards,
} from './guards.ts';
export { recordChangeReason } from './change-reasons.ts';
export {
  createLink, linkMaxDays, linkPrincipal, linkRecord, linkUrl, listLinks, recordLinkAccess, revokeLink, useLink, type NewLink,
} from './links.ts';
export { recordLooks } from './looks.ts';
export {
  deviceOf, endAnySession, endCurrentSession, endOwnSession, endPersonSessions, endSessionsOf, getMyself, listAllSessions,
  listOwnSessions, cookieFor, sessionCookieFor, signInService, type EndedReason, type SessionCookieKind,
} from './auth/sessions.ts';
export { requestPasswordReset } from './auth/reset-email.ts';
export {
  aboutEach, approvedAskedOn, awaitingApproval, awaitingAsIs, readableIds, decideApproval, defineApproval, listPendingApprovals, rejectionOf, requestApproval, showApproval, versionHash,
  withdrawPending,
  type ApprovalSpec,
  type ApprovalVersion, type Decision,
} from './approvals.ts';
export type { ApprovalAbout } from './approval-contracts.ts';
export { cursorOf, DATED_PAGE_KEY, decodeCursor, encodeCursor, isoMoment, listScope, MOMENT_PAGE_KEY, momentKey, pageRows, sortedCursor, type SortKey } from './lists.ts';
export { originAllowed } from './origin.ts';
export { isActiveUser, peopleHolding, principalsOf, roleOf, userEmailsOf } from './principals.ts';
export {
  defineNotification, markNotificationsRead, myNotificationsPage, notify, unreadNotifications, type NotificationKind,
} from './notifications.ts';
export type { PushDeps } from './push-job.ts';
export { PUSH_ORIGINS, PUSH_SECRET } from './push.ts';
export { addPushSubscription, deletePushSubscription, pushKey, pushKeyBefore } from './push-subscriptions.ts';
export { optedOutAt, recordOptOut, refuseIfOptedOut } from './message-optouts.ts';
export {
  addMessageTemplate, applyMessageStatus, changeMessageTemplate, claimMessage, finishMessage, setTemplateApprovals, markSent, messagesOf, messagesStuckWatch, messageTemplatesOf, queueMessage, resendMessage,
  sendTest, syncTemplates, watchStuckMessages, WHATSAPP_SEND, WHATSAPP_TEMPLATES_SYNC, whatsappDailyLimit, type NewMessage, type SendResult, type ToSend,
} from './messages.ts';
export { defineRoute, type BeforeDeps, type Route } from './route.ts';
// Printouts (RAD-120): a document's template lays out blocks, and the print pool renders them off the event loop.
export { PAPERS, PRINT_LIMITS, type PrintBlock, type PrintDef, type PrintRow, rowsWithTexts } from './print/blocks.ts';
export { checkedTexts, resolvedTexts, type TextIn } from './texts.ts';
export { createPrintPool, type PrintPool } from './print/pool.ts';
export { definePrintRoute } from './print/route.ts';
export { renderPdf } from './print/pool.ts';
export type { Mailer } from './mail.ts';
export { mailAccountSetUp, setMailAccount } from './mail.ts';
export { csvWriter } from './export/csv.ts';
export { amountCell, checkRows, dateCell, parseAmountCell, parseDateCell, type ImportResult, type RowError } from './import/cells.ts';
export { collectUpload, decodeText, IMPORT_LIMITS, ImportFileError, PDF_LIMITS, sniffDelimiter, type Table } from './import/read.ts';
export { ISOLATE_LIMITS, readPdf, readTable } from './import/isolate.ts';
export { committed as importCommitted, defineImport, defineImportJob, fromHeader, importOf, uncommitImport, type ImportRow, type ModuleImport } from './import/steps.ts';
export type { PdfLine, PdfPages } from './import/read-pdf.ts';
export { defineJob, type BeforeJob, type JobContract, type JobDefinition, type JobMeta, type JobPrincipal } from './jobs.ts';
export {
  createOutbound, isGlobalUnicast, OutboundRefused, type Outbound, type OutboundInit, type OutboundOptions, type OutboundResponse,
  type Transport,
} from './http/outbound.ts';
export { recordingTransport, type FakeAnswer, type Sent } from './http/fake-outside.ts';
export { createLog, type Fields, type Log, type LogOptions } from './log/logger.ts';
export { describeError, type ErrorDescription } from './log/safe-error.ts';
export { routeOf, scrubText } from './log/scrub.ts';
export { createSecrets, expiringBefore, SecretPlaceMismatch, type SecretPlace, type Secrets } from './secrets.ts';
export { declaredSeriesKeys, defineSeries, holdSeries, nextNumber, seriesOrder, type Series } from './numbering.ts';
export { holdTurn } from './turns.ts';
export { changeSeriesNext, changeSeriesPrefix, changeSetting, createSettingsScreens, listSeriesOf, listSettingsOf } from './settings-admin.ts';
export { declaredSettingKeys, defineSetting, type SettingDef, type SettingInput } from './define-setting.ts';
export { settingRow, Settings, type SettingRow } from './settings.ts';
export { saveSetting } from './settings-store.ts';
export { claimSavedOnce, cleanSavedOnce, SAVED_ONCE_KEEP_MS, savedOnceCleanup, type SavedOnce, type SavedOnceClaim, type SavedOnceClass } from './saved-once.ts';
export { FILE_KINDS, SERVER_FILE_KINDS, type FileKind, type ServerFileKind } from './files/kinds.ts';
export { attachment, createFileStore, UploadRefused, type FileStore } from './files/store.ts';
export {
  checkUpload, confirmPendingFiles, deliveryNoteFileService, deliveryPhotoFileService, dropFiles, fileCheck, importFileService, itemPictureFileService, photoFileService, purchaseBillFileService, expenseBillFileService, jobPhotoFileService, jobSignatureFileService, supplierCreditFileService, readyFile, recordFileCheck, rekeyFiles, resumeFileService, pendingFiles, storeKeys,
  statementFileService, viewLinks,
} from './files/service.ts';
export { cleanOutbox, outboxCleanup } from './outbox.ts';
export { listAuditedTablesList, listAuditTrailPage } from './audit-trail.ts';
export { listSecurityEventsPage, recordSecurityEvent, type EventSubject, type SecurityEvent } from './security-events.ts';
export { secretsExpiryWatch, watchSecretExpiry } from './secrets-watch.ts';
export { listDeliveries, listSources, recordCheck, retryDelivery, TEST_NOTE } from './integrations.ts';
export { STUCK_AFTER_MS, watchStuckDeliveries, webhookStuckWatch } from './webhooks-watch.ts';
export {
  defineWebhook, defineWebhookJob, takeDelivery, webhookDelivery, webhookDeliveryById, type DeliveryOutcome, type Webhook, type WebhookCheck, type WebhookDelivery,
  type WebhookHandshake, type WebhookPrecheck, type WebhookVerifier,
} from './webhooks.ts';
export { storedSecret, storeSecret, type ReadOnce } from './stored-secrets.ts';
export {
  EXPORT_GIVE_UP_MS, exportDownload, exportStatus, ExportTooLarge, type ExportRow, type ExportRows, type ExportSheet,
} from './export/engine.ts';
export { defineExport, defineExportJob, exportOf, startMastersExport, workbookOf, type ModuleExport } from './export/job.ts';

// This library's settings and number series, for apps/api's catalogue (RAD-132, ADR-001 §8c).
import type { SettingDef } from './define-setting.ts';
import type { Series } from './numbering.ts';
import { linkMaxDays as linkDays } from './links.ts';
import { whatsappDailyLimit as whatsappLimit } from './messages.ts';
export const settings: readonly SettingDef<unknown>[] = [linkDays, whatsappLimit];
export const series: readonly Series[] = [];
