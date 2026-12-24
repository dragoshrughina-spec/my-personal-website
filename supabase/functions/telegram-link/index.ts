// Separate Edge Function. Existing community sessions and Firebase login
// routes remain unchanged. Do not set TELEGRAM_LINK_ENABLED until reviewed.
import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import { configFrom, exchangeVerified, UUID, verifiedFirebaseOwner } from "./oidc.ts";
import { createHandler, rpcFailure } from "./handler.ts";

const cfg=configFrom(name=>Deno.env.get(name));
const url=Deno.env.get("SUPABASE_URL"),serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
if(!url||!serviceKey)throw Error("SUPABASE_CONFIG");
const service=createClient(url,serviceKey,{
  auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
});
Deno.serve(createHandler(cfg,{
  async identify(token,allowOwner){
    // For admin-status only, alternatively accept the independently validated
    // existing Firebase owner. All linking/unlinking uses Supabase Auth only.
    if(allowOwner){
      const owner=await verifiedFirebaseOwner(token,cfg.owner);
      if(owner)return{id:owner,kind:"firebase_owner"};
    }
    const {data,error}=await service.auth.getUser(token);
    return !error&&data.user&&UUID.test(data.user.id)?{id:data.user.id,kind:"supabase_user"}:null;
  },
  async rpc(name,args){
    const {data,error}=await service.rpc(name,args);
    if(error)throw rpcFailure(error.message);
    return data;
  },
  exchange:exchangeVerified,
}));
