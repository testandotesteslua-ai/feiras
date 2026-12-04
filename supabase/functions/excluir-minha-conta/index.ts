import { createClient } from "npm:@supabase/supabase-js@2.117.2";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, apikey, content-type, x-client-info","Access-Control-Allow-Methods":"POST, OPTIONS"};
const respond=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json","Cache-Control":"no-store"}});
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response(null,{headers:cors});
 if(req.method!=="POST")return respond(405,{error:"Método não permitido."});
 const url=Deno.env.get("SUPABASE_URL"),key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
 if(!url||!key)return respond(503,{error:"Serviço indisponível."});
 const jwt=/^Bearer\s+(\S+)$/i.exec(req.headers.get("Authorization")??"")?.[1];
 if(!jwt)return respond(401,{error:"Entre na sua conta para continuar."});
 const admin=createClient(url,key,{auth:{autoRefreshToken:false,persistSession:false}});
 const {data:{user},error:authError}=await admin.auth.getUser(jwt);
 if(authError||!user||user.is_anonymous||!user.email)return respond(401,{error:"Sessão inválida. Entre novamente."});
 let payload:{confirmar?:boolean,email?:string}|null=null;
 try{payload=await req.json()}catch{return respond(400,{error:"Solicitação inválida."})}
 if(payload?.confirmar!==true||typeof payload.email!=="string"||payload.email.trim().toLowerCase()!==user.email.trim().toLowerCase())return respond(400,{error:"Confirme o e-mail da sua conta."});
 const [orgs,membros]=await Promise.all([
 admin.from("organizacoes").select("id").eq("criado_por",user.id).limit(1),
 admin.from("membros_organizacao").select("organizacao_id").eq("user_id",user.id).limit(1)
 ]);
 if(orgs.error||membros.error)return respond(500,{error:"Não foi possível verificar os vínculos da conta."});
 if(orgs.data?.length||membros.data?.length)return respond(409,{error:"Sua conta está vinculada a uma organização. Para proteger os eventos e a equipe, solicite a desvinculação antes de excluir a conta."});
 const {error}=await admin.auth.admin.deleteUser(user.id);
 if(error){console.error("account deletion failed");return respond(500,{error:"Não foi possível excluir a conta agora. Tente novamente."})}
 return respond(200,{ok:true});
});
