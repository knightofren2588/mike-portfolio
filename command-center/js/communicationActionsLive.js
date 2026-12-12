// Binds the Step 876-A browser writes (communicationActions.js) to the one Supabase client. Nothing else lives here.
import { sb } from './supabaseClient.js';
import { clearCache } from './api.js';
import { clearSendingStatus } from './sendingStatus.js';
import { makeCommunicationActions } from './communicationActions.js';

export const comm = makeCommunicationActions({ rpc: (name, args) => sb.rpc(name, args), afterWrite: () => { clearCache(); clearSendingStatus(); } });
