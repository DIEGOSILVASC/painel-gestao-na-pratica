/* Painel Gestão na Prática (v0) — OTIMIZE Soluções
   HTML + JS puro, falando com o Supabase (login, banco e armazenamento).
   Toda regra de acesso mora no banco (RLS); o que a tela esconde é só conveniência. */
(function () {
  "use strict";

  var db = window.supabase.createClient(window.PAINEL.url, window.PAINEL.key);
  var app = document.getElementById("app");
  var S = { perfil: null, empresa: null, carregando: true, recuperando: false };

  // ---------- utilidades ----------
  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  var TZ = "America/Sao_Paulo";
  function dataCurta(iso) {
    var d = new Date(iso);
    return {
      dia: d.toLocaleString("pt-BR", { timeZone: TZ, day: "2-digit" }),
      mes: d.toLocaleString("pt-BR", { timeZone: TZ, month: "short" }).replace(".", ""),
      longa: d.toLocaleString("pt-BR", { timeZone: TZ, weekday: "long", day: "2-digit", month: "long", year: "numeric" }),
      hora: d.toLocaleString("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit" })
    };
  }
  function dataBR(yyyy_mm_dd) {
    if (!yyyy_mm_dd) return "";
    var p = String(yyyy_mm_dd).split("-");
    return p[2] + "/" + p[1] + "/" + p[0];
  }
  function hojeISO() {
    return new Date().toLocaleDateString("sv-SE", { timeZone: TZ }); // AAAA-MM-DD
  }
  function ehAdmin() { return S.perfil && S.perfil.papel === "administrador"; }
  function aviso(tipo, texto) { return '<div class="msg ' + tipo + '">' + esc(texto) + "</div>"; }
  function opcoes(lista, valorAtual, rotulo) {
    return lista.map(function (x) {
      return '<option value="' + esc(x.id) + '"' + (x.id === valorAtual ? " selected" : "") + ">" + esc(rotulo(x)) + "</option>";
    }).join("");
  }
  function nomeArquivoSeguro(nome) {
    return nome.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9._-]+/g, "_");
  }
  var STATUS_TAREFA = { pendente: "Pendente", em_andamento: "Em andamento", concluida: "Concluída" };

  // ---------- sessão ----------
  async function carregarPerfil() {
    S.perfil = null; S.empresa = null;
    var u = await db.auth.getUser();
    if (!u.data || !u.data.user) return;
    var r = await db.from("perfis").select("*").eq("id", u.data.user.id).maybeSingle();
    S.perfil = r.data;
    if (S.perfil && S.perfil.empresa_id) {
      var e = await db.from("empresas").select("*").eq("id", S.perfil.empresa_id).maybeSingle();
      S.empresa = e.data;
    }
  }
  function acessoLiberado() {
    if (!S.perfil || !S.perfil.ativo) return false;
    if (ehAdmin()) return true;
    return !!(S.empresa && S.empresa.status === "ativa");
  }

  // ---------- telas de entrada ----------
  function telaLogin(msg) {
    app.innerHTML =
      '<div class="login"><div class="caixa">' +
      '<img src="logo-otimize.png" alt="OTIMIZE Soluções e Treinamentos">' +
      "<h1>Painel Gestão na Prática</h1>" +
      '<p class="muted small" style="text-align:center">Acesso exclusivo das empresas participantes.</p>' +
      (msg ? aviso("erro", msg) : "") +
      '<form id="f-login"><label for="email">E-mail</label><input id="email" type="email" autocomplete="username" required>' +
      '<label for="senha">Senha</label><input id="senha" type="password" autocomplete="current-password" required>' +
      '<div style="margin-top:16px"><button class="btn" style="width:100%" type="submit">Entrar</button></div></form>' +
      '<p class="small" style="text-align:center;margin-top:14px"><a href="#" id="esqueci">Esqueci minha senha</a></p>' +
      "</div></div>";
    document.getElementById("f-login").onsubmit = async function (ev) {
      ev.preventDefault();
      var r = await db.auth.signInWithPassword({
        email: document.getElementById("email").value.trim(),
        password: document.getElementById("senha").value
      });
      if (r.error) return telaLogin("E-mail ou senha incorretos.");
      await iniciar();
    };
    document.getElementById("esqueci").onclick = async function (ev) {
      ev.preventDefault();
      var email = document.getElementById("email").value.trim();
      if (!email) return telaLogin("Digite seu e-mail e clique de novo em “Esqueci minha senha”.");
      await db.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
      telaLogin("");
      app.querySelector("form").insertAdjacentHTML("beforebegin", aviso("ok", "Se o e-mail estiver cadastrado, você receberá um link para criar uma nova senha."));
    };
  }

  function telaNovaSenha() {
    app.innerHTML =
      '<div class="login"><div class="caixa"><img src="logo-otimize.png" alt="OTIMIZE">' +
      "<h1>Criar nova senha</h1>" +
      '<form id="f-nova"><label for="n1">Nova senha (mínimo 8 caracteres)</label><input id="n1" type="password" minlength="8" autocomplete="new-password" required>' +
      '<div style="margin-top:16px"><button class="btn" style="width:100%" type="submit">Salvar senha</button></div><div id="nm"></div></form></div></div>';
    document.getElementById("f-nova").onsubmit = async function (ev) {
      ev.preventDefault();
      var r = await db.auth.updateUser({ password: document.getElementById("n1").value });
      if (r.error) { document.getElementById("nm").innerHTML = aviso("erro", "Não foi possível salvar: " + r.error.message); return; }
      history.replaceState(null, "", location.pathname);
      S.recuperando = false;
      await iniciar();
    };
  }

  function telaSemAcesso() {
    var motivo = !S.perfil
      ? "Seu usuário ainda não foi liberado. Fale com a OTIMIZE: falecom@otimizesolucoes.com.br."
      : !S.perfil.ativo || (S.empresa && S.empresa.status === "cancelada")
        ? "O acesso a este painel está encerrado. Em caso de dúvida, escreva para falecom@otimizesolucoes.com.br."
        : "Seu usuário ainda não está vinculado a uma empresa. Fale com a OTIMIZE: falecom@otimizesolucoes.com.br.";
    app.innerHTML =
      '<div class="login"><div class="caixa"><img src="logo-otimize.png" alt="OTIMIZE">' +
      "<h1>Acesso não liberado</h1><p>" + esc(motivo) + '</p><button class="btn sec" id="sair">Sair</button></div></div>';
    document.getElementById("sair").onclick = sair;
  }

  async function sair() {
    await db.auth.signOut();
    S.perfil = null; S.empresa = null;
    telaLogin("");
  }

  // ---------- estrutura e rotas ----------
  var ROTAS_PART = [["inicio", "Início"], ["calendario", "Calendário"], ["modulos", "Módulos"], ["diagnostico", "Diagnóstico"], ["plano", "Plano de ação"], ["financeiro", "OTIMIZE Controle"]];
  var ROTAS_ADMIN = ROTAS_PART.concat([["empresas", "Empresas e usuários"], ["resumo", "Resumo da turma"]]);

  function moldura(rotaAtual) {
    var rotas = ehAdmin() ? ROTAS_ADMIN : ROTAS_PART;
    var quem = ehAdmin() ? "Administrador · " + esc(S.perfil.nome || S.perfil.email) : esc(S.empresa ? S.empresa.nome : "");
    app.innerHTML =
      '<header class="top"><div class="top-inner"><img src="logo-otimize-branca.png" alt="OTIMIZE">' +
      '<span class="grow"></span><span class="quem">' + quem + '</span><button class="btn sec peq" id="sair">Sair</button></div></header>' +
      '<nav class="menu"><div class="inner">' +
      rotas.map(function (r) {
        return '<a href="#/' + r[0] + '" class="' + (r[0] === rotaAtual ? "ativo " : "") + (r[0] === "financeiro" ? "destaque" : "") + '">' + r[1] + "</a>";
      }).join("") + "</div></nav><main id=\"conteudo\"></main>";
    document.getElementById("sair").onclick = sair;
    return document.getElementById("conteudo");
  }

  async function rotear() {
    if (!/^#\/financeiro\/completo/.test(location.hash)) document.body.classList.remove("fin-cheia");
    if (!acessoLiberado()) return;
    var h = (location.hash || "#/inicio").replace(/^#\//, "").split("/");
    var rota = h[0] || "inicio", arg = h[1];
    var permitidas = (ehAdmin() ? ROTAS_ADMIN : ROTAS_PART).map(function (r) { return r[0]; }).concat(["modulo"]);
    if (permitidas.indexOf(rota) < 0) rota = "inicio";
    var el = moldura(rota === "modulo" ? "modulos" : rota);
    el.innerHTML = '<p class="muted">Carregando…</p>';
    try {
      var telas = { inicio: vInicio, calendario: vCalendario, modulos: vModulos, modulo: vModulo, diagnostico: vDiagnostico, plano: vPlano, financeiro: vFinanceiro, empresas: vEmpresas, resumo: vResumo };
      await telas[rota](el, arg);
    } catch (e) {
      el.innerHTML = aviso("erro", "Algo deu errado ao carregar esta tela. Atualize a página e tente de novo. (" + (e && e.message ? e.message : e) + ")");
    }
  }

  // ---------- Financeiro (mini ERP): telas em financeiro.js ----------
  window.PainelApp = { db: db, S: S, esc: esc, aviso: aviso, opcoes: opcoes, hojeISO: hojeISO, ehAdmin: ehAdmin };
  async function vFinanceiro(el, arg) {
    if (!window.PainelFinanceiro) { el.innerHTML = aviso("erro", "O módulo financeiro não carregou. Atualize a página."); return; }
    await window.PainelFinanceiro.montar(el, arg);
  }

  // ---------- Início ----------
  async function vInicio(el) {
    var agora = new Date().toISOString();
    var enc = await db.from("encontros").select("*").gte("data_hora", agora).order("data_hora").limit(3);
    var tarefasQ = db.from("tarefas").select("*, empresas(nome)").neq("status", "concluida").order("prazo", { nullsFirst: false }).limit(50);
    var tar = await tarefasQ;
    var hoje = hojeISO();
    var tarefas = tar.data || [];
    var atrasadas = tarefas.filter(function (t) { return t.prazo && t.prazo < hoje; }).length;

    var html = "<h1>" + (ehAdmin() ? "Visão geral" : "Olá, " + esc(S.empresa.nome)) + "</h1>";
    html += '<div class="grid">';
    html += '<div class="card"><h3>Próximo encontro</h3>';
    if (enc.data && enc.data.length) {
      var p = enc.data[0], d = dataCurta(p.data_hora);
      html += '<span class="etiqueta ' + esc(p.tipo) + '">' + esc(p.tipo) + "</span>" +
        '<p style="margin-top:8px"><b>' + esc(d.longa) + "</b><br>às " + esc(d.hora) + " · Google Meet</p>";
    } else html += '<p class="muted">Nenhum encontro agendado.</p>';
    html += "</div>";
    html += '<div class="card"><h3>Tarefas pendentes</h3><div class="kpi">' + tarefas.length + "</div>" +
      '<p class="muted small">' + (atrasadas ? atrasadas + " em atraso" : "nenhuma em atraso") + ' · <a href="#/plano">ver plano de ação</a></p></div>';
    html += "</div>";
    if (!ehAdmin() && S.empresa) {
      html += '<div class="card"><h3>Comece por aqui</h3><p>1) Responda o <a href="#/diagnostico">diagnóstico</a>. 2) Veja o <a href="#/calendario">calendário</a> dos encontros. 3) Acompanhe suas tarefas no <a href="#/plano">plano de ação</a>.</p></div>';
    }
    el.innerHTML = html;
  }

  // ---------- Calendário e gravações ----------
  async function vCalendario(el) {
    var r = await db.from("encontros").select("*, empresas(nome)").order("data_hora");
    var lista = r.data || [];
    var empresas = [];
    if (ehAdmin()) { var e = await db.from("empresas").select("id,nome").order("nome"); empresas = e.data || []; }
    var agora = Date.now();
    var html = "<h1>Calendário e gravações</h1>";
    html += '<div class="card">';
    if (!lista.length) html += '<div class="vazio">Nenhum encontro cadastrado.</div>';
    lista.forEach(function (x) {
      var d = dataCurta(x.data_hora), passou = new Date(x.data_hora).getTime() < agora;
      html += '<div class="item"><div class="data-bloco"><b>' + esc(d.dia) + "</b><span>" + esc(d.mes) + '</span></div><div class="corpo">' +
        '<span class="etiqueta ' + esc(x.tipo) + '">' + esc(x.tipo) + "</span> " +
        (x.empresas && ehAdmin() ? '<span class="muted small">' + esc(x.empresas.nome) + "</span>" : "") +
        "<div>" + esc(d.longa) + " · " + esc(d.hora) + "</div>";
      if (x.link_gravacao) html += '<div class="small"><a href="' + esc(x.link_gravacao) + '" target="_blank" rel="noopener noreferrer">▶ Assistir à gravação</a></div>';
      else if (passou && !ehAdmin()) html += '<div class="small muted">Gravação ainda não disponível.</div>';
      if (ehAdmin()) {
        html += '<div class="linha" style="margin-top:6px"><input data-grav="' + esc(x.id) + '" placeholder="Link privado da gravação" value="' + esc(x.link_gravacao || "") + '">' +
          '<button class="btn sec peq fixo" data-salvar-grav="' + esc(x.id) + '">Salvar link</button></div>';
      }
      html += "</div></div>";
    });
    html += "</div>";
    if (ehAdmin()) {
      html += '<div class="card"><h3>Agendar encontro individual</h3><form id="f-ind"><div class="linha">' +
        '<div><label>Empresa</label><select id="i-emp" required>' + opcoes(empresas, "", function (x) { return x.nome; }) + "</select></div>" +
        '<div><label>Data e hora (Brasília)</label><input id="i-data" type="datetime-local" required></div>' +
        '<div class="fixo"><button class="btn" type="submit">Agendar</button></div></div></form><div id="i-msg"></div></div>';
    }
    el.innerHTML = html;
    if (!ehAdmin()) return;
    el.querySelectorAll("[data-salvar-grav]").forEach(function (b) {
      b.onclick = async function () {
        var id = b.getAttribute("data-salvar-grav");
        var v = el.querySelector('[data-grav="' + id + '"]').value.trim();
        if (v && !/^https:\/\//i.test(v)) return alert("O link da gravação precisa começar com https://");
        var u = await db.from("encontros").update({ link_gravacao: v || null }).eq("id", id);
        if (u.error) return alert("Erro ao salvar: " + u.error.message);
        b.textContent = "Salvo ✓"; setTimeout(function () { b.textContent = "Salvar link"; }, 1500);
      };
    });
    var f = document.getElementById("f-ind");
    if (f) f.onsubmit = async function (ev) {
      ev.preventDefault();
      var dt = document.getElementById("i-data").value; // local, interpretado como Brasília
      var turma = await db.from("turmas").select("id").order("data_inicio").limit(1).maybeSingle();
      var ins = await db.from("encontros").insert({
        tipo: "individual", empresa_id: document.getElementById("i-emp").value,
        data_hora: dt + ":00-03:00", turma_id: turma.data ? turma.data.id : null
      });
      if (ins.error) return (document.getElementById("i-msg").innerHTML = aviso("erro", ins.error.message));
      rotear();
    };
  }

  // ---------- Módulos e materiais ----------
  async function vModulos(el) {
    var r = await db.from("modulos").select("*").order("numero");
    var html = "<h1>Módulos</h1><div class=\"grid\">";
    (r.data || []).forEach(function (m) {
      html += '<a class="card" style="text-decoration:none;display:block" href="#/modulo/' + esc(m.id) + '">' +
        '<span class="etiqueta">Módulo ' + String(m.numero).padStart(2, "0") + " · " + esc(m.meses_cobertos || "") + "</span>" +
        '<h3 style="margin-top:10px">' + esc(m.titulo) + "</h3></a>";
    });
    el.innerHTML = html + "</div>";
  }

  async function vModulo(el, id) {
    var m = await db.from("modulos").select("*").eq("id", id).maybeSingle();
    if (!m.data) { el.innerHTML = aviso("erro", "Módulo não encontrado."); return; }
    var mat = await db.from("materiais").select("*").eq("modulo_id", id).order("ordem").order("titulo");
    var lista = mat.data || [];
    var html = '<p><a href="#/modulos">← Todos os módulos</a></p><h1>Módulo ' + String(m.data.numero).padStart(2, "0") + ": " + esc(m.data.titulo) + "</h1>" +
      '<p class="muted">' + esc(m.data.meses_cobertos || "") + "</p><div class=\"card\"><h3>Materiais para baixar</h3>";
    if (!lista.length) html += '<div class="vazio">Os materiais deste módulo serão liberados ao longo do programa.</div>';
    lista.forEach(function (x) {
      html += '<div class="item"><div class="corpo"><b>' + esc(x.titulo) + "</b>" +
        (ehAdmin() ? ' <span class="etiqueta ' + (x.publicado ? "ok" : "alerta") + '">' + (x.publicado ? "publicado" : "rascunho") + "</span>" : "") +
        '</div><div>' +
        (x.link_externo ? '<a class="btn peq" href="' + esc(x.link_externo) + '" target="_blank" rel="noopener">Abrir no Drive</a>' :
          '<button class="btn peq" data-baixar="' + esc(x.caminho_storage || "") + '"' + (x.caminho_storage ? "" : " disabled") + ">Baixar</button>") +
        (ehAdmin() ? ' <button class="btn sec peq" data-pub="' + esc(x.id) + '" data-val="' + (x.publicado ? "0" : "1") + '">' + (x.publicado ? "Despublicar" : "Publicar") + "</button>" +
          ' <button class="btn sec peq" data-del-mat="' + esc(x.id) + '">Excluir</button>' : "") +
        "</div></div>";
    });
    html += "</div>";
    if (ehAdmin()) {
      html += '<div class="card"><h3>Adicionar material</h3><form id="f-mat"><div class="linha">' +
        '<div><label>Título</label><input id="m-tit" required></div>' +
        '<div><label>Arquivo do seu computador</label><input id="m-arq" type="file"></div>' +
        '<div><label>ou link do Google Drive</label><input id="m-link" type="url" placeholder="https://drive.google.com/..."></div>' +
        '<div class="fixo"><button class="btn" type="submit">Enviar</button></div></div></form>' +
        '<p class="muted small">O arquivo vai para o armazenamento privado; o link do Drive é apenas guardado (compartilhe o arquivo no Drive com quem for abrir). Entra como rascunho e só aparece para as empresas depois de publicado.</p><div id="m-msg"></div></div>';
    }
    el.innerHTML = html;

    el.querySelectorAll("[data-baixar]").forEach(function (b) {
      b.onclick = async function () {
        var s = await db.storage.from("materiais").createSignedUrl(b.getAttribute("data-baixar"), 120);
        if (s.error) return alert("Não foi possível gerar o link: " + s.error.message);
        window.open(s.data.signedUrl, "_blank", "noopener");
      };
    });
    if (!ehAdmin()) return;
    el.querySelectorAll("[data-pub]").forEach(function (b) {
      b.onclick = async function () {
        await db.from("materiais").update({ publicado: b.getAttribute("data-val") === "1" }).eq("id", b.getAttribute("data-pub"));
        rotear();
      };
    });
    el.querySelectorAll("[data-del-mat]").forEach(function (b) {
      b.onclick = async function () {
        if (!confirm("Excluir este material? O arquivo também será apagado.")) return;
        var id2 = b.getAttribute("data-del-mat");
        var linha = lista.filter(function (x) { return x.id === id2; })[0];
        if (linha && linha.caminho_storage) await db.storage.from("materiais").remove([linha.caminho_storage]);
        await db.from("materiais").delete().eq("id", id2);
        rotear();
      };
    });
    document.getElementById("f-mat").onsubmit = async function (ev) {
      ev.preventDefault();
      var msg = document.getElementById("m-msg");
      var arq = document.getElementById("m-arq").files[0];
      var link = document.getElementById("m-link").value.trim();
      if (!arq && !link) return (msg.innerHTML = aviso("erro", "Escolha um arquivo ou cole um link do Google Drive."));
      if (arq && link) return (msg.innerHTML = aviso("erro", "Use só uma das opções: arquivo ou link."));
      if (link && !/^https:\/\/(drive|docs)\.google\.com\//i.test(link)) return (msg.innerHTML = aviso("erro", "O link precisa começar com https://drive.google.com/ ou https://docs.google.com/."));
      var caminho = null;
      if (arq) {
        caminho = id + "/" + Date.now() + "-" + nomeArquivoSeguro(arq.name);
        var up = await db.storage.from("materiais").upload(caminho, arq);
        if (up.error) return (msg.innerHTML = aviso("erro", "Falha no envio: " + up.error.message));
      }
      var ins = await db.from("materiais").insert({
        modulo_id: id, titulo: document.getElementById("m-tit").value.trim(), caminho_storage: caminho, link_externo: link || null, ordem: lista.length + 1, publicado: false
      });
      if (ins.error) return (document.getElementById("m-msg").innerHTML = aviso("erro", ins.error.message));
      rotear();
    };
  }

  // ---------- Diagnóstico ----------
  var NIVEIS = ["Não faço", "Faço de forma informal", "Faço com planilha ou sistema", "Faço e uso para decidir"];

  function campoPergunta(q, valor, somenteLeitura) {
    var dis = somenteLeitura ? " disabled" : "";
    var t = q.tipo_resposta || "texto";
    if (t === "escala") {
      return '<fieldset class="escala" data-q="' + esc(q.id) + '" data-tipo="escala"' + dis + ">" +
        NIVEIS.map(function (n, i) {
          var v = String(i + 1);
          return '<label class="opc"><input type="radio" name="r-' + esc(q.id) + '" value="' + v + '"' + (valor === v ? " checked" : "") + dis + "> " + esc(n) + "</label>";
        }).join("") + "</fieldset>";
    }
    if (t === "escolha") {
      var ops = Array.isArray(q.opcoes) ? q.opcoes : [];
      return '<select data-q="' + esc(q.id) + '" data-tipo="escolha"' + dis + '><option value="">— selecione —</option>' +
        ops.map(function (o) { return '<option value="' + esc(o) + '"' + (valor === o ? " selected" : "") + ">" + esc(o) + "</option>"; }).join("") + "</select>";
    }
    return '<textarea data-q="' + esc(q.id) + '" data-tipo="texto"' + (somenteLeitura ? " readonly" : "") + ">" + esc(valor || "") + "</textarea>";
  }

  function lerCampo(c) {
    if (c.getAttribute("data-tipo") === "escala") {
      var marcado = c.querySelector("input:checked");
      return marcado ? marcado.value : "";
    }
    return (c.value || "").trim();
  }

  // Nota por bloco = média (1 a 4) das respostas em escala. Só o administrador vê.
  function notasPorBloco(perguntas, respostas) {
    var blocos = {}, ordem = [];
    perguntas.forEach(function (q) {
      if (q.tipo_resposta !== "escala") return;
      if (!blocos[q.bloco]) { blocos[q.bloco] = { total: 0, soma: 0, resp: 0 }; ordem.push(q.bloco); }
      blocos[q.bloco].total++;
      var v = parseInt(respostas[q.id], 10);
      if (v >= 1 && v <= 4) { blocos[q.bloco].soma += v; blocos[q.bloco].resp++; }
    });
    return ordem.map(function (nome) {
      var b = blocos[nome];
      return { bloco: nome, total: b.total, resp: b.resp, nota: b.resp ? b.soma / b.resp : null };
    });
  }

  async function vDiagnostico(el) {
    var perg = await db.from("diagnostico_perguntas").select("*").order("ordem");
    var perguntas = perg.data || [];
    var empresas = [], empId = null;
    if (ehAdmin()) {
      var e = await db.from("empresas").select("id,nome").order("nome");
      empresas = e.data || [];
      empId = sessionStorage.getItem("diag_emp") || (empresas[0] && empresas[0].id) || null;
      if (empId && !empresas.some(function (x) { return x.id === empId; })) empId = empresas[0] ? empresas[0].id : null;
    } else empId = S.empresa.id;

    var resp = empId ? await db.from("diagnostico_respostas").select("*").eq("empresa_id", empId) : { data: [] };
    var porPergunta = {};
    (resp.data || []).forEach(function (x) { porPergunta[x.pergunta_id] = x.resposta; });

    var html = "<h1>Diagnóstico</h1>";
    if (ehAdmin()) {
      html += '<div class="card"><label>Empresa</label><select id="d-emp">' + opcoes(empresas, empId, function (x) { return x.nome; }) + "</select></div>";
      var notas = notasPorBloco(perguntas, porPergunta);
      if (notas.length) {
        var comNota = notas.filter(function (n) { return n.nota !== null; }).sort(function (a, b) { return a.nota - b.nota; });
        var prioridades = comNota.slice(0, 2).map(function (n) { return n.bloco; });
        html += '<div class="card"><h3>Nota por bloco (1 a 4)</h3><p class="muted small">Média das respostas em escala. Os blocos mais baixos viram a pauta do primeiro individual.</p>' +
          '<div class="tabela-rolagem"><table><thead><tr><th>Bloco</th><th>Nota</th><th>Respondidas</th><th></th></tr></thead><tbody>' +
          notas.map(function (n) {
            var pct = n.nota ? Math.round((n.nota / 4) * 100) : 0;
            return "<tr><td>" + esc(n.bloco) + "</td><td>" + (n.nota !== null ? n.nota.toFixed(1).replace(".", ",") : "—") + "</td><td>" + n.resp + " de " + n.total + "</td><td>" +
              '<div class="barra"><span style="width:' + pct + '%"></span></div>' +
              (prioridades.indexOf(n.bloco) >= 0 && comNota.length > 1 ? ' <span class="etiqueta ruim">prioridade</span>' : "") + "</td></tr>";
          }).join("") + "</tbody></table></div></div>";
      }
    } else {
      html += '<p class="muted">Responda com calma e sem números detalhados: o objetivo é entender como a gestão funciona hoje e definir prioridades. Não há resposta certa ou errada. Você pode salvar e voltar depois.</p>';
    }
    if (!perguntas.length) {
      html += '<div class="card vazio">O questionário do diagnóstico será liberado antes do primeiro encontro individual.</div>';
    } else {
      html += '<form id="f-diag" class="card">';
      var blocoAtual = null;
      perguntas.forEach(function (q) {
        if (q.bloco !== blocoAtual) { html += '<div class="bloco-titulo">' + esc(q.bloco) + "</div>"; blocoAtual = q.bloco; }
        html += "<label>" + esc(q.texto) + "</label>" + campoPergunta(q, porPergunta[q.id], ehAdmin());
      });
      if (!ehAdmin()) html += '<div style="margin-top:16px"><button class="btn" type="submit">Salvar respostas</button> <span id="d-msg" class="small"></span></div>';
      html += "</form>";
    }
    if (ehAdmin()) {
      html += '<div class="card"><h3>Adicionar pergunta</h3><form id="f-perg"><div class="linha">' +
        '<div><label>Bloco</label><input id="p-bloco" required placeholder="Ex.: Finanças"></div>' +
        '<div style="flex:3 1 300px"><label>Pergunta</label><input id="p-texto" required></div>' +
        '<div><label>Tipo de resposta</label><select id="p-tipo"><option value="escala">Escala de 4 níveis</option><option value="escolha">Escolha uma opção</option><option value="texto">Texto livre</option></select></div></div>' +
        '<div id="p-ops-box" style="display:none"><label>Opções (uma por linha)</label><textarea id="p-ops"></textarea></div>' +
        '<div style="margin-top:12px"><button class="btn" type="submit">Adicionar</button></div><div id="p-msg"></div></form></div>';
    }
    el.innerHTML = html;

    var sel = document.getElementById("d-emp");
    if (sel) sel.onchange = function () { sessionStorage.setItem("diag_emp", sel.value); rotear(); };
    var f = document.getElementById("f-diag");
    if (f && !ehAdmin()) f.onsubmit = async function (ev) {
      ev.preventDefault();
      var linhas = [];
      f.querySelectorAll("[data-q]").forEach(function (c) {
        var v = lerCampo(c);
        if (v) linhas.push({ empresa_id: empId, pergunta_id: c.getAttribute("data-q"), resposta: v, respondido_em: new Date().toISOString() });
      });
      var m = document.getElementById("d-msg");
      if (!linhas.length) { m.textContent = "Nada para salvar."; return; }
      var up = await db.from("diagnostico_respostas").upsert(linhas, { onConflict: "empresa_id,pergunta_id" });
      m.textContent = up.error ? "Erro ao salvar: " + up.error.message : "Respostas salvas ✓";
    };
    var tipoSel = document.getElementById("p-tipo");
    if (tipoSel) tipoSel.onchange = function () {
      document.getElementById("p-ops-box").style.display = tipoSel.value === "escolha" ? "block" : "none";
    };
    var fp = document.getElementById("f-perg");
    if (fp) fp.onsubmit = async function (ev) {
      ev.preventDefault();
      var tipo = tipoSel.value, ops = null;
      if (tipo === "escolha") {
        ops = document.getElementById("p-ops").value.split("\n").map(function (s) { return s.trim(); }).filter(Boolean);
        if (ops.length < 2) return (document.getElementById("p-msg").innerHTML = aviso("erro", "Informe pelo menos 2 opções."));
      }
      var ins = await db.from("diagnostico_perguntas").insert({
        bloco: document.getElementById("p-bloco").value.trim(),
        texto: document.getElementById("p-texto").value.trim(),
        tipo_resposta: tipo, opcoes: ops, ordem: perguntas.length + 1
      });
      if (ins.error) return (document.getElementById("p-msg").innerHTML = aviso("erro", ins.error.message));
      rotear();
    };
  }

  // ---------- Plano de ação ----------
  async function vPlano(el) {
    var empresas = [];
    if (ehAdmin()) { var e = await db.from("empresas").select("id,nome").order("nome"); empresas = e.data || []; }
    var filtro = ehAdmin() ? (sessionStorage.getItem("plano_emp") || "") : "";
    var q = db.from("tarefas").select("*, empresas(nome)").order("prazo", { nullsFirst: false });
    if (filtro) q = q.eq("empresa_id", filtro);
    var r = await q;
    var tarefas = r.data || [], hoje = hojeISO();
    var roteiro = null, anotacoes = [];
    if (ehAdmin()) {
      var rr = await db.from("roteiros").select("*").eq("chave", "primeiro_individual").maybeSingle();
      roteiro = rr.data;
      if (filtro) {
        var an = await db.from("anotacoes_consultor").select("*").eq("empresa_id", filtro).order("created_at", { ascending: false });
        anotacoes = an.data || [];
      }
    }

    var html = "<h1>Plano de ação</h1>";
    if (ehAdmin()) {
      html += '<div class="card"><div class="linha"><div><label>Filtrar por empresa</label><select id="pl-filtro"><option value="">Todas</option>' +
        opcoes(empresas, filtro, function (x) { return x.nome; }) + "</select></div></div></div>";
    }
    html += '<div class="card"><div class="tabela-rolagem"><table><thead><tr>' + (ehAdmin() ? "<th>Empresa</th>" : "") +
      "<th>Tarefa</th><th>Responsável</th><th>Prazo</th><th>Status</th>" + (ehAdmin() ? "<th></th>" : "") + "</tr></thead><tbody>";
    if (!tarefas.length) html += '<tr><td colspan="6" class="vazio">Nenhuma tarefa por enquanto. As tarefas surgem dos encontros individuais.</td></tr>';
    tarefas.forEach(function (t) {
      var atrasada = t.prazo && t.prazo < hoje && t.status !== "concluida";
      html += "<tr>" + (ehAdmin() ? "<td>" + esc(t.empresas ? t.empresas.nome : "") + "</td>" : "") +
        "<td><b>" + esc(t.titulo) + "</b>" + (t.descricao ? '<div class="small muted">' + esc(t.descricao) + "</div>" : "") + "</td>" +
        "<td>" + esc(t.responsavel || "") + "</td>" +
        "<td>" + esc(dataBR(t.prazo)) + (atrasada ? ' <span class="etiqueta ruim">atrasada</span>' : "") + "</td>" +
        '<td><select data-status="' + esc(t.id) + '">' +
        Object.keys(STATUS_TAREFA).map(function (k) { return '<option value="' + k + '"' + (t.status === k ? " selected" : "") + ">" + STATUS_TAREFA[k] + "</option>"; }).join("") +
        "</select></td>" + (ehAdmin() ? '<td><button class="btn sec peq" data-del-t="' + esc(t.id) + '">Excluir</button></td>' : "") + "</tr>";
    });
    html += "</tbody></table></div></div>";
    if (ehAdmin()) {
      html += '<div class="card"><h3>Nova tarefa</h3><form id="f-tar"><div class="linha">' +
        '<div><label>Empresa</label><select id="t-emp" required>' + opcoes(empresas, filtro, function (x) { return x.nome; }) + "</select></div>" +
        '<div style="flex:2 1 260px"><label>Título</label><input id="t-tit" required></div>' +
        '<div><label>Responsável</label><input id="t-resp"></div>' +
        '<div><label>Prazo</label><input id="t-prazo" type="date"></div></div>' +
        '<label>Descrição</label><textarea id="t-desc"></textarea>' +
        '<div style="margin-top:12px"><button class="btn" type="submit">Criar tarefa</button></div><div id="t-msg"></div></form></div>';

      // Área do consultor: nada disto é renderizado para participantes, e o banco também bloqueia o acesso (RLS).
      html += '<div class="card privado"><h3>Roteiro do atendimento individual <span class="etiqueta ruim">visível só para você</span></h3>' +
        (roteiro
          ? '<details><summary>Abrir o roteiro</summary><textarea id="rot-txt" class="grande">' + esc(roteiro.conteudo) + '</textarea>' +
            '<div style="margin-top:10px"><button class="btn peq" id="rot-salvar" type="button">Salvar roteiro</button> <span id="rot-msg" class="small"></span></div></details>'
          : '<p class="muted">Roteiro não encontrado.</p>') + "</div>";

      html += '<div class="card privado"><h3>Anotações do consultor <span class="etiqueta ruim">visível só para você</span></h3>';
      if (!filtro) {
        html += '<p class="muted">Escolha uma empresa no filtro acima para ver e registrar as anotações dela.</p>';
      } else {
        html += '<form id="f-nota"><label>Nova anotação</label><textarea id="n-txt" required placeholder="O que foi dito no atendimento e não virou tarefa, obstáculos, temas para o próximo individual"></textarea>' +
          '<div style="margin-top:10px"><button class="btn peq" type="submit">Adicionar anotação</button> <span id="n-msg" class="small"></span></div></form>';
        if (!anotacoes.length) html += '<p class="muted small" style="margin-top:14px">Nenhuma anotação para esta empresa ainda.</p>';
        anotacoes.forEach(function (n) {
          var quando = new Date(n.created_at).toLocaleString("pt-BR", { timeZone: TZ, dateStyle: "short", timeStyle: "short" });
          html += '<div class="item"><div class="corpo"><div class="small muted">' + esc(quando) + '</div><div class="texto-livre">' + esc(n.texto) + '</div></div>' +
            '<div><button class="btn sec peq" data-del-nota="' + esc(n.id) + '">Excluir</button></div></div>';
        });
      }
      html += "</div>";
    }
    el.innerHTML = html;

    el.querySelectorAll("[data-status]").forEach(function (s) {
      s.onchange = async function () {
        var u = await db.from("tarefas").update({ status: s.value }).eq("id", s.getAttribute("data-status"));
        if (u.error) alert("Erro ao atualizar: " + u.error.message); else rotear();
      };
    });
    if (!ehAdmin()) return;
    var fl = document.getElementById("pl-filtro");
    fl.onchange = function () { sessionStorage.setItem("plano_emp", fl.value); rotear(); };
    el.querySelectorAll("[data-del-t]").forEach(function (b) {
      b.onclick = async function () {
        if (!confirm("Excluir esta tarefa?")) return;
        await db.from("tarefas").delete().eq("id", b.getAttribute("data-del-t"));
        rotear();
      };
    });
    document.getElementById("f-tar").onsubmit = async function (ev) {
      ev.preventDefault();
      var ins = await db.from("tarefas").insert({
        empresa_id: document.getElementById("t-emp").value,
        titulo: document.getElementById("t-tit").value.trim(),
        responsavel: document.getElementById("t-resp").value.trim() || null,
        prazo: document.getElementById("t-prazo").value || null,
        descricao: document.getElementById("t-desc").value.trim() || null
      });
      if (ins.error) return (document.getElementById("t-msg").innerHTML = aviso("erro", ins.error.message));
      rotear();
    };

    var salvarRot = document.getElementById("rot-salvar");
    if (salvarRot) salvarRot.onclick = async function () {
      var u = await db.from("roteiros").update({ conteudo: document.getElementById("rot-txt").value, atualizado_em: new Date().toISOString() }).eq("id", roteiro.id);
      document.getElementById("rot-msg").textContent = u.error ? "Erro ao salvar: " + u.error.message : "Roteiro salvo ✓";
    };
    var fn = document.getElementById("f-nota");
    if (fn) fn.onsubmit = async function (ev) {
      ev.preventDefault();
      var ins2 = await db.from("anotacoes_consultor").insert({ empresa_id: filtro, texto: document.getElementById("n-txt").value.trim() });
      if (ins2.error) return (document.getElementById("n-msg").textContent = "Erro: " + ins2.error.message);
      rotear();
    };
    el.querySelectorAll("[data-del-nota]").forEach(function (b) {
      b.onclick = async function () {
        if (!confirm("Excluir esta anotação?")) return;
        await db.from("anotacoes_consultor").delete().eq("id", b.getAttribute("data-del-nota"));
        rotear();
      };
    });
  }

  // ---------- Empresas e usuários (administrador) ----------
  async function vEmpresas(el) {
    var turmas = (await db.from("turmas").select("*").order("data_inicio")).data || [];
    var empresas = (await db.from("empresas").select("*").order("nome")).data || [];
    var perfis = (await db.from("perfis").select("*").order("email")).data || [];
    var porId = {}; empresas.forEach(function (x) { porId[x.id] = x; });

    var html = "<h1>Empresas e usuários</h1>";
    html += '<div class="card"><h3>Empresas</h3><div class="tabela-rolagem"><table><thead><tr><th>Empresa</th><th>Turma</th><th>Pagamento</th><th>Status</th><th></th></tr></thead><tbody>';
    if (!empresas.length) html += '<tr><td colspan="5" class="vazio">Nenhuma empresa cadastrada.</td></tr>';
    empresas.forEach(function (x) {
      var turma = turmas.filter(function (t) { return t.id === x.turma_id; })[0];
      html += "<tr><td><b>" + esc(x.nome) + '</b><div class="small muted">' + esc(x.cnpj || "") + " " + esc(x.segmento || "") + "</div></td>" +
        "<td>" + esc(turma ? turma.nome : "") + "</td><td>" + esc(x.forma_pagamento === "a_vista" ? "À vista" : x.forma_pagamento === "mensal" ? "Mensal (12×)" : "") + "</td>" +
        '<td><span class="etiqueta ' + (x.status === "ativa" ? "ok" : "ruim") + '">' + esc(x.status) + "</span>" +
        (x.data_cancelamento ? '<div class="small muted">desde ' + esc(dataBR(x.data_cancelamento)) + "</div>" : "") + "</td><td>" +
        (x.status === "ativa"
          ? '<button class="btn sec peq" data-cancelar="' + esc(x.id) + '">Registrar cancelamento</button>'
          : '<button class="btn sec peq" data-reativar="' + esc(x.id) + '">Reativar</button>') + "</td></tr>";
    });
    html += "</tbody></table></div></div>";

    html += '<div class="card"><h3>Nova empresa</h3><form id="f-emp"><div class="linha">' +
      '<div style="flex:2 1 240px"><label>Nome</label><input id="e-nome" required></div>' +
      '<div><label>CNPJ</label><input id="e-cnpj"></div><div><label>Segmento</label><input id="e-seg"></div>' +
      '<div><label>Turma</label><select id="e-turma">' + opcoes(turmas, turmas[0] && turmas[0].id, function (x) { return x.nome; }) + "</select></div>" +
      '<div><label>Pagamento</label><select id="e-pag"><option value="a_vista">À vista</option><option value="mensal">Mensal (12×)</option></select></div>' +
      '<div class="fixo"><button class="btn" type="submit">Cadastrar</button></div></div></form><div id="e-msg"></div></div>';

    html += '<div class="card"><h3>Usuários</h3><p class="muted small">Para liberar uma pessoa: crie o usuário em Authentication → Users (Invite user) no Supabase, depois vincule aqui à empresa. Para encerrar o acesso, desmarque “ativo”.</p>' +
      '<div class="tabela-rolagem"><table><thead><tr><th>E-mail</th><th>Empresa</th><th>Papel</th><th>Ativo</th><th></th></tr></thead><tbody>';
    perfis.forEach(function (p) {
      html += "<tr><td>" + esc(p.email || "") + '<div class="small muted">' + esc(p.nome || "") + "</div></td>" +
        '<td><select data-p-emp="' + esc(p.id) + '"><option value="">— sem empresa —</option>' + opcoes(empresas, p.empresa_id, function (x) { return x.nome; }) + "</select></td>" +
        '<td><select data-p-papel="' + esc(p.id) + '"><option value="participante"' + (p.papel === "participante" ? " selected" : "") + '>Participante</option><option value="administrador"' + (p.papel === "administrador" ? " selected" : "") + ">Administrador</option></select></td>" +
        '<td><input type="checkbox" data-p-ativo="' + esc(p.id) + '"' + (p.ativo ? " checked" : "") + ' style="width:auto"></td>' +
        '<td><button class="btn sec peq" data-p-salvar="' + esc(p.id) + '">Salvar</button></td></tr>';
    });
    html += "</tbody></table></div></div>";
    el.innerHTML = html;

    el.querySelectorAll("[data-cancelar]").forEach(function (b) {
      b.onclick = async function () {
        var emp = porId[b.getAttribute("data-cancelar")];
        var data = prompt("Data efetiva do cancelamento (a data do e-mail), no formato AAAA-MM-DD:", hojeISO());
        if (!data) return;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) return alert("Formato inválido. Use AAAA-MM-DD.");
        if (!confirm("Cancelar " + emp.nome + "? Os usuários da empresa perdem o acesso imediatamente.")) return;
        var u = await db.from("empresas").update({ status: "cancelada", data_cancelamento: data }).eq("id", emp.id);
        if (u.error) return alert(u.error.message);
        rotear();
      };
    });
    el.querySelectorAll("[data-reativar]").forEach(function (b) {
      b.onclick = async function () {
        if (!confirm("Reativar esta empresa?")) return;
        await db.from("empresas").update({ status: "ativa", data_cancelamento: null }).eq("id", b.getAttribute("data-reativar"));
        rotear();
      };
    });
    el.querySelectorAll("[data-p-salvar]").forEach(function (b) {
      b.onclick = async function () {
        var id = b.getAttribute("data-p-salvar");
        var emp = el.querySelector('[data-p-emp="' + id + '"]').value || null;
        var papel = el.querySelector('[data-p-papel="' + id + '"]').value;
        var ativo = el.querySelector('[data-p-ativo="' + id + '"]').checked;
        var u = await db.from("perfis").update({ empresa_id: emp, papel: papel, ativo: ativo }).eq("id", id);
        if (u.error) return alert("Erro: " + u.error.message);
        b.textContent = "Salvo ✓"; setTimeout(function () { b.textContent = "Salvar"; }, 1500);
      };
    });
    document.getElementById("f-emp").onsubmit = async function (ev) {
      ev.preventDefault();
      var ins = await db.from("empresas").insert({
        nome: document.getElementById("e-nome").value.trim(),
        cnpj: document.getElementById("e-cnpj").value.trim() || null,
        segmento: document.getElementById("e-seg").value.trim() || null,
        turma_id: document.getElementById("e-turma").value || null,
        forma_pagamento: document.getElementById("e-pag").value
      });
      if (ins.error) return (document.getElementById("e-msg").innerHTML = aviso("erro", ins.error.message));
      rotear();
    };
  }

  // ---------- Resumo da turma (administrador) ----------
  async function vResumo(el) {
    var empresas = (await db.from("empresas").select("*").eq("status", "ativa").order("nome")).data || [];
    var perguntas = (await db.from("diagnostico_perguntas").select("id")).data || [];
    var respostas = (await db.from("diagnostico_respostas").select("empresa_id")).data || [];
    var tarefas = (await db.from("tarefas").select("empresa_id,status,prazo")).data || [];
    var hoje = hojeISO();
    var html = "<h1>Resumo da turma</h1><div class=\"card\"><div class=\"tabela-rolagem\"><table><thead><tr><th>Empresa</th><th>Diagnóstico</th><th>Tarefas pendentes</th><th>Em atraso</th></tr></thead><tbody>";
    if (!empresas.length) html += '<tr><td colspan="4" class="vazio">Nenhuma empresa ativa.</td></tr>';
    empresas.forEach(function (x) {
      var resp = respostas.filter(function (r) { return r.empresa_id === x.id; }).length;
      var t = tarefas.filter(function (k) { return k.empresa_id === x.id && k.status !== "concluida"; });
      var atras = t.filter(function (k) { return k.prazo && k.prazo < hoje; }).length;
      var diag = !perguntas.length ? '<span class="muted">sem questionário</span>'
        : resp >= perguntas.length ? '<span class="etiqueta ok">completo</span>'
        : resp > 0 ? '<span class="etiqueta alerta">' + resp + " de " + perguntas.length + "</span>"
        : '<span class="etiqueta ruim">não respondeu</span>';
      html += "<tr><td><b>" + esc(x.nome) + "</b></td><td>" + diag + "</td><td>" + t.length + "</td><td>" +
        (atras ? '<span class="etiqueta ruim">' + atras + "</span>" : "0") + "</td></tr>";
    });
    el.innerHTML = html + "</tbody></table></div></div>";
  }

  // ---------- início ----------
  async function iniciar() {
    if (S.recuperando) return;
    S.carregando = true;
    var s = await db.auth.getSession();
    if (!s.data.session) { S.carregando = false; return telaLogin(""); }
    await carregarPerfil();
    S.carregando = false;
    if (!acessoLiberado()) return telaSemAcesso();
    if (!location.hash) location.hash = "#/inicio";
    rotear();
  }

  window.addEventListener("hashchange", function () { if (!S.carregando && acessoLiberado()) rotear(); });
  db.auth.onAuthStateChange(function (evento) {
    if (evento === "PASSWORD_RECOVERY") { S.recuperando = true; telaNovaSenha(); }
  });
  iniciar();
})();
