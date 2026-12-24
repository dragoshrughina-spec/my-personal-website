// INSTALL-ONLY ENTRYPOINT. For the initial approval to add a disabled Edge,
// deploy this file as index.ts instead of the activation-capable index.ts.
// It never reads environment values, creates a client, or contacts a service.
// Activating requires a separate reviewed deployment and explicit approval.
import {Failure} from "./handler.ts";
import {createPreviewHandler} from "./preview-guard.ts";

Deno.serve(createPreviewHandler(null,{
  getVerifiedUserId:async()=>null,
  rpc:async()=>{throw new Failure("DISABLED");},
  exchange:async()=>{throw new Failure("DISABLED");},
}));
