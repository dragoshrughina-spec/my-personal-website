import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.117.2';
import { supabasePublishableKey } from './account-config.js';

export const client = createClient('https://iekbkygmbhaogjlewnfk.supabase.co', supabasePublishableKey, {
  auth: { flowType: 'pkce', detectSessionInUrl: true }
});
