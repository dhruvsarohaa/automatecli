import { createHash,createHmac,timingSafeEqual,randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { z } from "zod";
import { PublicationError } from "./types";
import { lockPublication,publicationError,publicationTables } from "./grants";
import { assertSensitiveRole } from "../sensitive-transaction";

export type WebhookHeaders={signatures:readonly string[];deliveryIds:readonly string[];eventNames:readonly string[]};
export function verifyPublicationWebhook(headers:WebhookHeaders,raw:Uint8Array,key:Uint8Array){
 if(!(key instanceof Uint8Array)||key.length<32||key.length>128||!(raw instanceof Uint8Array)||raw.length>65536||headers.signatures.length!==1||headers.deliveryIds.length!==1||headers.eventNames.length!==1||!/^sha256=[a-f0-9]{64}$/.test(headers.signatures[0])||!z.uuid().safeParse(headers.deliveryIds[0]).success||!/^[_a-z]{1,128}$/.test(headers.eventNames[0]))throw new PublicationError("access_denied");
 const expected=createHmac("sha256",key).update(raw).digest(),actual=Buffer.from(headers.signatures[0].slice(7),"hex");if(!timingSafeEqual(expected,actual))throw new PublicationError("access_denied");
 const text=Buffer.from(raw).toString("utf8");if(!Buffer.from(text).equals(Buffer.from(raw)))throw new PublicationError("invalid_input");let body:unknown;try{body=JSON.parse(text);}catch{throw new PublicationError("invalid_input");}if(!body||typeof body!=="object"||Array.isArray(body))throw new PublicationError("invalid_input");
 return {deliveryId:headers.deliveryIds[0],event:headers.eventNames[0],digest:createHash("sha256").update(raw).digest("hex"),body:body as Record<string,unknown>};
}
const externalId=(value:unknown)=>{if(typeof value==="number"&&Number.isSafeInteger(value)&&value>0)return String(value);if(typeof value==="string"&&/^[1-9][0-9]{0,19}$/.test(value))return value;throw new PublicationError("invalid_input");};
/** One injected App/webhook secret per service instance. Raw payloads/tokens are never retained. */
export class PublicationWebhookService{
 private readonly key:Uint8Array;private closed=false;
 constructor(private readonly pool:Pool,key:Uint8Array){if(!(key instanceof Uint8Array)||key.length<32||key.length>128)throw new PublicationError("invalid_input");this.key=Uint8Array.from(key);}
 close(){this.closed=true;this.key.fill(0);}
 async receive(headers:WebhookHeaders,raw:Uint8Array):Promise<{duplicate:boolean}>{if(this.closed)throw new PublicationError("access_denied");const verified=verifyPublicationWebhook(headers,raw,this.key);await assertSensitiveRole(this.pool,"automatecli_publisher",publicationTables);const client=await this.pool.connect();try{await client.query("BEGIN");await client.query("SET LOCAL statement_timeout='10s'");await client.query("SET LOCAL lock_timeout='5s'");await lockPublication(client);if(this.closed)throw new PublicationError("access_denied");
 const existing=(await client.query("SELECT body_digest,event_name FROM automatecli.publication_webhook_deliveries WHERE delivery_id=$1",[verified.deliveryId])).rows[0];if(existing){if(existing.body_digest!==verified.digest||existing.event_name!==verified.event)throw new PublicationError("invalid_input");await client.query("COMMIT");return {duplicate:true};}
 if((await client.query("SELECT count(*)::int AS count FROM automatecli.publication_webhook_deliveries")).rows[0].count>=10000)throw new PublicationError("persistence_unavailable");
 await client.query("INSERT INTO automatecli.publication_webhook_deliveries(delivery_id,body_digest,event_name) VALUES($1,$2,$3)",[verified.deliveryId,verified.digest,verified.event]);
 const action=verified.body.action;const installation=verified.body.installation as {id?:unknown}|undefined;
 if(["installation","installation_repositories"].includes(verified.event)){if(!installation||typeof action!=="string")throw new PublicationError("invalid_input");const installationId=externalId(installation.id);
  if(verified.event==="installation"&&["deleted","suspend"].includes(action)){const status=action==="deleted"?"revoked":"suspended";const changed=await client.query("UPDATE automatecli.publication_installations SET status=$2,revision=revision+1 WHERE installation_id=$1 AND (status='active' OR ($2='revoked' AND status='suspended')) RETURNING tenant_id,workspace_id",[installationId,status]);await client.query("UPDATE automatecli.publication_repository_grants SET status='revoked',revision=revision+1 WHERE installation_id=$1 AND status='active'",[installationId]);for(const row of changed.rows)await client.query("INSERT INTO automatecli.publication_audit_events(tenant_id,workspace_id,id,action,resource_id) VALUES($1,$2,$3,'github.installation.revoked',$4)",[row.tenant_id,row.workspace_id,randomUUID(),installationId]);}
  if(verified.event==="installation_repositories"&&action==="removed"){const repositories=verified.body.repositories_removed;if(!Array.isArray(repositories)||repositories.length>1000)throw new PublicationError("invalid_input");const ids=[...new Set(repositories.map(value=>externalId((value as {id?:unknown})?.id)))];
   // Global immutable tombstones precede all workspace bindings. A delayed
   // provider or new operator grant ID cannot undo a signed removal event.
   await client.query("INSERT INTO automatecli.publication_repository_revocations(installation_id,repository_id,delivery_id) SELECT $1,id,$3 FROM unnest($2::text[]) AS removed(id) ON CONFLICT DO NOTHING",[installationId,ids,verified.deliveryId]);
   const changed=await client.query("UPDATE automatecli.publication_installations SET revision=revision+1 WHERE installation_id=$1 RETURNING tenant_id,workspace_id",[installationId]);await client.query("UPDATE automatecli.publication_repository_grants SET status='revoked',revision=revision+1 WHERE installation_id=$1 AND (repository_id=ANY($2::text[]) OR head_repository_id=ANY($2::text[])) AND status='active'",[installationId,ids]);for(const row of changed.rows)await client.query("INSERT INTO automatecli.publication_audit_events(tenant_id,workspace_id,id,action,resource_id) VALUES($1,$2,$3,'github.repositories.removed',$4)",[row.tenant_id,row.workspace_id,randomUUID(),installationId]);}
 }
 await client.query("COMMIT");return {duplicate:false};}catch(cause){await client.query("ROLLBACK").catch(()=>{});return publicationError(cause);}finally{client.release();}}
}
