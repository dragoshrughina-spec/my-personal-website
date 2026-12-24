import {strict as assert} from "node:assert";
import {limitedBody, readJson} from "../supabase/functions/site-posts/request-limits.ts";

Deno.test("JSON keeps ordinary Unicode and charset parameters; counts actual byte and text limits", async () => {
  const payload = {message: "Кишинёв ☀"};
  const content = JSON.stringify(payload);
  const make = (text:string) => new Request("https://fixture.invalid/", {method:"POST",
    headers:{"Content-Type":"application/json; charset=utf-8"}, body:text});
  assert.deepEqual(await readJson(make(content), content.length), payload);
  assert.equal(await readJson(make(content), content.length - 1), null);
  const bytes = new TextEncoder().encode(content);
  const ok = await limitedBody(make(content), bytes.length);
  assert.equal(ok.status, 200);
  if(ok.status===200) assert.deepEqual([...ok.bytes],[...bytes]);
  assert.equal((await limitedBody(make(content), bytes.length - 1)).status,413);
});
Deno.test("accepted multipart form retains filename, MIME and bytes after capped read", async () => {
  const form=new FormData();form.append("id","fixture");
  form.append("photo",new File([new Uint8Array([0,1,2])],"sample.jpg",{type:"image/jpeg"}));
  const req=new Request("https://fixture.invalid/", {method:"POST",body:form});
  const r=await limitedBody(req,4096);
  assert.equal(r.status,200);
  if(r.status!==200) throw Error("form limit");
  const result=await new Response(r.bytes,{headers:{"Content-Type":req.headers.get("Content-Type")!}}).formData();
  const photo=result.get("photo");
  assert.ok(photo instanceof File);
  assert.equal(result.get("id"),"fixture");assert.equal(photo.name,"sample.jpg");
  assert.equal(photo.type,"image/jpeg");assert.equal(photo.size,3);
});
