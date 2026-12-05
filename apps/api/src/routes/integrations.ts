// The integration status routes (ADR-013, RAD-196): the services read the api's defined webhooks (lib-platform).
import {
  addMessageTemplate, changeMessageTemplate, defineRoute, listDeliveries, listSources, markSent, messagesOf, messageTemplatesOf, resendMessage,
  retryDelivery, sendTest, syncTemplates,
} from '@radcore/lib-platform';
import * as contract from '@radcore/lib-platform/contract';

export default [
  defineRoute(contract.listIntegrationSources, listSources),
  defineRoute(contract.listIntegrationDeliveries, listDeliveries),
  defineRoute(contract.retryIntegrationDelivery, retryDelivery),
  // WhatsApp's templates and the messages sent by themselves (RAD-202).
  defineRoute(contract.listMessageTemplates, messageTemplatesOf),
  defineRoute(contract.createMessageTemplate, addMessageTemplate),
  defineRoute(contract.updateMessageTemplate, changeMessageTemplate),
  defineRoute(contract.syncMessageTemplates, syncTemplates),
  defineRoute(contract.listMessages, messagesOf),
  defineRoute(contract.sendTestMessage, sendTest),
  defineRoute(contract.sendMessageAgain, resendMessage),
  defineRoute(contract.markMessageSent, markSent),
];
