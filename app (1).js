const C = window.CONFIG;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (d) => new Date(d).toLocaleString("pt-BR", { timeZone: "America/Fortaleza", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const hoje = () => new Date().toLocaleDateString("sv-SE");
const TIPO_OC = { ligar_antes_morador: "Ligar para o morador antes", proibicao_morador: "Proibição do morador", acesso_negado: "Acesso negado", restricao_judicial: "Restrição judicial", avisar_administracao: "Avisar a administração", proibicao_administrativa: "Proibição administrativa", medida_protetiva: "Medida protetiva de urgência", corretor_unidade: "Corretor da unidade", outros: "Outros" };
const TIPO_REG = { visitante: "Visitante", app_entrega: "App/entrega", morador: "Morador", prestador: "Prestador", concessionaria: "Concessionária", outros: "Outros" };
const LIB_PARA_REG = { visitante: "visitante", prestador: "prestador", entrega: "app_entrega", mudanca: "outros", outros: "outros" };
const TIPO_LIB = { visitante: "Visitante", prestador: "Prestador", entrega: "Entrega", mudanca: "Mudança", outros: "Outros" };

if (!C || C.SUPABASE_URL.startsWith("COLE")) {
  document.body.innerHTML = "<main><h2>Falta configurar</h2><p>Abra o arquivo config.js e preencha a URL e a chave do Supabase.</p></main>";
  throw new Error("config.js não preenchido");
}
const sb = supabase.createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY);
let perfil = null, liberacaoId = null, timer = null, uid = null, canal = null;

function msg(t, ok = false) {
  const m = $("msg"); m.textContent = t; m.className = ok ? "ok" : "bad"; m.hidden = !t;
  if (t) setTimeout(() => (m.hidden = true), 6000);
}
function show(id) {
  ["login", "erro", "porteiro", "morador"].forEach((x) => ($(x).hidden = x !== id));
  $("sair").hidden = id === "login";
}

async function iniciar() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return show("login");
  uid = session.user.id;
  const { data, error } = await sb.from("perfis").select("nome,papel,ativo").eq("id", session.user.id).maybeSingle();
  if (error) {
    $("erro-txt").textContent = "Não foi possível ler o seu perfil (" + (error.code || "sem código") + "): " + error.message;
    return show("erro");
  }
  if (!data || !data.ativo) {
    $("erro-txt").textContent = "Seu usuário ainda não foi liberado pela administração do condomínio.";
    return show("erro");
  }
  perfil = data; $("quem").textContent = data.nome + " (" + data.papel + ")";
  if (data.papel === "morador") await telaMorador(); else await telaPorteiro();
}

$("form-login").onsubmit = async (e) => {
  e.preventDefault();
  const { error } = await sb.auth.signInWithPassword({ email: $("email").value.trim(), password: $("senha").value });
  if (error) return msg("E-mail ou senha incorretos.");
  $("senha").value = ""; iniciar();
};
$("sair").onclick = async () => { uid = null; pararAlarme(); clearInterval(timer); if (canal) { sb.removeChannel(canal); canal = null; } vistas.clear(); pendentes = []; $("popup").hidden = true; atualizarTitulo(0); await sb.auth.signOut(); $("quem").textContent = ""; show("login"); };

/* ---------- PORTEIRO ---------- */
async function telaPorteiro() {
  show("porteiro");
  const { data, error } = await sb.from("unidades").select("id,bloco,apartamento").eq("ativa", true).order("bloco").order("apartamento");
  if (error) msg("Erro ao ler as unidades: " + error.message);
  $("p-unidade").innerHTML = '<option value="">Escolha a unidade</option>' + (data || []).map((u) => `<option value="${u.id}">${esc(u.bloco)}-${esc(u.apartamento)}</option>`).join("");
  await listarHoje();
}

