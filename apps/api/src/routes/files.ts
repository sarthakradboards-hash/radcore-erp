// Uploaded files' routes (RAD-43): each kind has its own read and write permissions.
import {
  defineRoute, deliveryNoteFileService, deliveryPhotoFileService, importFileService, itemPictureFileService, photoFileService, purchaseBillFileService, expenseBillFileService,
  jobPhotoFileService, jobSignatureFileService, resumeFileService, statementFileService, supplierCreditFileService,
} from '@radcore/lib-platform';
import {
  deliveryNoteFiles, deliveryPhotoFiles, importFiles, itemPictureFiles, jobPhotoFiles, jobSignatureFiles, photoFiles, purchaseBillFiles, expenseBillFiles,
  resumeFiles, statementFiles, supplierCreditFiles,
} from '@radcore/lib-platform/contract';

export default [
  defineRoute(photoFiles.startUpload, photoFileService.startUpload),
  defineRoute(photoFiles.confirmUpload, photoFileService.confirmUpload),
  defineRoute(photoFiles.downloadLink, photoFileService.downloadLink),
  defineRoute(resumeFiles.startUpload, resumeFileService.startUpload),
  defineRoute(resumeFiles.confirmUpload, resumeFileService.confirmUpload),
  defineRoute(resumeFiles.downloadLink, resumeFileService.downloadLink),
  defineRoute(statementFiles.startUpload, statementFileService.startUpload),
  defineRoute(statementFiles.confirmUpload, statementFileService.confirmUpload),
  defineRoute(statementFiles.downloadLink, statementFileService.downloadLink),
  defineRoute(importFiles.startUpload, importFileService.startUpload),
  defineRoute(importFiles.confirmUpload, importFileService.confirmUpload),
  defineRoute(importFiles.downloadLink, importFileService.downloadLink),
  // Item pictures (RAD-89): upload and confirm only; they're seen through the item's answer, inline.
  defineRoute(itemPictureFiles.startUpload, itemPictureFileService.startUpload),
  defineRoute(itemPictureFiles.confirmUpload, itemPictureFileService.confirmUpload),
  // A delivered booking's checklist photo and signed note (RAD-117), under the bookings keys.
  defineRoute(deliveryPhotoFiles.startUpload, deliveryPhotoFileService.startUpload),
  defineRoute(deliveryPhotoFiles.confirmUpload, deliveryPhotoFileService.confirmUpload),
  defineRoute(deliveryPhotoFiles.downloadLink, deliveryPhotoFileService.downloadLink),
  defineRoute(deliveryNoteFiles.startUpload, deliveryNoteFileService.startUpload),
  defineRoute(deliveryNoteFiles.confirmUpload, deliveryNoteFileService.confirmUpload),
  defineRoute(deliveryNoteFiles.downloadLink, deliveryNoteFileService.downloadLink),
  // A supplier's bill as it came (RAD-138), under the bills keys.
  defineRoute(purchaseBillFiles.startUpload, purchaseBillFileService.startUpload),
  defineRoute(purchaseBillFiles.confirmUpload, purchaseBillFileService.confirmUpload),
  defineRoute(purchaseBillFiles.downloadLink, purchaseBillFileService.downloadLink),
  // An expense's bill as it came (RAD-152), under the expenses keys.
  defineRoute(expenseBillFiles.startUpload, expenseBillFileService.startUpload),
  defineRoute(expenseBillFiles.confirmUpload, expenseBillFileService.confirmUpload),
  defineRoute(expenseBillFiles.downloadLink, expenseBillFileService.downloadLink),
  // A job card's photos and intake signatures (RAD-180), under the jobs keys.
  defineRoute(jobPhotoFiles.startUpload, jobPhotoFileService.startUpload),
  defineRoute(jobPhotoFiles.confirmUpload, jobPhotoFileService.confirmUpload),
  defineRoute(jobSignatureFiles.startUpload, jobSignatureFileService.startUpload),
  defineRoute(jobSignatureFiles.confirmUpload, jobSignatureFileService.confirmUpload),
  // A supplier's credit note as it came (RAD-191), under the warranty claims key.
  defineRoute(supplierCreditFiles.startUpload, supplierCreditFileService.startUpload),
  defineRoute(supplierCreditFiles.confirmUpload, supplierCreditFileService.confirmUpload),
  defineRoute(supplierCreditFiles.downloadLink, supplierCreditFileService.downloadLink),
];
