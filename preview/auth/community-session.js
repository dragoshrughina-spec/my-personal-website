import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.117.2';
import { projectUrl, publishableKey } from './preview-config.js';

export const client = projectUrl ? createClient(projectUrl, publishableKey, {
  auth: {
    flowType: 'pkce',
    // Account handles its own exchange so it can await the verified recovery type.
    detectSessionInUrl: false
  }
}) : null;
