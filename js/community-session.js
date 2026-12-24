import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.117.2';
import { supabasePublishableKey } from './account-config.js';
import { isUnsafeTelegramCallback } from './telegram-link.js';

// Don't instantiate the SDK on a document containing an unsanitized Telegram
// callback: Supabase's automatic PKCE URL detection must not consume its code.
export const client = isUnsafeTelegramCallback() ? null : createClient('https://iekbkygmbhaogjlewnfk.supabase.co', supabasePublishableKey, {
  auth: { flowType: 'pkce', detectSessionInUrl: true }
});