$("p-unidade").onchange = async () => {
  const id = $("p-unidade").value;
  liberacaoId = null; $("p-alerta").hidden = true; $("p-lib").innerHTML = "";
  if (!id) return;
  const [oc, lib] = await Promise.all([
    sb.from("ocorrencias").select("tipo,descricao").eq("unidade_id", id).eq("ativa", true),
    sb.from("liberacoes_vigentes").select("id,nome_visitante,tipo,placa,valida_ate").eq("unidade_id", id)
  ]);
  if (oc.error) msg("Erro ao ler as ocorrências: " + oc.error.message);
  if (lib.error) msg("Erro ao ler as liberações: " + lib.error.message);
  if (oc.data?.length) {
    $("p-alerta").hidden = false;
    $("p-alerta").innerHTML = "<strong>Atenção nesta unidade</strong>" + oc.data.map((o) => `<div>${esc(TIPO_OC[o.tipo] || o.tipo)}${o.descricao ? ": " + esc(o.descricao) : ""}</div>`).join("");
  }
  if (lib.data?.length) {
    $("p-lib").innerHTML = "<h3>Liberações válidas (toque para usar)</h3>" + lib.data.map((l) =>
      `<button type="button" class="lib" data-id="${l.id}" data-nome="${esc(l.nome_visitante)}" data-tipo="${l.tipo}" data-placa="${esc(l.placa || "")}">${esc(l.nome_visitante)} · ${esc(TIPO_LIB[l.tipo] || l.tipo)}${l.placa ? " · " + esc(l.placa) : ""}<small>válida até ${fmt(l.valida_ate)}</small></button>`).join("");
  }
};

$("p-lib").onclick = (e) => {
  const b = e.target.closest(".lib"); if (!b) return;
  liberacaoId = b.dataset.id;
  $("p-nome").value = b.dataset.nome; $("p-placa").value = b.dataset.placa;
  $("p-tipo").value = LIB_PARA_REG[b.dataset.tipo] || "visitante";
  msg("Liberação selecionada: " + b.dataset.nome, true);
};

$("form-entrada").onsubmit = async (e) => {
  e.preventDefault();
  const temLib = !!$("p-lib").querySelector(".lib"), usouLib = !!liberacaoId;
  const aviso = () => (temLib && !usouLib)
    ? msg("Entrada registrada SEM escolher a liberação: o morador não será avisado.")
    : msg(usouLib ? "Entrada registrada. O morador foi avisado." : "Entrada registrada.", true);
  const { data, error } = await sb.from("registros_entrada").insert({
    unidade_id: $("p-unidade").value || null, tipo: $("p-tipo").value,
    nome: $("p-nome").value.trim() || null, observacao: $("p-obs").value.trim() || null, liberacao_id: liberacaoId
  }).select("id").single();
  if (error) return msg("Não foi possível registrar: " + error.message);
  const placa = $("p-placa").value.trim();
  if (placa) {
    const r = await sb.from("veiculos_registro").insert({ registro_id: data.id, tipo_veiculo: $("p-veiculo").value, placa });
    if (r.error) msg("Entrada salva, mas a placa não: " + r.error.message);
    else aviso();
  } else aviso();
  e.target.reset(); liberacaoId = null; $("p-lib").innerHTML = ""; $("p-alerta").hidden = true;
  listarHoje();
};

async function listarHoje() {
  const ini = new Date(); ini.setHours(0, 0, 0, 0);
  const { data, error } = await sb.from("registros_entrada")
    .select("id,tipo,nome,entrada_em,saida_em,unidades(bloco,apartamento),veiculos_registro(placa)")
    .eq("cancelado", false).gte("entrada_em", ini.toISOString()).order("entrada_em", { ascending: false }).limit(100);
  if (error) return msg("Erro ao carregar os registros: " + error.message);
  $("lista").innerHTML = data.length ? data.map((r) => {
    const v = Array.isArray(r.veiculos_registro) ? r.veiculos_registro[0] : r.veiculos_registro;
    const un = r.unidades ? `${esc(r.unidades.bloco)}-${esc(r.unidades.apartamento)}` : "sem unidade";
    return `<li class="${r.saida_em ? "fim" : ""}"><div>${esc(r.nome || TIPO_REG[r.tipo])} · ${un}<small>${esc(TIPO_REG[r.tipo])}${v?.placa ? " · " + esc(v.placa) : ""} · entrada ${fmt(r.entrada_em)}${r.saida_em ? " · saída " + fmt(r.saida_em) : ""}</small></div>${r.saida_em ? "" : `<button class="sec" data-saida="${r.id}">Saída</button>`}</li>`;
  }).join("") : '<li class="vazio">Nenhum registro hoje.</li>';
}
$("lista").onclick = async (e) => {
  const b = e.target.closest("[data-saida]"); if (!b) return;
  const { error } = await sb.from("registros_entrada").update({ saida_em: new Date().toISOString() }).eq("id", b.dataset.saida);
  if (error) return msg("Não foi possível registrar a saída: " + error.message);
  listarHoje();
};

