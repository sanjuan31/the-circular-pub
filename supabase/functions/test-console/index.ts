const html = String.raw`<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>The Circular Pub · Prueba privada</title>
<style>
:root{color-scheme:dark;font:16px system-ui;background:#111315;color:#e9e6df}
body{max-width:760px;margin:0 auto;padding:24px 16px 60px}
h1{font-weight:500;letter-spacing:.02em}p{line-height:1.5;color:#bdbab3}
.panel{border:1px solid #414447;border-radius:14px;padding:18px;margin:16px 0;background:#191c1f}
input,textarea,button{font:inherit;width:100%;box-sizing:border-box;border-radius:9px;padding:12px;margin:6px 0;background:#24282c;color:#eee;border:1px solid #50565b}
textarea{min-height:100px;resize:vertical}button{cursor:pointer;background:#ded7c8;color:#171717;border:0;font-weight:650}
button.secondary{background:#2d3338;color:#eee;border:1px solid #555}button:disabled{opacity:.45;cursor:wait}
.small{font-size:13px;color:#aaa}.status{white-space:pre-wrap;overflow-wrap:anywhere;color:#c9d6c8}
#chat{display:flex;flex-direction:column;gap:10px}.msg{white-space:pre-wrap;padding:12px;border-radius:10px;background:#252a2e}.user{border-left:3px solid #9caa9b}.assistant{border-left:3px solid #c2ad82}
.hidden{display:none}.row{display:flex;gap:8px}.row>*{flex:1}
a{color:#d9c9a6}
</style>
</head>
<body>
<h1>The Circular Pub</h1>
<p>Consola privada de prueba. Primero iniciás sesión y abrís una sesión. La generación con DeepSeek solo ocurre cuando pulsás «Enviar mensaje» y confirmás el aviso de consumo.</p>
<section class="panel" id="auth">
<h2>Acceso</h2>
<input id="email" type="email" autocomplete="email" placeholder="Tu correo electrónico">
<input id="password" type="password" autocomplete="current-password" placeholder="Contraseña">
<div class="row"><button id="signup">Crear cuenta</button><button id="login" class="secondary">Iniciar sesión</button></div>
<button id="logout" class="secondary hidden">Cerrar sesión</button>
<p class="small" id="authnote">Usá una dirección tuya. No compartas la contraseña con nadie; se envía directamente a Supabase Auth por HTTPS.</p>
</section>
<section class="panel hidden" id="workspace">
<div class="row"><div><strong>Sesión</strong><div class="small" id="sessionid">Todavía no creada</div></div><button id="newsession" class="secondary">Nueva sesión</button></div>
<div id="chat"></div>
<textarea id="message" placeholder="Escribí el primer mensaje para el Pub…" maxlength="20000"></textarea>
<button id="send">Enviar mensaje</button>
<p class="small">Cada envío genera una llamada a DeepSeek y puede consumir saldo. Estimación orientativa de un turno ordinario: alrededor de USD 0,00186 fuera de horario pico, si usa 6.000 tokens de entrada y 1.600 de salida. El costo real depende del uso medido.</p>
</section>
<section class="panel"><strong>Estado</strong><p class="status" id="status">Esperando inicio de sesión.</p></section>
<script type="module">
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const supabase=createClient("https://omeouaazswhsvdhaltqq.supabase.co","sb_publishable_FWEP-63nKV7bB4rn6M_zIw_5Wyq_Me");
const $=id=>document.getElementById(id);
let sessionId=null;
function status(s){$("status").textContent=s}
function showAuth(user){$("workspace").classList.toggle("hidden",!user);$("logout").classList.toggle("hidden",!user);$("signup").disabled=!!user;$("login").disabled=!!user; if(user) status("Sesión autenticada: "+user.email)}
function addMessage(role,content){const el=document.createElement("div");el.className="msg "+(role==="user"?"user":"assistant");el.textContent=(role==="user"?"Vos":"Pub")+"\n"+content;$("chat").append(el)}
async function refresh(){const {data:{session}}=await supabase.auth.getSession();showAuth(session?.user??null)}
$("signup").onclick=async()=>{const email=$("email").value.trim(),password=$("password").value; if(!email||password.length<8){status("Ingresá un correo y una contraseña de al menos 8 caracteres.");return} const {data,error}=await supabase.auth.signUp({email,password});if(error){status("No se pudo crear la cuenta: "+error.message);return} status(data.session?"Cuenta creada e iniciada.":"Cuenta creada. Revisá tu correo para confirmar la dirección y luego iniciá sesión.");await refresh()};
$("login").onclick=async()=>{const {data,error}=await supabase.auth.signInWithPassword({email:$("email").value.trim(),password:$("password").value});if(error){status("No se pudo iniciar sesión: "+error.message);return}showAuth(data.user)};
$("logout").onclick=async()=>{await supabase.auth.signOut();sessionId=null;$("sessionid").textContent="Todavía no creada";$("chat").replaceChildren();await refresh();status("Sesión cerrada.")};
$("newsession").onclick=async()=>{const {data,error}=await supabase.functions.invoke("session-api",{body:{action:"create_session",title:"Prueba del Pub"}});if(error){status("No se pudo crear la sesión: "+error.message);return}sessionId=data.session.id;$("sessionid").textContent=sessionId;$("chat").replaceChildren();status("Sesión creada. Ya podés enviar un primer mensaje.")};
$("send").onclick=async()=>{const content=$("message").value.trim();if(!sessionId){status("Primero creá una sesión.");return}if(!content){status("Escribí un mensaje.");return}if(!window.confirm("Esto enviará una solicitud a DeepSeek y puede consumir saldo de la API. ¿Autorizás esta llamada?"))return;const button=$("send");button.disabled=true;status("Procesando…");try{const {data,error}=await supabase.functions.invoke("conversation-api",{body:{session_id:sessionId,content,idempotency_key:crypto.randomUUID()}});if(error){status("La solicitud falló: "+error.message);return}if(data.user_message)addMessage("user",data.user_message.content);if(data.assistant_message)addMessage("assistant",data.assistant_message.content);$("message").value="";status("Turno: "+data.turn?.status+" · Contexto estimado: "+(data.context?.estimated_input_tokens??"—")+" tokens. "+(data.turn?.replayed?"Respuesta recuperada sin generar otra vez.":"Respuesta guardada."));}catch(e){status("Error: "+e.message)}finally{button.disabled=false}};
supabase.auth.onAuthStateChange((_event,session)=>showAuth(session?.user??null));
await refresh();
</script>
</body></html>`;
Deno.serve((req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
  }});
  if (req.method !== "GET") return new Response("Method not allowed", { status: 405 });
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
});
