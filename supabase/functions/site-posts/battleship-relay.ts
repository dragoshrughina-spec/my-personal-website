// A room stream carries wake-up hints only. The authenticated RPC remains the
// sole source of the player's private view, including on reconnect.
import { pixelConfig as ablyConfig, sign } from "./pixel-relay.ts";

type Args = Record<string, unknown>;
type Rpc = (args: Args) => PromiseLike<{data: unknown; error: {code:string;message:string} | null}>;
type Reply = (body:unknown,status?:number) => Response;
const prefix = "battleship-preview";
const publisher = "battleship-server";
const uuid = (v: unknown): v is string => typeof v==="string" &&
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v);
const object = (v:unknown): v is Args => !!v && typeof v==="object" && !Array.isArray(v);
const cell = (v:unknown) => typeof v==="number" && Number.isInteger(v) && v>=0 && v<10;

function move(args:Args) {
  const a=args.p_action;
  if (!uuid(args.p_request) || typeof a!=="string") return false;
  const n=Object.keys(args).length;
  if (a==="bot") return n===2;
  if (a==="create") return n===3 && uuid(args.p_peer);
  if (!uuid(args.p_room) || typeof args.p_revision!=="number" ||
      !Number.isSafeInteger(args.p_revision) || args.p_revision<0) return false;
  if (a==="ready") return n===5 && Array.isArray(args.p_fleet) && args.p_fleet.length===10 &&
    args.p_fleet.every(ship=>object(ship) && Object.keys(ship).length===4 &&
      cell(ship.x) && cell(ship.y) && typeof ship.length==="number" &&
      [1,2,3,4].includes(ship.length) && (ship.axis==="H" || ship.axis==="V"));
  if (a==="shoot") return n===6 && cell(args.p_x) && cell(args.p_y);
  return n===4 && ["accept","decline","cancel","resign","rematch"].includes(a);
}

async function publish(config:NonNullable<ReturnType<typeof ablyConfig>>,topic:string,revision:number) {
  const jwt=await sign(config,[topic],true,60,publisher);
  const result=await fetch("https://main.realtime.ably.net/channels/"+encodeURIComponent(topic)+"/messages",{
    method:"POST",redirect:"error",signal:AbortSignal.timeout(3500),
    headers:{authorization:"Bearer "+jwt,"content-type":"application/json"},
    body:JSON.stringify([{clientId:publisher,name:"changed",data:JSON.stringify({revision})}])
  });
  await result.body?.cancel();
}

export async function battleshipRoute(mode:"battleship-ticket"|"battleship-move",args:unknown,
    key:string|undefined,rpc:Rpc,reply:Reply) {
  const ticket=mode==="battleship-ticket";
  if (!object(args) || (ticket ? Object.keys(args).length!==1 || !uuid(args.p_room) : !move(args))) {
    return reply({error:{message:"INVALID_REQUEST"}},400);
  }
  const config=ablyConfig(key,prefix);
  if (ticket && !config) return reply({disabled:true});
  try {
    const {data,error}=await rpc(ticket ? {p_action:"snapshot",p_room:args.p_room} : args);
    if (error) {
      const expected=error.code==="P0001" && /^[A-Z_]{3,48}$/.test(error.message);
      if (expected) return reply({data:null,error:{code:"P0001",message:error.message}},409);
      return reply({error:{message:"UNAVAILABLE"}},403);
    }
    if (!object(data) || !uuid(data.id) || (data.seat!==1 && data.seat!==2) ||
        typeof data.revision!=="number" || !Number.isSafeInteger(data.revision) || data.revision<0) {
      return reply({error:{message:"UNAVAILABLE"}},503);
    }
    const topic=uuid(data.peer) && uuid(data.stream) ? prefix+":"+data.stream : null;
    if (ticket) {
      if (data.id!==args.p_room || !topic || !config ||
          !["waiting","placing","playing"].includes(String(data.status))) return reply({disabled:true});
      const channels=[topic], ttl=300;
      return reply({token:await sign(config,channels,false,ttl),channels,ttl});
    }
    // Don't emit again on lost-response retries. A missed hint is repaired
    // from the current snapshot; an Ably outage must not undo a committed shot.
    if (config && topic && !data.replayed && data.id===args.p_room) {
      const task=publish(config,topic,data.revision).catch(()=>undefined);
      const runtime=(globalThis as {EdgeRuntime?:{waitUntil:(p:Promise<unknown>)=>void}}).EdgeRuntime;
      if (runtime) runtime.waitUntil(task);
      else await task;
    }
    return reply({data,error:null});
  } catch {
    return reply({error:{message:"UNAVAILABLE"}},503);
  }
}
