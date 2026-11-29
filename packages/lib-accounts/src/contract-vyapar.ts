// Moving from Vyapar (M5-16, RAD-162; ADR-009 §14), re-exported by ./contract: each import step's routes, under
// migration:write. The steps run in order (parties, then items, then opening stock and balances); each is lib-platform's
// import engine (ADR-001 §8b): a dry run lists every problem by row and column, and a commit writes all or nothing.
import { importContract } from '@radcore/lib-platform/contract';

/** Step 1, parties: POST /imports/accounts/vyapar-parties and GET /imports/accounts/vyapar-parties/:id. */
export const vyaparPartiesContract = importContract('accounts.vyapar-parties', 'migration:write');
