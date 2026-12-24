// Deploy only as telegram-link in the confirmed Preview project, not in
// production. The selected synthetic account must be explicitly configured.
import {createClient} from "npm:@supabase/supabase-js@2.120.0";
import {exchangeVerified, UUID} from "./oidc.ts";
import {rpcFailure} from "./handler.ts";
import {createPreviewHandler, PREVIEW_PROJECT, previewFetch, previewSettings} from "./preview-guard.ts";

const settings=previewSettings(name=>Deno.env.get(name));
// Never initialize the service client in a disabled/wrong-project configuration.
// The platform injects the service credential; no secret value is logged.
const serviceKey=settings ? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") : undefined;
const service=settings && serviceKey ? createClient(PREVIEW_PROJECT,serviceKey,{
  auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
  global:{fetch:previewFetch},
}) : null;

Deno.serve(createPreviewHandler(service ? settings : null,{
  async getVerifiedUserId(token) {
    if (!service) return null;
    const {data,error}=await service.auth.getUser(token);
    return !error && data.user && UUID.test(data.user.id) ? data.user.id : null;
  },
  async rpc(name,args) {
    if (!service) throw rpcFailure("DISABLED");
    const {data,error}=await service.rpc(name,args);
    if (error) throw rpcFailure(error.message);
    return data;
  },
  exchange:exchangeVerified,
}));