/* ---------- MORADOR ---------- */
async function telaMorador() {
  show("morador");
  $("m-de").value = $("m-ate").value = hoje();
  const { data } = await sb.from("moradores_unidades").select("unidade_id,unidades(bloco,apartamento)");
  $("m-unidade").innerHTML = (data || []).map((m) => `<option value="${m.unidade_id}">${esc(m.unidades?.bloco)}-${esc(m.unidades?.apartamento)}</option>`).join("");
  if (!data?.length) msg("Seu usuário ainda não está vinculado a uma unidade. Fale com a administração.");
  await Promise.all([listarLiberacoes(), listarNotif()]);
  clearInterval(timer); timer = setInterval(listarNotif, 30000);
  if (canal) sb.removeChannel(canal);
  canal = sb.channel("avisos-" + uid)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "notificacoes", filter: "usuario_id=eq." + uid }, () => listarNotif())
    .subscribe();
}

$("form-lib").onsubmit = async (e) => {
  e.preventDefault();
  const de = $("m-de").value, ate = $("m-ate").value;
  if (ate < de) return msg("O último dia não pode ser antes do primeiro.");
  const { error } = await sb.from("liberacoes").insert({
    unidade_id: $("m-unidade").value, tipo: $("m-tipo").value, nome_visitante: $("m-nome").value.trim(),
    placa: $("m-placa").value.trim() || null, observacao: $("m-obs").value.trim() || null,
    valida_de: new Date(de + "T00:00:00-03:00").toISOString(), valida_ate: new Date(ate + "T23:59:59-03:00").toISOString(),
    uso_unico: $("m-unico").checked
  });
  if (error) return msg("Não foi possível salvar: " + error.message);
  msg("Liberação salva. O porteiro já consegue vê-la.", true);
  e.target.reset(); $("m-de").value = $("m-ate").value = hoje(); $("m-unico").checked = true;
  listarLiberacoes();
};

async function listarLiberacoes() {
  const { data, error } = await sb.from("liberacoes").select("id,nome_visitante,tipo,valida_de,valida_ate,status,uso_unico,unidades(bloco,apartamento),registros_entrada(id,cancelado,entrada_em)").order("criada_em", { ascending: false }).limit(30);
  if (error) return msg("Erro ao carregar as liberações: " + error.message);
  $("libs").innerHTML = data.length ? data.map((l) => {
    const entradas = (l.registros_entrada || []).filter((x) => !x.cancelado), usada = l.uso_unico && entradas.length > 0, venceu = new Date(l.valida_ate) < new Date(), ativa = l.status === "ativa" && !venceu && !usada;
    return `<li class="${ativa ? "" : "fim"}"><div>${esc(l.nome_visitante)} · ${esc(TIPO_LIB[l.tipo])}<small>${esc(l.unidades?.bloco)}-${esc(l.unidades?.apartamento)} · ${fmt(l.valida_de)} até ${fmt(l.valida_ate)} · ${l.status === "cancelada" ? "cancelada" : entradas.length ? "chegou " + fmt(entradas[0].entrada_em) : venceu ? "vencida" : "ativa"}</small></div>${ativa ? `<button class="sec" data-cancelar="${l.id}">Cancelar</button>` : ""}</li>`;
  }).join("") : '<li class="vazio">Você ainda não criou liberações.</li>';
}
$("libs").onclick = async (e) => {
  const b = e.target.closest("[data-cancelar]"); if (!b) return;
  const { error } = await sb.from("liberacoes").update({ status: "cancelada" }).eq("id", b.dataset.cancelar);
  if (error) return msg("Não foi possível cancelar: " + error.message);
  listarLiberacoes();
};

