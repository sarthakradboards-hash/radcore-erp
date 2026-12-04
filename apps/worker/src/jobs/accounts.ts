// lib-accounts' jobs (ADR-001 §8): a bank statement's import (RAD-159), the file read before the transaction.
import { autoMatch, bankAutoMatchJob, markStatementUnreadable, readStatementFile, statementImportJob, storeStatement } from '@radcore/lib-accounts';
import { defineJob } from '@radcore/lib-platform';

export default [defineJob(statementImportJob, storeStatement, { before: readStatementFile, failed: markStatementUnreadable }),
  defineJob(bankAutoMatchJob, autoMatch)];
