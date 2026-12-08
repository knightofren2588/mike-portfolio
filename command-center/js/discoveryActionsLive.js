// Binds the Step 854 browser writes (discoveryActions.js) to the one Supabase client. Nothing else lives here.
import { sb } from './supabaseClient.js';
import { clearCache } from './api.js';
import { makeDiscoveryActions } from './discoveryActions.js';

export const review = makeDiscoveryActions({ rpc: (name, args) => sb.rpc(name, args), afterWrite: clearCache });