/* ---------- ALERTAS DO MORADOR (pop-up, som, vibração, título) ---------- */
let ctx = null, somLigado = false, pendentes = [], piscar = null;
const vistas = new Set();
try { somLigado = localStorage.getItem("somLigado") === "1"; } catch (e) {}
function iniciarAudio() {
  try { ctx = ctx || new (window.AudioContext || window.webkitAudioContext)(); if (ctx.state === "suspended") ctx.resume(); } catch (e) {}
}
document.addEventListener("pointerdown", () => { if (somLigado) iniciarAudio(); }, { once: true });
function rotuloSom() { $("som").textContent = somLigado ? "🔔 Som ligado (toque para desligar)" : "🔕 Ativar alertas sonoros"; }
function tocar() {
  if (!somLigado || !ctx) return;
  if (ctx.state === "suspended") ctx.resume();
  [[880, 0], [1175, 0.2], [880, 0.4], [1175, 0.6], [1319, 0.8]].forEach(([f, t]) => {
    const o = ctx.createOscillator(), g = ctx.createGain(), i = ctx.currentTime + t;
    o.type = "sine"; o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, i); g.gain.exponentialRampToValueAtTime(0.5, i + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, i + 0.17);
    o.connect(g); g.connect(ctx.destination); o.start(i); o.stop(i + 0.19);
  });
}
$("som").onclick = () => {
  somLigado = !somLigado;
  try { localStorage.setItem("somLigado", somLigado ? "1" : "0"); } catch (e) {}
  if (somLigado) { iniciarAudio(); tocar(); }
  rotuloSom();
};
rotuloSom();
function atualizarTitulo(n) {
  clearInterval(piscar); document.title = n ? `(${n}) Portaria` : "Portaria";
  if (n) { let alt = false; piscar = setInterval(() => { alt = !alt; document.title = alt ? "🔔 Nova chegada!" : `(${n}) Portaria`; }, 1200); }
}
const INTERVALO_SEGUNDOS = 3; // de quanto em quanto tempo o som e a vibração se repetem
const ALARME_SEGUNDOS = 60; // por quanto tempo o som e a vibração se repetem (até o morador tocar em Ok)
let alarme = null;
function vibrar() { if (navigator.vibrate) navigator.vibrate([400, 150, 400, 150, 400, 150, 800]); }
function pararAlarme() { clearInterval(alarme); alarme = null; if (navigator.vibrate) navigator.vibrate(0); }
function dispararAlarme() {
  pararAlarme(); tocar(); vibrar();
  let n = 1;
  alarme = setInterval(() => { if (++n > ALARME_SEGUNDOS / INTERVALO_SEGUNDOS) return pararAlarme(); tocar(); vibrar(); }, INTERVALO_SEGUNDOS * 1000);
}
function anunciar(novas) {
  pendentes = pendentes.concat(novas);
  const n = pendentes[pendentes.length - 1];
  $("popup-titulo").textContent = n.titulo;
  $("popup-msg").textContent = (n.mensagem || "") + (pendentes.length > 1 ? " (+" + (pendentes.length - 1) + " aviso(s) novo(s))" : "");
  $("popup").hidden = false; $("popup-ok").focus();
  dispararAlarme();
}
$("popup-ok").onclick = async () => {
  pararAlarme();
  const ids = pendentes.map((n) => n.id); pendentes = []; $("popup").hidden = true;
  await sb.from("notificacoes").update({ lida: true }).in("id", ids);
  listarNotif();
};

async function listarNotif() {
  const { data, error } = await sb.from("notificacoes").select("id,titulo,mensagem,lida,criada_em").order("criada_em", { ascending: false }).limit(15);
  if (error) return msg("Erro ao ler os avisos: " + error.message);
  $("notifs").innerHTML = data?.length ? data.map((n) =>
    `<li class="${n.lida ? "" : "novo"}"><div>${esc(n.titulo)}<small>${esc(n.mensagem)} · ${fmt(n.criada_em)}</small></div>${n.lida ? "" : `<button class="sec" data-lida="${n.id}">Ok</button>`}</li>`).join("") : '<li class="vazio">Nenhum aviso por enquanto.</li>';
  const naoLidas = (data || []).filter((n) => !n.lida), novas = naoLidas.filter((n) => !vistas.has(n.id));
  atualizarTitulo(naoLidas.length);
  novas.forEach((n) => vistas.add(n.id));
  if (novas.length) anunciar(novas);
}
$("notifs").onclick = async (e) => {
  const b = e.target.closest("[data-lida]"); if (!b) return;
  await sb.from("notificacoes").update({ lida: true }).eq("id", b.dataset.lida);
  listarNotif();
};

// Se outra aba entrar com outro usuário, esta aba recarrega, para não usar a sessão errada.
sb.auth.onAuthStateChange((evento, sessao) => {
  if (!uid) return;
  if (evento === "SIGNED_OUT" || (sessao && sessao.user.id !== uid)) location.reload();
});

iniciar();
