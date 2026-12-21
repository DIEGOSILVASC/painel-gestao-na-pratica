/* Painel Financeiro (mini ERP) — telas.
   Usa o cliente do Supabase e utilitários do app.js (window.PainelApp) e as regras de financeiro-lib.js.
   Toda a segurança está no banco (RLS); a tela só facilita o uso. */
(function () {
  "use strict";

  var L = window.FinLib;
  var A, db, esc, aviso;
  var F = { empId: null, dados: null, unidadeId: "", rerender: null };
  var LIMITE_LINHAS = 500;

  var SUBTELAS = [
    ["inicio", "Início"], ["lancar", "Novo lançamento"], ["transferir", "Transferência"],
    ["lancamentos", "Lançamentos"], ["pendencias", "A pagar e a receber"],
    ["resultado", "Resultado e caixa"], ["cadastros", "Cadastros"]
  ];
  var MESES = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
  var BLOCO_ROTULO = { receita: "Receitas", variavel: "Gastos variáveis", fixo: "Gastos fixos", patrimonial: "Retiradas e variações patrimoniais", neutro: "Neutro" };

  // ---------- pequenas utilidades ----------
  function guardar(k, v) { try { sessionStorage.setItem(k, v); } catch (e) { /* ignora */ } }
  function ler(k) { try { return sessionStorage.getItem(k) || ""; } catch (e) { return ""; } }
  function guardarLocal(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignora */ } }
  function lerLocal(k) { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } }
  function $(sel, raiz) { return (raiz || document).querySelector(sel); }
  function $$(sel, raiz) { return Array.prototype.slice.call((raiz || document).querySelectorAll(sel)); }
  function dica(texto, esq) {
    return '<span class="dica' + (esq ? " dir" : "") + '" tabindex="0" role="img" aria-label="Ajuda: ' + esc(texto) + '" data-dica="' + esc(texto) + '">?</span>';
  }
  function rotulo(texto, ajuda, para) {
    return '<label' + (para ? ' for="' + para + '"' : "") + ">" + texto + (ajuda ? dica(ajuda) : "") + "</label>";
  }
  function erroBanco(e) {
    var m = (e && e.message) || String(e);
    if (e && e.code === "42501") return "Você não tem permissão para esta operação.";
    if (/lanc_pagamento_exige_conta/.test(m)) return "Para informar a data de pagamento, escolha também a conta ou caixinha.";
    if (/lanc_conta_unidade_fk/.test(m)) return "A conta escolhida pertence a outro CNPJ. Escolha uma conta do mesmo CNPJ do lançamento.";
    if (/duplicate key|23505/.test(m)) return "Já existe um cadastro com este nome.";
    return "Não foi possível salvar: " + m;
  }
  function valorTxt(l) { return L.numeroBR(L.emCentavos(l.valor)); }
  function nNeg(cent) { return cent < 0 ? '<span class="neg">' + L.numeroBR(cent) + "</span>" : L.numeroBR(cent); }
  function moedaCor(cent) { return cent < 0 ? '<span class="neg">' + L.moeda(cent) + "</span>" : L.moeda(cent); }
  function celula(cent) { return cent === 0 ? '<span class="zero">–</span>' : nNeg(cent); }

  // ---------- dados ----------
  async function todos(fabrica) {
    var out = [], p = 0;
    for (;;) {
      var r = await fabrica().range(p * 1000, p * 1000 + 999);
      if (r.error) throw r.error;
      out = out.concat(r.data || []);
      if (!r.data || r.data.length < 1000) break;
      p++;
    }
    return out;
  }
  async function carregar(empId) {
    var d = {};
    var r = await Promise.all([
      db.from("unidades").select("*").eq("empresa_id", empId).order("created_at"),
      db.from("contas_financeiras").select("*").eq("empresa_id", empId).order("nome"),
      db.from("plano_contas").select("*").eq("empresa_id", empId).order("ordem"),
      todos(function () { return db.from("pessoas").select("*").eq("empresa_id", empId).order("nome"); }),
      todos(function () { return db.from("lancamentos").select("*").eq("empresa_id", empId).is("excluido_em", null).order("data_vencimento"); }),
      db.from("estoques").select("*").eq("empresa_id", empId).order("mes"),
      db.from("financeiro_config").select("*").eq("empresa_id", empId)
    ]);
    if (r[0].error) throw r[0].error; if (r[1].error) throw r[1].error; if (r[2].error) throw r[2].error;
    d.unidades = r[0].data || []; d.contas = r[1].data || []; d.plano = r[2].data || [];
    d.pessoas = r[3]; d.lancs = r[4];
    d.estoques = r[5] && !r[5].error ? r[5].data || [] : [];
    d.cfg = r[6] && !r[6].error && r[6].data && r[6].data[0] ? r[6].data[0] : { empresa_id: empId, controla_estoque: false };
    F.dados = d; F.empId = empId;
    indexar();
  }
  function indexar() {
    var d = F.dados;
    d.planoPorId = {}; d.plano.forEach(function (c) { d.planoPorId[c.id] = c; });
    d.pessoaPorId = {}; d.pessoas.forEach(function (p) { d.pessoaPorId[p.id] = p; });
    d.contaPorId = {}; d.contas.forEach(function (c) { d.contaPorId[c.id] = c; });
    d.unidadePorId = {}; d.unidades.forEach(function (u) { d.unidadePorId[u.id] = u; });
  }
  function contexto() { var d = F.dados; return { hoje: A.hojeISO(), planoPorId: d.planoPorId, pessoaPorId: d.pessoaPorId }; }
  function lancsEscopo() {
    var d = F.dados;
    return F.unidadeId ? d.lancs.filter(function (l) { return l.unidade_id === F.unidadeId; }) : d.lancs;
  }
  function contasEscopo(somenteAtivas) {
    return F.dados.contas.filter(function (c) {
      return (!F.unidadeId || c.unidade_id === F.unidadeId) && (!somenteAtivas || c.ativa);
    });
  }
  // Estoque final a custo por mês ("AAAA-MM" -> centavos), somando as unidades do escopo. Mês só conta se todas as unidades têm valor.
  function unidadesDoEscopo() {
    var d = F.dados;
    return F.unidadeId ? d.unidades.filter(function (u) { return u.id === F.unidadeId; }) : d.unidades.filter(function (u) { return u.ativa; });
  }
  function estoqueMapa() {
    var d = F.dados, us = unidadesDoEscopo(), por = {}, mapa = {};
    (d.estoques || []).forEach(function (e) { (por[e.mes.slice(0, 7)] = por[e.mes.slice(0, 7)] || {})[e.unidade_id] = L.emCentavos(e.valor); });
    Object.keys(por).forEach(function (k) {
      if (us.length && us.every(function (u) { return por[k][u.id] !== undefined; })) mapa[k] = us.reduce(function (s, u) { return s + por[k][u.id]; }, 0);
    });
    return mapa;
  }
  function ehFixa(c) { return c.bloco === "variavel" && L.normalizar(c.nome) === L.normalizar("VAR - Mercadoria"); }
  function contaMercadoria() {
    var alvo = L.normalizar("VAR - Mercadoria");
    return F.dados.plano.filter(function (c) { return c.ativa && c.bloco === "variavel" && L.normalizar(c.nome) === alvo; })[0] || null;
  }
  function paramCmv() {
    var d = F.dados, c = contaMercadoria();
    return d.cfg && d.cfg.controla_estoque && c ? { contaId: c.id, estoques: estoqueMapa() } : null;
  }
  function unidadePadrao() {
    var d = F.dados;
    if (F.unidadeId) return F.unidadeId;
    var u = d.unidades.filter(function (x) { return x.ativa; })[0] || d.unidades[0];
    return u ? u.id : null;
  }
  function nomeConta(id) { var c = F.dados.contaPorId[id]; return c ? c.nome : ""; }
  function nomePessoa(id) { var p = id && F.dados.pessoaPorId[id]; return p ? p.nome : ""; }
  function nomePlano(id) { var c = F.dados.planoPorId[id]; return c ? c.nome : ""; }
  function contasDaUnidade(unidadeId) {
    return F.dados.contas.filter(function (c) { return c.ativa && c.unidade_id === unidadeId; });
  }

  // ---------- componentes ----------
  function opcoesContas(lista, atual, vazio) {
    return (vazio ? '<option value="">' + esc(vazio) + "</option>" : "") + lista.map(function (c) {
      var u = F.dados.unidades.length > 1 && F.dados.unidadePorId[c.unidade_id] ? " (" + F.dados.unidadePorId[c.unidade_id].nome + ")" : "";
      return '<option value="' + esc(c.id) + '"' + (c.id === atual ? " selected" : "") + ">" + esc(c.nome + u) + "</option>";
    }).join("");
  }
  // Categorias agrupadas. tipo: "entrada"/"saida"/"" (todas). Mantém a categoria atual mesmo se inativa.
  function opcoesPlano(tipo, atual, opts) {
    opts = opts || {};
    var grupos = [], porGrupo = {};
    L.ordenarPlano(F.dados.plano).forEach(function (c) {
      var visivel = c.id === atual || (c.ativa && (opts.incluirNeutro || c.bloco !== "neutro") &&
        (!tipo || c.sentido === "ambos" || c.sentido === tipo));
      if (!visivel) return;
      if (!porGrupo[c.grupo]) { porGrupo[c.grupo] = []; grupos.push(c.grupo); }
      porGrupo[c.grupo].push(c);
    });
    var h = '<option value="">' + esc(opts.vazio || "Escolha a categoria…") + "</option>";
    grupos.forEach(function (g) {
      h += '<optgroup label="' + esc(g) + '">' + porGrupo[g].map(function (c) {
        return '<option value="' + esc(c.id) + '"' + (c.id === atual ? " selected" : "") + ">" + esc(c.nome) + "</option>";
      }).join("") + "</optgroup>";
    });
    return h;
  }

  // ---- Campo de busca para listas longas (categoria): digite para filtrar; o <select> continua sendo a fonte do valor.
  function melhorarCombo(sel) {
    if (sel.dataset.comboOk) return; sel.dataset.comboOk = "1";
    var obrig = sel.required; sel.required = false;
    var desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
    var wrap = document.createElement("div"); wrap.className = "combo";
    var inp = document.createElement("input"); inp.type = "text"; inp.className = "combo-in"; inp.autocomplete = "off"; inp.setAttribute("role", "combobox"); inp.setAttribute("aria-expanded", "false");
    var ul = document.createElement("ul"); ul.className = "combo-lista"; ul.setAttribute("role", "listbox"); ul.hidden = true;
    sel.parentNode.insertBefore(wrap, sel); wrap.appendChild(inp); wrap.appendChild(ul); wrap.appendChild(sel); sel.style.display = "none";
    var itens = [], ativo = -1;
    function ler() {
      itens = []; var grupo = "";
      Array.prototype.forEach.call(sel.querySelectorAll("option"), function (o) {
        var g = o.parentNode.tagName === "OPTGROUP" ? o.parentNode.label : "";
        itens.push({ valor: o.value, texto: o.textContent, grupo: g, n: L.normalizar(o.textContent) });
      });
    }
    function textoVazio() { var o = itens.filter(function (i) { return !i.valor; })[0]; return o ? o.texto : ""; }
    function sync() {
      ler(); var o = itens.filter(function (i) { return i.valor && i.valor === sel.value; })[0];
      inp.value = o ? o.texto : ""; inp.placeholder = (obrig ? "Digite para procurar ou escolha…" : (textoVazio() || "Todas"));
      inp.setCustomValidity(obrig && !sel.value ? "Escolha uma categoria da lista." : "");
    }
    function filtrados() {
      var termo = L.normalizar(inp.value).split(" ").filter(Boolean);
      var sel0 = itens.filter(function (i) { return i.valor && i.valor === sel.value; })[0];
      if (sel0 && inp.value === sel0.texto) termo = [];
      return itens.filter(function (i) { return i.valor && termo.every(function (t) { return i.n.indexOf(t) >= 0; }); });
    }
    function abrir() {
      var lista = filtrados(), h = "", g = null; ativo = lista.length ? 0 : -1;
      lista.forEach(function (i, k) {
        if (i.grupo !== g) { g = i.grupo; if (g) h += '<li class="combo-grupo" role="presentation">' + esc(g) + "</li>"; }
        h += '<li role="option" data-k="' + k + '" class="combo-op' + (k === ativo ? " act" : "") + '">' + esc(i.texto) + "</li>";
      });
      if (!lista.length) h = '<li class="combo-vazio">Nenhuma categoria encontrada.</li>';
      ul.innerHTML = h; ul.hidden = false; inp.setAttribute("aria-expanded", "true"); ul._lista = lista;
    }
    function fechar() { ul.hidden = true; inp.setAttribute("aria-expanded", "false"); }
    function marcar(k) {
      var ops = ul.querySelectorAll(".combo-op"); if (!ops.length) return;
      ativo = (k + ops.length) % ops.length;
      Array.prototype.forEach.call(ops, function (o, i) { o.classList.toggle("act", i === ativo); });
      ops[ativo].scrollIntoView({ block: "nearest" });
    }
    function escolher(item) {
      var antes = sel.value; desc.set.call(sel, item ? item.valor : ""); inp.value = item ? item.texto : ""; fechar();
      inp.setCustomValidity(obrig && !sel.value ? "Escolha uma categoria da lista." : "");
      if (sel.value !== antes) sel.dispatchEvent(new Event("change", { bubbles: true }));
    }
    inp.addEventListener("focus", function () { inp.select(); abrir(); });
    inp.addEventListener("click", function () { if (ul.hidden) abrir(); });
    inp.addEventListener("input", function () {
      if (!inp.value.trim() && !obrig) escolher(null);
      else { if (sel.value) { desc.set.call(sel, ""); } inp.setCustomValidity(obrig ? "Escolha uma categoria da lista." : ""); }
      abrir();
    });
    inp.addEventListener("keydown", function (ev) {
      if (ev.key === "ArrowDown") { ev.preventDefault(); if (ul.hidden) abrir(); else marcar(ativo + 1); }
      else if (ev.key === "ArrowUp") { ev.preventDefault(); if (!ul.hidden) marcar(ativo - 1); }
      else if (ev.key === "Enter") { if (!ul.hidden && ul._lista && ul._lista[ativo]) { ev.preventDefault(); escolher(ul._lista[ativo]); } }
      else if (ev.key === "Escape") { if (!ul.hidden) { ev.stopPropagation(); ev.preventDefault(); fechar(); sync(); } }
      else if (ev.key === "Tab") { if (!ul.hidden && !sel.value && ul._lista && ul._lista[ativo]) escolher(ul._lista[ativo]); }
    });
    inp.addEventListener("blur", function () { setTimeout(function () { if (!ul.hidden) { fechar(); if (!sel.value && inp.value.trim()) { var l = filtrados(); if (l.length === 1) escolher(l[0]); } sync(); } }, 120); });
    ul.addEventListener("mousedown", function (ev) {
      var li = ev.target.closest(".combo-op"); if (!li) return; ev.preventDefault();
      escolher(ul._lista[parseInt(li.getAttribute("data-k"), 10)]);
    });
    Object.defineProperty(sel, "value", { get: function () { return desc.get.call(sel); }, set: function (v) { desc.set.call(sel, v); sync(); } });
    new MutationObserver(function () { sync(); }).observe(sel, { childList: true });
    sel.addEventListener("change", sync);
    sync();
  }
  function varrerCombos(raiz) { (raiz || document).querySelectorAll("select[data-combo]").forEach(melhorarCombo); }
  var obsCombos = null;
  function iniciarCombos() {
    if (obsCombos) return;
    obsCombos = new MutationObserver(function () { varrerCombos(); });
    obsCombos.observe(document.body, { childList: true, subtree: true });
    varrerCombos();
  }
  function opcoesPessoas(atual, vazio) {
    return '<option value="">' + esc(vazio || "Todos") + "</option>" + F.dados.pessoas.map(function (p) {
      return '<option value="' + esc(p.id) + '"' + (p.id === atual ? " selected" : "") + ">" + esc(p.nome) + "</option>";
    }).join("");
  }
  function etiquetaStatus(l) {
    var s = L.statusDe(l, A.hojeISO());
    return '<span class="est ' + s.k + '">' + esc(s.r) + "</span>";
  }

  // Janela de diálogo simples. aoEnviar(form) devolve texto de erro (não fecha) ou nada (fecha).
  function dialogo(titulo, corpo, rotuloOk, aoEnviar) {
    var dlg = document.createElement("dialog");
    dlg.className = "fin-dlg";
    dlg.innerHTML = '<form method="dialog" class="fin"><h3>' + esc(titulo) + "</h3>" + corpo +
      '<div id="dlg-msg"></div><div class="acoes"><button type="button" class="btn sec" data-fechar>Cancelar</button>' +
      '<button type="submit" class="btn">' + esc(rotuloOk) + "</button></div></form>";
    document.body.appendChild(dlg);
    function fechar() { dlg.close(); dlg.remove(); }
    $("[data-fechar]", dlg).onclick = fechar;
    dlg.addEventListener("cancel", function () { setTimeout(function () { dlg.remove(); }, 0); });
    $("form", dlg).onsubmit = async function (ev) {
      ev.preventDefault();
      var btn = $("button[type=submit]", dlg); btn.disabled = true;
      var msg;
      try { msg = await aoEnviar($("form", dlg), dlg); } catch (e) { msg = erroBanco(e); }
      if (msg) { $("#dlg-msg", dlg).innerHTML = aviso("erro", msg); btn.disabled = false; return; }
      fechar();
      if (F.rerender) F.rerender();
    };
    dlg.showModal();
    return dlg;
  }

  // ---------- cliente ou fornecedor: sugestão de nomes parecidos ----------
  function ligarPessoa(inp, box) {
    function atualizar() {
      var v = inp.value.trim();
      if (!v) { box.innerHTML = ""; return; }
      var exato = F.dados.pessoas.filter(function (p) { return p.nome_normalizado === L.normalizar(v); })[0];
      if (exato) { box.innerHTML = '<span class="ok-txt">✓ Já cadastrado</span>'; return; }
      var sim = L.sugerir(v, F.dados.pessoas);
      if (!sim.length) { box.innerHTML = '<span class="muted">Novo cadastro: será criado ao salvar.</span>'; return; }
      box.innerHTML = '<span class="muted">Já existe algo parecido? Toque para usar:</span> ' + sim.map(function (p) {
        return '<button type="button" class="chip" data-nome="' + esc(p.nome) + '">' + esc(p.nome) + "</button>";
      }).join(" ") + ' <span class="muted">Se não for nenhum, será criado como novo.</span>';
      $$(".chip", box).forEach(function (b) { b.onclick = function () { inp.value = b.getAttribute("data-nome"); atualizar(); }; });
    }
    inp.addEventListener("input", atualizar);
    atualizar();
  }
  async function resolverPessoa(nome) {
    nome = (nome || "").trim();
    if (!nome) return null;
    var n = L.normalizar(nome);
    var achou = F.dados.pessoas.filter(function (p) { return p.nome_normalizado === n; })[0];
    if (achou) return achou.id;
    var r = await db.from("pessoas").insert({ empresa_id: F.empId, nome: nome }).select().single();
    if (r.error) throw r.error;
    F.dados.pessoas.push(r.data);
    F.dados.pessoas.sort(function (a, b) { return a.nome.localeCompare(b.nome, "pt-BR"); });
    indexar();
    return r.data.id;
  }

  // ---------- moldura do Financeiro ----------
  async function montar(el, arg) {
    iniciarCombos();
    A = window.PainelApp; db = A.db; esc = A.esc; aviso = A.aviso;
    var partes = (arg || "").split("?");
    var sub = partes[0] || "inicio";
    var params = new URLSearchParams(partes[1] || "");
    var completo = sub === "completo";
    if (!completo && !SUBTELAS.some(function (s) { return s[0] === sub; })) sub = "inicio";
    document.body.classList.toggle("fin-cheia", completo);
    if (completo) {
      params.set("v", "completo");
      var empQ = params.get("emp") || (A.S.empresa && A.S.empresa.id) || "";
      if (A.ehAdmin() && params.get("emp")) guardar("fin_emp", params.get("emp"));
      if (empQ && params.has("un")) guardar("fin_un_" + empQ, params.get("un"));
    }
    F.rerender = function () { return montar(el, arg); };

    var empresas = [], empId;
    if (A.ehAdmin()) {
      var er = await db.from("empresas").select("id,nome,status").order("nome");
      empresas = er.data || [];
      empId = ler("fin_emp");
      if (!empresas.some(function (e) { return e.id === empId; })) empId = empresas[0] ? empresas[0].id : null;
      if (!empId) { el.innerHTML = '<div class="fin"><h1>OTIMIZE Controle</h1>' + aviso("erro", "Cadastre uma empresa em “Empresas e usuários” para usar o OTIMIZE Controle.") + "</div>"; return; }
    } else {
      empId = A.S.empresa && A.S.empresa.id;
    }
    if (!F.dados || F.empId !== empId || F.dados.sujo) {
      el.innerHTML = '<div class="fin"><p class="muted">Carregando…</p></div>';
      await carregar(empId);
      F.unidadeId = "";
    }
    var d = F.dados;
    var salvaU = ler("fin_un_" + empId);
    F.unidadeId = d.unidades.some(function (u) { return u.id === salvaU; }) ? salvaU : "";

    if (completo) {
      el.innerHTML = '<div class="fin"><h1>OTIMIZE Controle</h1><div id="fin-corpo"></div></div>';
      await vResultado($("#fin-corpo", el), params);
      return;
    }
    var topo = '<h1>OTIMIZE Controle</h1><div class="fin-barra">';
    if (A.ehAdmin()) {
      topo += '<div><label for="fin-emp">Empresa</label><select id="fin-emp">' +
        empresas.map(function (e) { return '<option value="' + esc(e.id) + '"' + (e.id === empId ? " selected" : "") + ">" + esc(e.nome) + "</option>"; }).join("") + "</select></div>";
    }
    if (d.unidades.length > 1) {
      topo += '<div><label for="fin-un">CNPJ' + dica("Escolha um CNPJ para ver só ele, ou “Todos (consolidado)” para somar tudo. Os lançamentos continuam sendo os mesmos.") +
        '</label><select id="fin-un"><option value="">Todos (consolidado)</option>' +
        d.unidades.map(function (u) { return '<option value="' + esc(u.id) + '"' + (u.id === F.unidadeId ? " selected" : "") + ">" + esc(u.nome) + "</option>"; }).join("") + "</select></div>";
    }
    topo += "</div>";
    var nav = '<nav class="fin-abas">' + SUBTELAS.map(function (s) {
      return '<a href="#/financeiro/' + s[0] + '"' + (s[0] === sub ? ' class="ativa" aria-current="page"' : "") + ">" + s[1] + "</a>";
    }).join("") + "</nav>";
    el.innerHTML = '<div class="fin">' + topo + nav + '<div id="fin-corpo"></div></div>';
    var ee = $("#fin-emp", el); if (ee) ee.onchange = function () { guardar("fin_emp", ee.value); F.dados = null; F.rerender(); };
    var eu = $("#fin-un", el); if (eu) eu.onchange = function () { guardar("fin_un_" + empId, eu.value); F.rerender(); };

    var corpo = $("#fin-corpo", el);
    var telas = { inicio: vInicio, lancar: vLancar, transferir: vTransferir, lancamentos: vLancamentos, pendencias: vPendencias, resultado: vResultado, cadastros: vCadastros };
    await telas[sub](corpo, params);
  }

  // =====================================================================
  // INÍCIO
  // =====================================================================
  function vInicio(el) {
    var d = F.dados, hoje = A.hojeISO(), ls = lancsEscopo(), ctx = contexto();
    if (!d.contas.length) {
      el.innerHTML = '<div class="card"><h2>Vamos começar?</h2><p>Para lançar pagamentos e recebimentos, primeiro cadastre as contas onde o dinheiro entra e sai: banco ou caixinha (dinheiro em espécie). Cartão não é conta: é só a forma de pagar ou receber.</p>' +
        '<a class="btn" href="#/financeiro/cadastros?aba=contas">Cadastrar minhas contas</a></div>';
      return;
    }
    var saldos = L.saldoPorConta(contasEscopo(false), ls, hoje), totalSaldo = 0;
    var contas = contasEscopo(true);
    var linhasSaldo = contas.map(function (c) {
      totalSaldo += saldos[c.id];
      return "<tr><td>" + esc(c.nome) + "</td><td class=\"num\">" + nNeg(saldos[c.id]) + "</td></tr>";
    }).join("");
    var em7 = L.somaDias(hoje, 7);
    function soma(tipo, ate, de) {
      return ls.filter(function (l) {
        return l.tipo === tipo && !L.realizado(l, hoje) && l.data_vencimento <= ate && (!de || l.data_vencimento >= de) && d.planoPorId[l.conta_plano_id] && d.planoPorId[l.conta_plano_id].bloco !== "neutro";
      }).reduce(function (a, l) { return a + L.emCentavos(l.valor); }, 0);
    }
    var pagar7 = soma("saida", em7, hoje), receber7 = soma("entrada", em7, hoje);
    var atrasados = ls.filter(function (l) { return L.statusDe(l, hoje).k === "atrasado"; });
    var atrP = atrasados.filter(function (l) { return l.tipo === "saida"; }), atrR = atrasados.filter(function (l) { return l.tipo === "entrada"; });
    var somaL = function (a) { return a.reduce(function (s, l) { return s + L.emCentavos(l.valor); }, 0); };
    var mesIni = L.primeiroDiaMes(hoje), mesFim = L.ultimoDiaMes(hoje);
    var rel = L.montarRelatorio({ lancs: ls, plano: d.plano, ano: +hoje.slice(0, 4), hoje: hoje, modo: "resultado" });
    var mi = +hoje.slice(5, 7) - 1, resMes = rel.operacional[mi], recMes = rel.totais.receita[mi];

    el.innerHTML =
      '<div class="acoes-topo"><a class="btn" href="#/financeiro/lancar">+ Novo lançamento</a> <a class="btn sec" href="#/financeiro/transferir">Transferência entre contas</a></div>' +
      '<div class="grid">' +
      '<div class="card"><h3>Saldo das contas' + dica("Saldo inicial de cada conta mais o que já entrou e saiu até hoje. Lançamentos sem data de pagamento não entram.") + "</h3>" +
      '<table><tbody>' + linhasSaldo + '<tr class="total"><td>Total</td><td class="num">' + nNeg(totalSaldo) + "</td></tr></tbody></table>" +
      '<p class="small muted"><a href="#/financeiro/cadastros?aba=contas">Ajustar contas e saldos iniciais</a></p></div>' +
      '<div class="card"><h3>A pagar nos próximos 7 dias' + dica("Saídas ainda não pagas que vencem de hoje até daqui a 7 dias.") + '</h3><div class="kpi">' + L.moeda(pagar7) + '</div>' +
      '<p class="small"><a href="#/financeiro/pendencias?tipo=saida&p=7">Ver quais são</a></p></div>' +
      '<div class="card"><h3>A receber nos próximos 7 dias' + dica("Entradas ainda não recebidas que vencem de hoje até daqui a 7 dias.") + '</h3><div class="kpi">' + L.moeda(receber7) + '</div>' +
      '<p class="small"><a href="#/financeiro/pendencias?tipo=entrada&p=7">Ver quais são</a></p></div>' +
      '<div class="card' + (atrasados.length ? " alerta-card" : "") + '"><h3>Atrasados' + dica("Lançamentos sem pagamento cujo vencimento já passou.") + '</h3><div class="kpi">' + atrasados.length + "</div>" +
      '<p class="small">' + (atrasados.length
        ? 'A pagar: ' + L.moeda(somaL(atrP)) + ' · A receber: ' + L.moeda(somaL(atrR)) + '<br><a href="#/financeiro/pendencias?tipo=saida&p=atrasados">ver a pagar</a> · <a href="#/financeiro/pendencias?tipo=entrada&p=atrasados">ver a receber</a>'
        : "Nenhum lançamento atrasado.") + "</p></div>" +
      '<div class="card"><h3>Resultado de ' + MESES[mi] + "/" + hoje.slice(0, 4) + dica("Resultado operacional do mês pela data de competência (a data da venda ou da compra): receitas, menos gastos variáveis e gastos fixos.") + '</h3><div class="kpi">' + L.moeda(resMes) + "</div>" +
      '<p class="small">Receitas do mês: ' + L.moeda(recMes) + ' · <a href="#/financeiro/resultado">ver a escada completa</a></p></div>' +
      "</div>";
  }

  // =====================================================================
  // NOVO LANÇAMENTO
  // =====================================================================
  function vLancar(el) {
    var d = F.dados, hoje = A.hojeISO();
    var multiUn = d.unidades.length > 1;
    el.innerHTML =
      '<div class="card form-lanc"><h2>Novo lançamento</h2>' +
      '<form id="f-lanc" autocomplete="off">' +
      '<div class="tipo-bt" role="radiogroup" aria-label="Tipo do lançamento">' +
      '<label class="tb"><input type="radio" name="tipo" value="saida" checked><span>− Saída<small>dinheiro que sai</small></span></label>' +
      '<label class="tb"><input type="radio" name="tipo" value="entrada"><span>+ Entrada<small>dinheiro que entra</small></span></label></div>' +
      rotulo("Valor (R$)", "Digite o valor com vírgula nos centavos, por exemplo 1.250,00.", "l-valor") +
      '<input id="l-valor" inputmode="decimal" placeholder="0,00" required>' +
      '<label for="l-pessoa" id="l-pessoa-rot">Fornecedor' + dica("Quem vai receber (fornecedor) ou quem vai pagar (cliente). Se o nome ainda não existir, ele é criado ao salvar. Pode deixar em branco.") + "</label>" +
      '<input id="l-pessoa" placeholder="Digite o nome"><div id="l-sug" class="sug"></div>' +
      rotulo("Categoria", "Define em que linha do resultado este lançamento aparece. Você pode começar a digitar o nome (ou parte dele) para filtrar a lista. Na dúvida, escolha a mais parecida; dá para trocar depois.", "l-cat") +
      '<select id="l-cat" required data-combo></select>' +
      rotulo("Vencimento", "Data em que o valor deve ser pago ou recebido. Se já foi pago, é a data combinada.", "l-venc") +
      '<input id="l-venc" type="date" value="' + hoje + '" required>' +
      '<label class="chk"><input type="checkbox" id="l-pago"><span id="l-pago-rot">Já foi pago</span>' + dica("Marque quando o dinheiro já saiu ou entrou. Assim o saldo da conta já é atualizado.") + "</label>" +
      '<div id="l-pag-box" class="sub-box" hidden>' +
      '<div class="linha"><div>' + rotulo("Data do pagamento", "", "l-pag") + '<input id="l-pag" type="date" value="' + hoje + '"></div>' +
      '<div>' + rotulo("Conta ou caixinha", "De onde o dinheiro saiu ou onde ele entrou.", "l-conta") + '<select id="l-conta"></select></div></div></div>' +
      '<details class="mais"><summary>Mais detalhes <span class="muted">(data da venda ou compra, observações, nota, parcelar)</span></summary>' +
      rotulo("Data da venda ou da compra", "Também chamada de competência: o mês em que a receita ou o gasto realmente aconteceu, mesmo que o pagamento seja em outro mês. É o que define em que mês o resultado aparece.", "l-comp") +
      '<input id="l-comp" type="date" value="' + hoje + '">' +
      rotulo("Observações", "Qualquer informação para você lembrar depois.", "l-obs") + '<input id="l-obs" maxlength="300">' +
      rotulo("Pedido ou nota fiscal", "Número do pedido ou da nota, para achar depois na busca.", "l-doc") + '<input id="l-doc" maxlength="60">' +
      (multiUn ? rotulo("CNPJ", "A qual CNPJ da empresa este lançamento pertence.", "l-un") + '<select id="l-un">' +
        d.unidades.filter(function (u) { return u.ativa; }).map(function (u) { return '<option value="' + esc(u.id) + '"' + (u.id === unidadePadrao() ? " selected" : "") + ">" + esc(u.nome) + "</option>"; }).join("") + "</select>" : "") +
      '<div class="sub-box"><b>Este lançamento</b>' +
      '<label class="op"><input type="radio" name="modo" value="unico" checked> acontece uma vez</label>' +
      '<label class="op"><input type="radio" name="modo" value="parcelado"> é parcelado ' + dica("Uma linha por vencimento, todas com a mesma data da venda ou compra. Só o vencimento muda, mês a mês.") + "</label>" +
      '<label class="op"><input type="radio" name="modo" value="repetir"> repete todo mês ' + dica("Para aluguel, honorários, vendas recorrentes. A cada mês muda o vencimento e também a data da venda ou compra, então cada mês aparece no seu resultado.") + "</label>" +
      '<div id="l-rep-box" hidden class="linha"><div>' + rotulo("Quantas vezes?", "Número total de parcelas ou de meses, contando a primeira.", "l-n") + '<input id="l-n" type="number" min="2" max="60" value="12"></div>' +
      '<div id="l-base-box">' + rotulo("O valor digitado é", "Escolha se o valor acima é o total (será dividido) ou o valor de cada parcela.", "l-base") +
      '<select id="l-base"><option value="total">o total (dividir em parcelas)</option><option value="parcela">o valor de cada parcela</option></select></div></div>' +
      '<p class="small muted" id="l-rep-obs"></p></div>' +
      "</details>" +
      '<div id="l-msg"></div><div class="acoes"><button class="btn" type="submit">Salvar lançamento</button></div></form></div>';

    var f = $("#f-lanc", el);
    function tipoAtual() { return f.elements.tipo.value; }
    function modoAtual() { return f.elements.modo.value; }
    function atualizarTipo() {
      var t = tipoAtual();
      $("#l-pessoa-rot", el).firstChild.nodeValue = t === "entrada" ? "Cliente" : "Fornecedor";
      $("#l-pago-rot", el).textContent = t === "entrada" ? "Já foi recebido" : "Já foi pago";
      $("#l-cat", el).innerHTML = opcoesPlano(t, "");
    }
    function atualizarContas() {
      var un = multiUn ? $("#l-un", el).value : unidadePadrao();
      var cs = contasDaUnidade(un), ultima = lerLocal("fin_ultima_conta_" + F.empId);
      $("#l-conta", el).innerHTML = opcoesContas(cs, cs.some(function (c) { return c.id === ultima; }) ? ultima : (cs[0] && cs[0].id));
    }
    function atualizarModo() {
      var m = modoAtual();
      $("#l-rep-box", el).hidden = m === "unico";
      $("#l-base-box", el).hidden = m !== "parcelado";
      $("#l-pago", el).disabled = m !== "unico";
      if (m !== "unico") { $("#l-pago", el).checked = false; $("#l-pag-box", el).hidden = true; }
      $("#l-rep-obs", el).textContent = m === "unico" ? "" : "Os lançamentos são criados em aberto. Dê baixa em cada um quando for pago ou recebido.";
    }
    $$("input[name=tipo]", f).forEach(function (r) { r.onchange = atualizarTipo; });
    $$("input[name=modo]", f).forEach(function (r) { r.onchange = atualizarModo; });
    $("#l-pago", el).onchange = function () { $("#l-pag-box", el).hidden = !this.checked; };
    if (multiUn) $("#l-un", el).onchange = atualizarContas;
    atualizarTipo(); atualizarContas(); atualizarModo();
    ligarPessoa($("#l-pessoa", el), $("#l-sug", el));
    $("#l-valor", el).focus();

    f.onsubmit = async function (ev) {
      ev.preventDefault();
      var msg = $("#l-msg", el), btn = $("button[type=submit]", f);
      msg.innerHTML = "";
      var valorCent = L.parseValor($("#l-valor", el).value);
      if (isNaN(valorCent) || valorCent <= 0) return (msg.innerHTML = aviso("erro", "Digite um valor maior que zero, por exemplo 150,00."));
      var planoId = $("#l-cat", el).value;
      if (!planoId) return (msg.innerHTML = aviso("erro", "Escolha a categoria."));
      var venc = $("#l-venc", el).value, comp = $("#l-comp", el).value || venc;
      if (!venc) return (msg.innerHTML = aviso("erro", "Informe o vencimento."));
      var modo = modoAtual(), n = parseInt($("#l-n", el).value, 10) || 0;
      if (modo !== "unico" && (n < 2 || n > 60)) return (msg.innerHTML = aviso("erro", "Informe de 2 a 60 vezes."));
      var pago = $("#l-pago", el).checked, pag = null, contaId = null;
      if (pago) {
        pag = $("#l-pag", el).value; contaId = $("#l-conta", el).value;
        if (!pag) return (msg.innerHTML = aviso("erro", "Informe a data do pagamento."));
        if (!contaId) return (msg.innerHTML = aviso("erro", "Escolha a conta ou caixinha. Se ainda não tem, cadastre em Cadastros."));
      }
      var unidadeId = multiUn ? $("#l-un", el).value : unidadePadrao();
      if (!unidadeId) return (msg.innerHTML = aviso("erro", "Esta empresa ainda não tem um CNPJ cadastrado. Fale com a OTIMIZE."));
      btn.disabled = true;
      try {
        var pessoaId = await resolverPessoa($("#l-pessoa", el).value);
        var linhas = L.gerarLancamentos({
          empresaId: F.empId, unidadeId: unidadeId, tipo: tipoAtual(), valorCent: valorCent, pessoaId: pessoaId, planoId: planoId,
          bloco: F.dados.planoPorId[planoId].bloco, vencimento: venc, competencia: comp, pagamento: pag, contaId: contaId,
          obs: $("#l-obs", el).value.trim(), doc: $("#l-doc", el).value.trim(), modo: modo, n: n, valorBase: $("#l-base", el).value
        });
        var r = await db.from("lancamentos").insert(linhas).select();
        if (r.error) throw r.error;
        r.data.forEach(function (l) { F.dados.lancs.push(l); });
        if (contaId) guardarLocal("fin_ultima_conta_" + F.empId, contaId);
        var ids = r.data.map(function (l) { return l.id; });
        var t = tipoAtual();
        msg.innerHTML = '<div class="msg ok">✓ ' + (linhas.length > 1 ? linhas.length + " lançamentos salvos" : "Lançamento salvo") + ": " +
          (t === "entrada" ? "entrada" : "saída") + " de " + L.moeda(valorCent) + (linhas.length > 1 && modo === "parcelado" && $("#l-base", el).value !== "parcela" ? " (total)" : "") +
          ", vencimento " + L.dataBR(venc) + '. <button type="button" class="link" id="l-desfazer">Desfazer</button> · <a href="#/financeiro/lancamentos">ver lançamentos</a></div>';
        $("#l-desfazer", el).onclick = async function () {
          var u = await db.from("lancamentos").update({ excluido_em: new Date().toISOString() }).in("id", ids);
          if (u.error) return (msg.innerHTML = aviso("erro", erroBanco(u.error)));
          F.dados.lancs = F.dados.lancs.filter(function (l) { return ids.indexOf(l.id) < 0; });
          msg.innerHTML = '<div class="msg ok">Lançamento desfeito.</div>';
        };
        ["l-valor", "l-pessoa", "l-obs", "l-doc"].forEach(function (id) { $("#" + id, el).value = ""; });
        $("#l-cat", el).value = ""; $("#l-venc", el).value = hoje; $("#l-comp", el).value = hoje;
        $("#l-pago", el).checked = false; $("#l-pag-box", el).hidden = true;
        $("input[name=modo][value=unico]", f).checked = true; atualizarModo();
        ligarPessoa($("#l-pessoa", el), $("#l-sug", el));
        $("#l-valor", el).focus();
      } catch (e) { msg.innerHTML = aviso("erro", erroBanco(e)); }
      btn.disabled = false;
    };
  }

  // =====================================================================
  // TRANSFERÊNCIA
  // =====================================================================
  function vTransferir(el) {
    var d = F.dados, hoje = A.hojeISO();
    var contas = contasEscopo(true);
    var neutro = d.plano.filter(function (c) { return c.bloco === "neutro"; })[0];
    if (contas.length < 2) {
      el.innerHTML = '<div class="card"><h2>Transferência entre contas</h2><p>Para transferir, a empresa precisa ter pelo menos duas contas (por exemplo, o banco e a caixinha).</p><a class="btn" href="#/financeiro/cadastros?aba=contas">Cadastrar contas</a></div>';
      return;
    }
    el.innerHTML =
      '<div class="card form-lanc"><h2>Transferência entre contas' + dica("Use quando o dinheiro só muda de lugar: do banco para a caixinha, de uma conta para outra. Não é receita nem despesa e não altera o resultado.") + "</h2>" +
      '<form id="f-tr" autocomplete="off">' +
      rotulo("Sai da conta", "", "t-ori") + '<select id="t-ori">' + opcoesContas(contas, contas[0].id) + "</select>" +
      rotulo("Vai para a conta", "", "t-des") + '<select id="t-des">' + opcoesContas(contas, contas[1].id) + "</select>" +
      rotulo("Valor (R$)", "", "t-valor") + '<input id="t-valor" inputmode="decimal" placeholder="0,00" required>' +
      rotulo("Data", "Dia em que o dinheiro mudou de conta.", "t-data") + '<input id="t-data" type="date" value="' + hoje + '" required>' +
      '<div id="t-msg"></div><div class="acoes"><button class="btn" type="submit">Registrar transferência</button></div></form></div>';
    $("#f-tr", el).onsubmit = async function (ev) {
      ev.preventDefault();
      var msg = $("#t-msg", el); msg.innerHTML = "";
      var ori = d.contaPorId[$("#t-ori", el).value], des = d.contaPorId[$("#t-des", el).value];
      var cent = L.parseValor($("#t-valor", el).value), data = $("#t-data", el).value;
      if (!neutro) return (msg.innerHTML = aviso("erro", "A categoria “Transferências” não existe no plano de contas desta empresa."));
      if (!ori || !des || ori.id === des.id) return (msg.innerHTML = aviso("erro", "Escolha duas contas diferentes."));
      if (isNaN(cent) || cent <= 0) return (msg.innerHTML = aviso("erro", "Digite um valor maior que zero."));
      if (!data) return (msg.innerHTML = aviso("erro", "Informe a data."));
      var trId = L.uuid();
      function linha(tipo, conta, outra) {
        return {
          empresa_id: F.empId, unidade_id: conta.unidade_id, tipo: tipo, valor: L.paraBanco(cent), data_competencia: data, data_vencimento: data,
          data_pagamento: data, conta_financeira_id: conta.id, conta_plano_id: neutro.id, transferencia_id: trId,
          observacoes: (tipo === "saida" ? "Transferência para " : "Transferência de ") + outra.nome
        };
      }
      var btn = $("button[type=submit]", el); btn.disabled = true;
      var r = await db.from("lancamentos").insert([linha("saida", ori, des), linha("entrada", des, ori)]).select();
      btn.disabled = false;
      if (r.error) return (msg.innerHTML = aviso("erro", erroBanco(r.error)));
      r.data.forEach(function (l) { d.lancs.push(l); });
      msg.innerHTML = '<div class="msg ok">✓ Transferência de ' + L.moeda(cent) + " de " + esc(ori.nome) + " para " + esc(des.nome) +
        ' registrada. <button type="button" class="link" id="t-desf">Desfazer</button></div>';
      $("#t-desf", el).onclick = async function () {
        var u = await db.from("lancamentos").update({ excluido_em: new Date().toISOString() }).eq("transferencia_id", trId);
        if (u.error) return (msg.innerHTML = aviso("erro", erroBanco(u.error)));
        d.lancs = d.lancs.filter(function (l) { return l.transferencia_id !== trId; });
        msg.innerHTML = '<div class="msg ok">Transferência desfeita.</div>';
      };
      $("#t-valor", el).value = "";
    };
  }

  // =====================================================================
  // LISTA (usada em Lançamentos e em A pagar e a receber)
  // =====================================================================
  function tabelaLista(lista, opts) {
    var d = F.dados, hoje = A.hojeISO(), multiUn = d.unidades.length > 1;
    if (!lista.length) return '<div class="vazio">Nenhum lançamento encontrado com estes filtros.</div>';
    var cortada = lista.length > LIMITE_LINHAS, vis = cortada ? lista.slice(0, LIMITE_LINHAS) : lista;
    var h = '<div class="tabela-rolagem"><table class="lista"><thead><tr><th>Vencimento</th><th>' + (opts.tipoFixo === "entrada" ? "Cliente" : opts.tipoFixo === "saida" ? "Fornecedor" : "Cliente ou fornecedor") +
      '</th><th>Categoria</th><th>Detalhes</th><th class="num">Valor</th><th>Situação</th><th></th></tr></thead><tbody>';
    vis.forEach(function (l) {
      var st = L.statusDe(l, hoje), plano = d.planoPorId[l.conta_plano_id], ehTr = plano && plano.bloco === "neutro";
      var det = [];
      if (l.parcela_total) det.push("Parcela " + l.parcela_numero + "/" + l.parcela_total);
      if (l.documento) det.push("Doc. " + esc(l.documento));
      if (l.observacoes) det.push(esc(l.observacoes));
      var datas = "Competência " + L.dataBR(l.data_competencia) + (l.data_pagamento ? " · " + (l.tipo === "entrada" ? "Recebido" : "Pago") + " " + L.dataBR(l.data_pagamento) : "") +
        (l.conta_financeira_id ? " · " + esc(nomeConta(l.conta_financeira_id)) : "") + (multiUn && d.unidadePorId[l.unidade_id] ? " · " + esc(d.unidadePorId[l.unidade_id].nome) : "");
      var acoes = "";
      if (!ehTr && st.k !== "pago") acoes += '<button class="btn peq" data-acao="baixa" data-id="' + esc(l.id) + '">' + (l.tipo === "entrada" ? "Receber" : "Pagar") + "</button> ";
      if (!ehTr && st.k === "pago") acoes += '<button class="btn sec peq" data-acao="reabrir" data-id="' + esc(l.id) + '" title="Volta o lançamento para em aberto">Reabrir</button> ';
      if (!ehTr) acoes += '<button class="btn sec peq" data-acao="editar" data-id="' + esc(l.id) + '">Editar</button> ';
      acoes += '<button class="btn sec peq" data-acao="excluir" data-id="' + esc(l.id) + '">Excluir</button>';
      h += "<tr" + (st.k === "atrasado" ? ' class="atrasada"' : "") + '><td data-label="Vencimento">' + L.dataBR(l.data_vencimento) + '</td><td data-label="' + (l.tipo === "entrada" ? "Cliente" : "Fornecedor") + '">' +
        esc(nomePessoa(l.pessoa_id)) + '</td><td data-label="Categoria">' + esc(nomePlano(l.conta_plano_id)) + '</td><td data-label="Detalhes">' +
        (det.length ? det.join(" · ") + "<br>" : "") + '<span class="small muted">' + datas + "</span></td>" +
        '<td class="num ' + (ehTr ? "" : l.tipo) + '" data-label="Valor">' + (ehTr ? "" : l.tipo === "entrada" ? "+ " : "− ") + valorTxt(l) + '</td><td data-label="Situação">' + etiquetaStatus(l) +
        '</td><td class="acoes-linha">' + acoes + "</td></tr>";
    });
    h += "</tbody></table></div>";
    if (cortada) h += '<p class="small muted">Mostrando as primeiras ' + LIMITE_LINHAS + " de " + lista.length + " linhas. Use os filtros para refinar.</p>";
    return h;
  }

  function ligarAcoesLista(el) {
    el.onclick = function (ev) {
      var b = ev.target.closest("[data-acao]"); if (!b) return;
      var l = F.dados.lancs.filter(function (x) { return x.id === b.getAttribute("data-id"); })[0];
      if (!l) return;
      var acao = b.getAttribute("data-acao");
      if (acao === "baixa") dlgBaixa(l);
      else if (acao === "editar") dlgEditar(l);
      else if (acao === "excluir") dlgExcluir(l);
      else if (acao === "reabrir") dlgReabrir(l);
    };
  }
  function atualizarLocal(id, campos) {
    F.dados.lancs.forEach(function (l) { if (l.id === id) Object.assign(l, campos); });
  }
  function planoPorNome(nome) {
    var alvo = L.normalizar(nome);
    return F.dados.plano.filter(function (c) { return c.ativa && L.normalizar(c.nome) === alvo; })[0] || null;
  }
  // Diferença entre o valor lançado e o valor realmente pago/recebido: vira um lançamento extra em Fin.
  function difBaixa(l, valorPagoCent) {
    var orig = L.emCentavos(l.valor), dif = valorPagoCent - orig;
    if (!dif) return null;
    var entrada = l.tipo === "entrada", maisQueOrig = dif > 0;
    // Paguei a mais ou recebi a menos = custo (Juros e IOF); paguei a menos ou recebi a mais = ganho (Receitas financeiras).
    var custo = entrada ? !maisQueOrig : maisQueOrig;
    var cat = planoPorNome(custo ? "Fin - Juros e IOF" : "Fin - Receitas financeiras");
    return { valorCent: Math.abs(dif), tipo: custo ? "saida" : "entrada", cat: cat, nomeCat: custo ? "Fin - Juros e IOF" : "Fin - Receitas financeiras", custo: custo };
  }
  function dlgBaixa(l) {
    var cs = contasDaUnidade(l.unidade_id), ultima = lerLocal("fin_ultima_conta_" + F.empId);
    var entrada = l.tipo === "entrada", orig = L.emCentavos(l.valor);
    if (!cs.length) return alert("Não há conta ou caixinha ativa para este CNPJ. Cadastre uma em Cadastros.");
    var dlg = dialogo(entrada ? "Registrar recebimento" : "Registrar pagamento",
      '<p>' + esc(nomePessoa(l.pessoa_id) || nomePlano(l.conta_plano_id)) + " · " + L.moeda(orig) + " · vencimento " + L.dataBR(l.data_vencimento) + "</p>" +
      rotulo(entrada ? "Data do recebimento" : "Data do pagamento", "Dia em que o dinheiro " + (entrada ? "entrou" : "saiu") + ".", "b-data") + '<input id="b-data" type="date" name="data" value="' + A.hojeISO() + '" required>' +
      rotulo("Conta ou caixinha", "", "b-conta") + '<select id="b-conta" name="conta">' + opcoesContas(cs, cs.some(function (c) { return c.id === ultima; }) ? ultima : cs[0].id) + "</select>" +
      '<label class="chk"><input type="checkbox" id="b-dif" name="dif"> ' + (entrada ? "Recebi um valor diferente do lançado" : "Paguei um valor diferente do lançado") +
      dica("Marque se houve juros, multa ou desconto. A diferença é lançada automaticamente na categoria Fin - Juros e IOF (quando é custo) ou Fin - Receitas financeiras (quando é ganho), na mesma data e conta.") + "</label>" +
      '<div id="b-difbox" hidden>' + rotulo(entrada ? "Valor realmente recebido (R$)" : "Valor realmente pago (R$)", "Digite o total que " + (entrada ? "entrou" : "saiu") + " da conta, por exemplo 1.500,00.", "b-val") +
      '<input id="b-val" name="valorpago" inputmode="decimal" value="' + esc(L.numeroBR(orig)) + '"><div id="b-modobox" hidden><p class="rot">O que aconteceu com a diferença?</p>' +
      '<label class="chk"><input type="radio" name="modo" value="desconto"> Foi desconto: o restante não será mais ' + (entrada ? "cobrado" : "pago") + "</label>" +
      '<label class="chk"><input type="radio" name="modo" value="parcial"> Foi ' + (entrada ? "recebimento" : "pagamento") + ' parcial: o restante continua em aberto</label></div>' +
      '<div id="b-prev" class="msg"></div></div>',
      "Confirmar", async function (form) {
        var data = form.elements.data.value, conta = form.elements.conta.value;
        if (!data || !conta) return "Informe a data e a conta.";
        var extra = null, parcialCent = 0, vpCent = 0;
        if (form.elements.dif.checked) {
          var vp = L.parseValor(form.elements.valorpago.value);
          if (isNaN(vp) || vp <= 0) return "Digite o valor realmente " + (entrada ? "recebido" : "pago") + ", por exemplo 1.500,00.";
          if (vp < orig) {
            var modo = form.elements.modo.value;
            if (!modo) return "Informe se a diferença foi desconto ou pagamento parcial.";
            if (modo === "parcial") { parcialCent = orig - vp; vpCent = vp; }
          }
          if (!parcialCent) {
            extra = difBaixa(l, vp);
            if (extra && !extra.cat) return "A categoria “" + extra.nomeCat + "” não está ativa no plano de contas. Ative ou crie em Cadastros e tente de novo.";
          }
        }
        var patch = { data_pagamento: data, conta_financeira_id: conta };
        if (parcialCent) patch.valor = L.paraBanco(vpCent);
        var r = await db.from("lancamentos").update(patch).eq("id", l.id);
        if (r.error) return erroBanco(r.error);
        atualizarLocal(l.id, patch);
        guardarLocal("fin_ultima_conta_" + F.empId, conta);
        if (parcialCent) {
          var resto = { empresa_id: F.empId, unidade_id: l.unidade_id, tipo: l.tipo, valor: L.paraBanco(parcialCent), data_competencia: l.data_competencia, data_vencimento: l.data_vencimento,
            conta_plano_id: l.conta_plano_id, pessoa_id: l.pessoa_id || null, documento: l.documento || null,
            observacoes: "Saldo restante de " + (entrada ? "recebimento" : "pagamento") + " parcial de " + L.dataBR(data) + " (valor original " + L.moeda(orig) + ")" };
          var r3 = await db.from("lancamentos").insert([resto]).select();
          if (r3.error) return "O " + (entrada ? "recebimento" : "pagamento") + " parcial foi registrado, mas o saldo restante não: " + erroBanco(r3.error) + " Lance os " + L.moeda(parcialCent) + " restantes à mão em Novo lançamento.";
          r3.data.forEach(function (x) { F.dados.lancs.push(x); });
        }
        if (extra) {
          var linhas = L.gerarLancamentos({
            empresaId: F.empId, unidadeId: l.unidade_id, tipo: extra.tipo, valorCent: extra.valorCent, pessoaId: l.pessoa_id, planoId: extra.cat.id,
            bloco: extra.cat.bloco, vencimento: data, competencia: data, pagamento: data, contaId: conta,
            obs: "Diferença do " + (entrada ? "recebimento" : "pagamento") + " de " + (nomePessoa(l.pessoa_id) || nomePlano(l.conta_plano_id)) + " (lançado " + L.moeda(orig) + ")", doc: l.documento || "", modo: "unico", n: 1, valorBase: "total"
          });
          var r2 = await db.from("lancamentos").insert(linhas).select();
          if (r2.error) return "O " + (entrada ? "recebimento" : "pagamento") + " foi registrado, mas a diferença não: " + erroBanco(r2.error) + " Lance a diferença à mão em Novo lançamento.";
          r2.data.forEach(function (x) { F.dados.lancs.push(x); });
        }
      });
    var chk = $("#b-dif", dlg), box = $("#b-difbox", dlg), val = $("#b-val", dlg), prev = $("#b-prev", dlg), modoBox = $("#b-modobox", dlg);
    Array.prototype.forEach.call(modoBox.querySelectorAll("input"), function (i) { i.onchange = function () { atualizarPrev(); }; });
    function atualizarPrev() {
      var vp = L.parseValor(val.value), dataTxt = L.dataBR($("#b-data", dlg).value || A.hojeISO());
      if (isNaN(vp) || vp <= 0) { prev.className = "msg"; prev.innerHTML = ""; return; }
      var menor = vp < orig, modo = menor ? (modoBox.querySelector("input:checked") || {}).value : "";
      modoBox.hidden = !menor;
      if (menor && modo === "parcial") {
        prev.className = "msg ok";
        prev.innerHTML = "Este lançamento passa a valer <b>" + L.moeda(vp) + "</b> (" + (entrada ? "recebido" : "pago") + " em " + dataTxt + "). Será criado outro de <b>" + L.moeda(orig - vp) + "</b>, <b>em aberto</b>, com vencimento " + L.dataBR(l.data_vencimento) + " e a mesma categoria" + (l.pessoa_id ? " e " + (entrada ? "cliente" : "fornecedor") : "") + ".";
        return;
      }
      if (menor && !modo) { prev.className = "msg"; prev.innerHTML = "Escolha acima se foi desconto ou pagamento parcial."; return; }
      var x = difBaixa(l, vp);
      if (!x) { prev.className = "msg"; prev.innerHTML = "Mesmo valor do lançamento: nada a registrar."; return; }
      prev.className = "msg ok";
      prev.innerHTML = "Será criado mais um lançamento: <b>" + (x.tipo === "saida" ? "saída" : "entrada") + " de " + L.moeda(x.valorCent) + "</b> em <b>" + esc(x.nomeCat) + "</b>, em " + dataTxt + ", na mesma conta. " +
        "Total que " + (entrada ? "entra na" : "sai da") + " conta: <b>" + L.moeda(vp) + "</b>." + (x.cat ? "" : " <b>Atenção:</b> essa categoria não está ativa no plano de contas.");
    }
    chk.onchange = function () { box.hidden = !chk.checked; if (chk.checked) { val.focus(); val.select(); atualizarPrev(); } };
    val.oninput = atualizarPrev; $("#b-data", dlg).onchange = atualizarPrev;
  }
  function dlgReabrir(l) {
    dialogo("Reabrir lançamento", "<p>O lançamento volta para “em aberto” e a data de pagamento é apagada. O saldo da conta é refeito.</p>", "Reabrir", async function () {
      var r = await db.from("lancamentos").update({ data_pagamento: null, conta_financeira_id: null }).eq("id", l.id);
      if (r.error) return erroBanco(r.error);
      atualizarLocal(l.id, { data_pagamento: null, conta_financeira_id: null });
    });
  }
  function dlgExcluir(l) {
    var ehTr = !!l.transferencia_id;
    dialogo("Excluir lançamento", "<p>" + (ehTr ? "Esta é uma transferência: as duas linhas (saída e entrada) serão excluídas." : "Excluir " + esc(nomePessoa(l.pessoa_id) || nomePlano(l.conta_plano_id)) + " de " + L.moeda(L.emCentavos(l.valor)) + "?") +
      '</p><p class="small muted">O lançamento sai das telas e dos relatórios. Se foi engano, peça à OTIMIZE para recuperar.</p>', "Excluir", async function () {
      var q = db.from("lancamentos").update({ excluido_em: new Date().toISOString() });
      var r = ehTr ? await q.eq("transferencia_id", l.transferencia_id) : await q.eq("id", l.id);
      if (r.error) return erroBanco(r.error);
      F.dados.lancs = F.dados.lancs.filter(function (x) { return ehTr ? x.transferencia_id !== l.transferencia_id : x.id !== l.id; });
    });
  }
  function dlgEditar(l) {
    var d = F.dados, cs = contasDaUnidade(l.unidade_id);
    if (l.conta_financeira_id && !cs.some(function (c) { return c.id === l.conta_financeira_id; }) && d.contaPorId[l.conta_financeira_id]) cs.push(d.contaPorId[l.conta_financeira_id]);
    var dlg = dialogo("Editar lançamento",
      (l.parcela_total ? '<p class="small muted">Parcela ' + l.parcela_numero + "/" + l.parcela_total + ": a alteração vale só para esta linha.</p>" : "") +
      '<div class="linha"><div>' + rotulo("Tipo", "", "e-tipo") + '<select id="e-tipo" name="tipo"><option value="saida"' + (l.tipo === "saida" ? " selected" : "") + '>Saída</option><option value="entrada"' + (l.tipo === "entrada" ? " selected" : "") + ">Entrada</option></select></div>" +
      "<div>" + rotulo("Valor (R$)", "", "e-valor") + '<input id="e-valor" name="valor" inputmode="decimal" value="' + esc(valorTxt(l)) + '" required></div></div>' +
      rotulo("Cliente ou fornecedor", "", "e-pessoa") + '<input id="e-pessoa" name="pessoa" value="' + esc(nomePessoa(l.pessoa_id)) + '"><div id="e-sug" class="sug"></div>' +
      rotulo("Categoria", "", "e-cat") + '<select id="e-cat" name="cat" required data-combo>' + opcoesPlano(l.tipo, l.conta_plano_id) + "</select>" +
      '<div class="linha"><div>' + rotulo("Vencimento", "", "e-venc") + '<input id="e-venc" name="venc" type="date" value="' + esc(l.data_vencimento) + '" required></div>' +
      "<div>" + rotulo("Data da venda ou compra", "A competência: define o mês em que aparece no resultado.", "e-comp") + '<input id="e-comp" name="comp" type="date" value="' + esc(l.data_competencia) + '" required></div></div>' +
      '<div class="linha"><div>' + rotulo("Data do pagamento", "Deixe em branco se ainda não foi pago ou recebido.", "e-pag") + '<input id="e-pag" name="pag" type="date" value="' + esc(l.data_pagamento || "") + '"></div>' +
      "<div>" + rotulo("Conta ou caixinha", "", "e-conta") + '<select id="e-conta" name="conta">' + opcoesContas(cs, l.conta_financeira_id, "—") + "</select></div></div>" +
      rotulo("Observações", "", "e-obs") + '<input id="e-obs" name="obs" maxlength="300" value="' + esc(l.observacoes || "") + '">' +
      rotulo("Pedido ou nota fiscal", "", "e-doc") + '<input id="e-doc" name="doc" maxlength="60" value="' + esc(l.documento || "") + '">',
      "Salvar alterações", async function (form) {
        var cent = L.parseValor(form.elements.valor.value);
        if (isNaN(cent) || cent <= 0) return "Digite um valor maior que zero.";
        var tipo = form.elements.tipo.value, cat = form.elements.cat.value, pag = form.elements.pag.value || null, conta = form.elements.conta.value || null;
        if (!cat) return "Escolha a categoria.";
        if (pag && !conta) return "Para informar a data de pagamento, escolha a conta ou caixinha.";
        if (!pag) conta = null;
        var pessoaId = await resolverPessoa(form.elements.pessoa.value);
        var campos = {
          tipo: tipo, valor: L.paraBanco(cent), pessoa_id: pessoaId, conta_plano_id: cat, data_vencimento: form.elements.venc.value,
          data_competencia: form.elements.comp.value, data_pagamento: pag, conta_financeira_id: conta,
          observacoes: form.elements.obs.value.trim() || null, documento: form.elements.doc.value.trim() || null
        };
        var r = await db.from("lancamentos").update(campos).eq("id", l.id);
        if (r.error) return erroBanco(r.error);
        atualizarLocal(l.id, campos);
      });
    ligarPessoa($("#e-pessoa", dlg), $("#e-sug", dlg));
    $("#e-tipo", dlg).onchange = function () { $("#e-cat", dlg).innerHTML = opcoesPlano(this.value, $("#e-cat", dlg).value); };
  }

  // ---------- Lançamentos ----------
  function vLancamentos(el, params) {
    var d = F.dados, hoje = A.hojeISO(), ctx = contexto();
    var p = {
      campo: params.get("campo") || "data_vencimento",
      de: params.has("de") ? params.get("de") : L.primeiroDiaMes(hoje),
      ate: params.has("ate") ? params.get("ate") : L.ultimoDiaMes(hoje),
      tipo: params.get("tipo") || "", plano: params.get("plano") || "", pessoa: params.get("pessoa") || "",
      status: params.get("status") || "todos", conta: params.get("conta") || "", busca: params.get("busca") || ""
    };
    var lista = L.filtrar(lancsEscopo(), { campo: p.campo, de: p.de, ate: p.ate, tipo: p.tipo, planoId: p.plano, pessoaId: p.pessoa, status: p.status, contaId: p.conta, busca: p.busca }, ctx);
    var ent = 0, sai = 0;
    lista.forEach(function (l) {
      var pl = d.planoPorId[l.conta_plano_id]; if (!pl || pl.bloco === "neutro") return;
      var v = L.emCentavos(l.valor); if (l.tipo === "entrada") ent += v; else sai += v;
    });
    var sel = function (v, x) { return v === x ? " selected" : ""; };
    var mesAnt = L.somaMeses(hoje, -1);
    el.innerHTML =
      '<div class="card"><form id="f-filtro" class="filtros"><div class="linha">' +
      "<div>" + rotulo("Período por", "Escolha qual data usar no filtro: vencimento, pagamento ou a data da venda ou compra (competência).", "q-campo") +
      '<select id="q-campo" name="campo"><option value="data_vencimento"' + sel(p.campo, "data_vencimento") + '>Vencimento</option><option value="data_pagamento"' + sel(p.campo, "data_pagamento") + '>Pagamento</option><option value="data_competencia"' + sel(p.campo, "data_competencia") + ">Venda ou compra (competência)</option></select></div>" +
      "<div>" + rotulo("De", "", "q-de") + '<input id="q-de" name="de" type="date" value="' + esc(p.de) + '"></div>' +
      "<div>" + rotulo("Até", "", "q-ate") + '<input id="q-ate" name="ate" type="date" value="' + esc(p.ate) + '"></div></div>' +
      '<p class="atalhos small">Atalhos: <button type="button" class="link" data-per="mes">este mês</button> · <button type="button" class="link" data-per="ant">mês passado</button> · <button type="button" class="link" data-per="ano">este ano</button> · <button type="button" class="link" data-per="tudo">tudo</button></p>' +
      '<div class="linha"><div>' + rotulo("Tipo", "", "q-tipo") + '<select id="q-tipo" name="tipo"><option value="">Entradas e saídas</option><option value="entrada"' + sel(p.tipo, "entrada") + '>Só entradas</option><option value="saida"' + sel(p.tipo, "saida") + ">Só saídas</option></select></div>" +
      "<div>" + rotulo("Situação", "", "q-st") + '<select id="q-st" name="status"><option value="todos">Todas</option><option value="pendente"' + sel(p.status, "pendente") + '>Em aberto (a pagar ou a receber)</option><option value="atrasado"' + sel(p.status, "atrasado") + '>Atrasados</option><option value="pago"' + sel(p.status, "pago") + ">Pagos ou recebidos</option></select></div>" +
      "<div>" + rotulo("Categoria", "", "q-plano") + '<select id="q-plano" name="plano" data-combo>' + opcoesPlano("", p.plano, { vazio: "Todas", incluirNeutro: true }) + "</select></div></div>" +
      '<div class="linha"><div>' + rotulo("Cliente ou fornecedor", "", "q-pes") + '<select id="q-pes" name="pessoa">' + opcoesPessoas(p.pessoa) + "</select></div>" +
      "<div>" + rotulo("Conta ou caixinha", "", "q-conta") + '<select id="q-conta" name="conta">' + opcoesContas(contasEscopo(false), p.conta, "Todas") + "</select></div>" +
      "<div>" + rotulo("Buscar", "Procura no número do pedido ou nota, nas observações, no nome e na categoria.", "q-busca") + '<input id="q-busca" name="busca" value="' + esc(p.busca) + '" placeholder="pedido, nota, observação…"></div></div>' +
      '<div class="acoes"><button class="btn" type="submit">Filtrar</button> <a class="btn sec" href="#/financeiro/lancamentos">Limpar</a></div></form></div>' +
      '<div class="card"><div class="totais"><div><span class="muted small">Entradas</span><b>' + L.moeda(ent) + '</b></div><div><span class="muted small">Saídas</span><b>' + L.moeda(sai) + '</b></div><div><span class="muted small">Diferença' +
      dica("Entradas menos saídas das linhas listadas. Transferências entre contas ficam fora desta conta.", true) + "</span><b>" + moedaCor(ent - sai) + "</b></div><div><span class=\"muted small\">Linhas</span><b>" + lista.length + "</b></div></div>" +
      tabelaLista(lista, {}) + "</div>";
    $("#f-filtro", el).onsubmit = function (ev) {
      ev.preventDefault();
      var fd = new FormData(ev.target), q = new URLSearchParams();
      fd.forEach(function (v, k) { q.set(k, v); });
      location.hash = "#/financeiro/lancamentos?" + q.toString();
    };
    $$("[data-per]", el).forEach(function (b) {
      b.onclick = function () {
        var k = b.getAttribute("data-per"), de = "", ate = "";
        if (k === "mes") { de = L.primeiroDiaMes(hoje); ate = L.ultimoDiaMes(hoje); }
        else if (k === "ant") { de = L.primeiroDiaMes(mesAnt); ate = L.ultimoDiaMes(mesAnt); }
        else if (k === "ano") { de = hoje.slice(0, 4) + "-01-01"; ate = hoje.slice(0, 4) + "-12-31"; }
        $("#q-de", el).value = de; $("#q-ate", el).value = ate;
      };
    });
    ligarAcoesLista(el);
  }

  // ---------- A pagar e a receber ----------
  function vPendencias(el, params) {
    var d = F.dados, hoje = A.hojeISO(), ctx = contexto();
    var tipo = params.get("tipo") === "entrada" ? "entrada" : "saida";
    var per = params.get("p") || "30";
    var pessoa = params.get("pessoa") || "";
    var de = "", ate = "";
    if (per === "atrasados") ate = L.somaDias(hoje, -1);
    else if (per === "7") ate = L.somaDias(hoje, 7);
    else if (per === "30") ate = L.somaDias(hoje, 30);
    else if (per === "mes") { de = L.primeiroDiaMes(hoje); ate = L.ultimoDiaMes(hoje); }
    var lista = L.filtrar(lancsEscopo(), { campo: "data_vencimento", de: de, ate: ate, tipo: tipo, pessoaId: pessoa, status: "pendente" }, ctx)
      .filter(function (l) { return d.planoPorId[l.conta_plano_id] && d.planoPorId[l.conta_plano_id].bloco !== "neutro"; });
    var total = lista.reduce(function (s, l) { return s + L.emCentavos(l.valor); }, 0);
    var atr = lista.filter(function (l) { return l.data_vencimento < hoje; });
    var totAtr = atr.reduce(function (s, l) { return s + L.emCentavos(l.valor); }, 0);
    var nome = tipo === "saida" ? "A pagar" : "A receber";
    function link(p2, rot) { return '<a href="#/financeiro/pendencias?tipo=' + tipo + "&p=" + p2 + (pessoa ? "&pessoa=" + pessoa : "") + '"' + (per === p2 ? ' class="ativa"' : "") + ">" + rot + "</a>"; }
    el.innerHTML =
      '<div class="card"><div class="abas2"><a href="#/financeiro/pendencias?tipo=saida&p=' + per + '"' + (tipo === "saida" ? ' class="ativa"' : "") + '>A pagar</a><a href="#/financeiro/pendencias?tipo=entrada&p=' + per + '"' + (tipo === "entrada" ? ' class="ativa"' : "") + ">A receber</a></div>" +
      '<div class="presets">' + link("atrasados", "Atrasados") + link("7", "Próximos 7 dias") + link("30", "Atrasados e próximos 30 dias") + link("mes", "Este mês") + link("tudo", "Tudo em aberto") + "</div>" +
      '<div class="linha"><div>' + rotulo(tipo === "saida" ? "Fornecedor" : "Cliente", "", "p-pes") + '<select id="p-pes">' + opcoesPessoas(pessoa) + "</select></div></div></div>" +
      '<div class="card"><div class="totais"><div><span class="muted small">Total ' + nome.toLowerCase() + ' no período</span><b>' + L.moeda(total) + '</b></div>' +
      '<div class="' + (atr.length ? "alerta-tot" : "") + '"><span class="muted small">Atrasados</span><b>' + L.moeda(totAtr) + ' <span class="small">(' + atr.length + ")</span></b></div><div><span class=\"muted small\">Linhas</span><b>" + lista.length + "</b></div></div>" +
      tabelaLista(lista, { tipoFixo: tipo }) + "</div>";
    $("#p-pes", el).onchange = function () {
      location.hash = "#/financeiro/pendencias?tipo=" + tipo + "&p=" + per + (this.value ? "&pessoa=" + this.value : "");
    };
    ligarAcoesLista(el);
  }

  // =====================================================================
  // RESULTADO E CAIXA
  // =====================================================================
  function vResultado(el, params) {
    var d = F.dados, hoje = A.hojeISO();
    var modo = params.get("modo") === "caixa" ? "caixa" : "resultado";
    var anos = {}; anos[hoje.slice(0, 4)] = 1;
    d.lancs.forEach(function (l) { [l.data_competencia, l.data_pagamento].forEach(function (x) { if (x) anos[x.slice(0, 4)] = 1; }); });
    var listaAnos = Object.keys(anos).sort();
    var ano = params.get("ano") && anos[params.get("ano")] ? +params.get("ano") : +hoje.slice(0, 4);
    var ls = lancsEscopo();
    var saldoBase = contasEscopo(false).reduce(function (s, c) { return s + L.emCentavos(c.saldo_inicial); }, 0);
    var rel = L.montarRelatorio({ lancs: ls, plano: d.plano, ano: ano, hoje: hoje, modo: modo, saldoInicialBase: saldoBase, cmv: paramCmv() });
    var campo = modo === "caixa" ? "data_pagamento" : "data_competencia";
    var linhas = [], contador = 0;
    var visao = ["av", "ah", "completo"].indexOf(params.get("v")) >= 0 ? params.get("v") : "valor";
    var cheio = visao === "completo";
    var recs = rel.totais.receita, recAno0 = recs.reduce(function (a, b) { return a + b; }, 0);
    function pctTxt(x, sinal) { var t = Math.abs(x).toFixed(1).replace(".", ",") + "%"; return x < 0 ? '<span class="neg">−' + t + "</span>" : (sinal && x > 0 ? "+" : "") + t; }
    // AV = cada valor como % da receita do mesmo mês; AH = variação % sobre o mês anterior.
    function celVis(valores, k) { return celVisV(valores, k, visao); }
    function celVisV(valores, k, vis) {
      var v = valores[k];
      if (vis === "av") return !recs[k] || v === 0 ? '<span class="zero">–</span>' : pctTxt(v / recs[k] * 100, false);
      if (k === 0 || valores[k - 1] === 0 || (v === 0 && valores[k - 1] === 0)) return '<span class="zero">–</span>';
      return pctTxt((v - valores[k - 1]) / Math.abs(valores[k - 1]) * 100, true);
    }
    function totVis(valores) { return totVisV(valores, visao); }
    function totVisV(valores, vis) {
      if (vis === "av") { var t = totalAno(valores); return !recAno0 || t === 0 ? '<span class="zero">–</span>' : pctTxt(t / recAno0 * 100, false); }
      return '<span class="zero">–</span>';
    }
    function totalAno(v) { return v.reduce(function (a, b) { return a + b; }, 0); }
    function cab(id, pai, nivel, titulo, valores, opts) {
      opts = opts || {};
      var filhos = opts.filhos ? ' class="abre" data-abre="' + id + '"' : "";
      return '<tr class="n' + nivel + (opts.destaque ? " destaque" : "") + (opts.resultado ? " resultado" : "") + '" data-id="' + id + '" data-pai="' + (pai || "") + '"' + (pai ? " hidden" : "") + "><th" + filhos + ">" +
        (opts.filhos ? '<span class="seta">▸</span> ' : "") + esc(titulo) + "</th>" +
        valores.map(function (v, k) {
          if (opts.pct) return '<td class="num">' + (v === null ? '<span class="zero">–</span>' : v.toFixed(1).replace(".", ",") + "%") + "</td>" + (cheio ? '<td class="av"></td><td class="ah"></td>' : "");
          if (cheio) return '<td class="num">' + celula(v) + '</td><td class="num av">' + celVisV(valores, k, "av") + '</td><td class="num ah">' + celVisV(valores, k, "ah") + "</td>";
          return '<td class="num">' + (visao === "valor" ? celula(v) : celVis(valores, k)) + "</td>";
        }).join("") +
        (opts.semTotal ? '<td class="num tot"><span class="zero">–</span></td>' + (cheio ? '<td class="av"></td>' : "") : opts.pct ? '<td class="num tot">' + (opts.pctAno === null ? '<span class="zero">–</span>' : opts.pctAno.toFixed(1).replace(".", ",") + "%") + "</td>" + (cheio ? '<td class="av"></td>' : "")
          : cheio ? '<td class="num tot">' + celula(totalAno(valores)) + '</td><td class="num av">' + totVisV(valores, "av") + "</td>"
          : '<td class="num tot">' + (visao === "valor" ? celula(totalAno(valores)) : totVis(valores)) + "</td>") + "</tr>";
    }
    function linhaCat(id, pai, nivel, item) {
      var cel = item.valores.map(function (v, m) {
        if (visao === "av" || visao === "ah") return '<td class="num">' + celVis(item.valores, m) + "</td>";
        var extra = cheio ? '<td class="num av">' + celVisV(item.valores, m, "av") + '</td><td class="num ah">' + celVisV(item.valores, m, "ah") + "</td>" : "";
        if (v === 0) return '<td class="num"><span class="zero">–</span></td>' + extra;
        var de = ano + "-" + String(m + 1).padStart(2, "0") + "-01";
        var q = "campo=" + campo + "&de=" + de + "&ate=" + L.ultimoDiaMes(de) + "&plano=" + item.conta.id + (modo === "caixa" ? "&status=pago" : "");
        return '<td class="num"><a href="#/financeiro/lancamentos?' + q + '">' + nNeg(v) + "</a></td>" + extra;
      }).join("");
      return '<tr class="n' + nivel + '" data-id="' + id + '" data-pai="' + pai + '" hidden><th>' + esc(item.conta.nome) + "</th>" + cel + (cheio ? '<td class="num tot">' + celula(totalAno(item.valores)) + '</td><td class="num av">' + totVisV(item.valores, "av") + "</td>" : '<td class="num tot">' + (visao === "valor" ? celula(totalAno(item.valores)) : totVis(item.valores)) + "</td>") + "</tr>";
    }
    function bloco(chave, titulo, prefixo) {
      var itens = rel.blocos[chave], id = "b" + (++contador);
      linhas.push(cab(id, "", 0, prefixo + titulo, rel.totais[chave], { filhos: itens.length > 0, destaque: true }));
      if (chave === "fixo") {
        var grupos = [], por = {};
        itens.forEach(function (it) { if (!por[it.conta.grupo]) { por[it.conta.grupo] = []; grupos.push(it.conta.grupo); } por[it.conta.grupo].push(it); });
        grupos.forEach(function (g) {
          var gid = "g" + (++contador);
          var vals = por[g].reduce(function (a, it) { return a.map(function (x, k) { return x + it.valores[k]; }); }, itens[0].valores.map(function () { return 0; }));
          linhas.push(cab(gid, id, 1, g, vals, { filhos: true }));
          por[g].forEach(function (it) { linhas.push(linhaCat("c" + (++contador), gid, 2, it)); });
        });
      } else {
        itens.forEach(function (it) {
          if (!it.cmv) { linhas.push(linhaCat("c" + (++contador), id, 1, it)); return; }
          var cid = "m" + (++contador), x = it.cmv, sem = x.semContagem.length > 0;
          linhas.push(cab(cid, id, 1, "CMV: custo da mercadoria vendida" + (sem ? " *" : ""), it.valores, { filhos: true }));
          linhas.push(cab("m" + (++contador), cid, 2, "Estoque inicial", x.ei, { semTotal: true }));
          linhas.push(cab("m" + (++contador), cid, 2, "(+) Compras de mercadorias", x.compras));
          linhas.push(cab("m" + (++contador), cid, 2, "(−) Estoque final", x.ef, { semTotal: true }));
        });
      }
    }
    bloco("receita", "Receitas", "");
    bloco("variavel", "Gastos variáveis", "(−) ");
    linhas.push(cab("mc", "", 0, "= Margem de contribuição", rel.margem, { resultado: true }));
    var pct = rel.margem.map(function (v, k) { return rel.totais.receita[k] ? v / rel.totais.receita[k] * 100 : null; });
    var recAno = totalAno(rel.totais.receita);
    if (visao === "valor" || cheio) linhas.push(cab("mcp", "", 0, "Margem de contribuição (% da receita)" , pct, { pct: true, pctAno: recAno ? totalAno(rel.margem) / recAno * 100 : null }));
    bloco("fixo", "Gastos fixos", "(−) ");
    linhas.push(cab("ro", "", 0, "= Resultado operacional", rel.operacional, { resultado: true }));
    linhas.push('<tr class="sep"><th colspan="' + (cheio ? 39 : 14) + '">Fora do resultado</th></tr>');
    bloco("patrimonial", "Retiradas e variações patrimoniais", "");
    if (modo === "caixa") {
      linhas.push(cab("vc", "", 0, "Variação do caixa no mês", rel.variacao, { destaque: true }));
      if (visao === "valor" || cheio) linhas.push('<tr class="n0"><th>Saldo no início do ano</th><td class="num">' + nNeg(rel.saldoInicial) + '</td><td colspan="' + (cheio ? 37 : 12) + '"></td></tr>');
      if (visao === "valor" || cheio) linhas.push('<tr class="n0 resultado"><th>Saldo no fim do mês</th>' + rel.saldoFinal.map(function (v) { return '<td class="num">' + nNeg(v) + "</td>" + (cheio ? '<td class="av"></td><td class="ah"></td>' : ""); }).join("") + (cheio ? "<td></td><td></td>" : "<td></td>") + "</tr>");
    }
    var tem = ls.some(function (l) { return (l[campo] || "").slice(0, 4) === String(ano); });
    var tit = modo === "caixa" ? "Fluxo de caixa" : "Resultado";
    var rota = cheio ? "completo" : "resultado";
    var ctxQ = cheio ? "&emp=" + encodeURIComponent(F.empId) + "&un=" + encodeURIComponent(F.unidadeId || "") : "";
    function lnk(m, a, v) { return "#/financeiro/" + rota + "?" + (m === "caixa" ? "modo=caixa&" : "") + "ano=" + a + (v && v !== "valor" ? "&v=" + v : "") + ctxQ; }
    var vArg = cheio ? "completo" : visao;
    var msgBase = modo === "caixa"
      ? "Mostra o que de fato entrou e saiu em cada mês, pela data do pagamento, incluindo os itens patrimoniais (empréstimos, retiradas de sócios etc.)."
      : "Cada valor entra no mês da venda ou da compra (competência), não no mês do pagamento. É assim que se enxerga se a empresa deu lucro.";
    var notaRodape = "Transferências entre contas não entram nesta tabela. Gastos aparecem como valores positivos e são subtraídos na escada; receitas financeiras reduzem os gastos fixos." +
      (visao === "av" ? " AV: cada linha dividida pela receita do mesmo mês." : visao === "ah" ? " AH: variação sobre o mês anterior; o primeiro mês com valor e os meses após um mês zerado ficam sem comparação (–)." :
        cheio ? " AV: cada linha dividida pela receita do mesmo mês. AH: variação sobre o mês anterior (sem comparação quando o mês anterior é zero)." : "");
    if (rel.cmv) {
      notaRodape += " CMV = estoque inicial + compras − estoque final, com o estoque contado a custo (Cadastros, Estoque e CMV)." +
        (rel.cmv.semContagem.length ? " * Sem contagem de estoque em " + rel.cmv.semContagem.map(function (m) { return MESES[m]; }).join(", ") + ": nesses meses o painel usou as compras do mês no lugar do CMV." : "");
    }
    var tabela;
    if (!tem) tabela = '<div class="vazio">Ainda não há lançamentos neste ano.</div>';
    else if (cheio) {
      tabela = '<div class="tabela-rolagem"><table class="escada completo"><colgroup><col style="width:270px">' + MESES.map(function () { return '<col style="width:84px"><col style="width:54px"><col style="width:58px">'; }).join("") + '<col style="width:92px"><col style="width:54px"></colgroup><thead><tr><th rowspan="2">' + tit + " " + ano + "</th>" +
        MESES.map(function (m) { return '<th class="num mes" colspan="3">' + m + "</th>"; }).join("") + '<th class="num mes tot" colspan="2">Total</th></tr><tr>' +
        MESES.map(function () { return '<th class="num sub">R$</th><th class="num sub">AV</th><th class="num sub">AH</th>'; }).join("") + '<th class="num sub tot">R$</th><th class="num sub">AV</th></tr></thead><tbody>' + linhas.join("") + "</tbody></table></div>";
    } else {
      tabela = '<div class="tabela-rolagem"><table class="escada"><thead><tr><th>' + tit + " " + ano + "</th>" + MESES.map(function (m) { return '<th class="num">' + m + "</th>"; }).join("") + '<th class="num">Total</th></tr></thead><tbody>' + linhas.join("") + "</tbody></table></div>";
    }
    var abas = '<div class="abas2"><a href="' + lnk("resultado", ano, vArg) + '"' + (modo === "resultado" ? ' class="ativa"' : "") + '>Resultado (competência)</a><a href="' + lnk("caixa", ano, vArg) + '"' + (modo === "caixa" ? ' class="ativa"' : "") + ">Fluxo de caixa (pagamento)</a></div>";
    var anoSel = '<div class="fixo"><label for="r-ano">Ano</label><select id="r-ano">' + listaAnos.map(function (a) { return "<option" + (+a === ano ? " selected" : "") + ">" + a + "</option>"; }).join("") + "</select></div>";
    if (cheio) {
      el.innerHTML = '<div class="card tela-cheia-topo"><div class="linha">' + anoSel +
        '<div class="fixo"><span class="rot-fake">&nbsp;</span><span class="acoes-topo"><button type="button" class="btn sec" id="r-imp">Imprimir</button> <button type="button" class="btn sec" id="r-fechar">Fechar janela</button></span></div></div>' + abas +
        '<p class="small muted">' + esc(msgBase) + " Use o zoom do navegador (Ctrl ou Cmd com + e −) para ajustar o tamanho." + "</p></div>" +
        '<div class="card">' + tabela + (tem ? '<p class="small muted">' + esc(notaRodape) + "</p>" : "") + "</div>";
      $("#r-imp", el).onclick = function () { window.print(); };
      $("#r-fechar", el).onclick = function () { window.close(); setTimeout(function () { location.hash = "#/financeiro/resultado"; }, 200); };
    } else {
      var linkCheio = "#/financeiro/completo?" + (modo === "caixa" ? "modo=caixa&" : "") + "ano=" + ano + "&v=completo&emp=" + encodeURIComponent(F.empId) + "&un=" + encodeURIComponent(F.unidadeId || "");
      el.innerHTML = '<div class="card">' + abas + '<div class="linha">' + anoSel + "</div>" +
        '<label>O que mostrar' + dica("Valores: os números em reais. AV (análise vertical): cada linha como % da receita do mesmo mês, para ver o peso de cada gasto. AH (análise horizontal): quanto cada linha subiu ou caiu em % em relação ao mês anterior. Completo: tudo junto, em uma janela própria para usar com zoom.") + '</label><div class="presets">' +
        [["valor", "Valores (R$)"], ["av", "AV · % da receita"], ["ah", "AH · variação sobre o mês anterior"]].map(function (o) {
          return '<a href="' + lnk(modo, ano, o[0]) + '"' + (o[0] === visao ? ' class="ativa"' : "") + ">" + o[1] + "</a>";
        }).join("") + '<a href="' + linkCheio + '" target="_blank" rel="noopener">Completo: valores, AV e AH (nova janela) ↗</a></div>' +
        '<p class="small muted">' + esc(msgBase) + dica("Toque no nome de uma linha para abrir as categorias. Toque em um valor para ver os lançamentos que o formam.") + "</p></div>" +
        '<div class="card">' + tabela + (tem ? '<p class="small muted">' + esc(notaRodape) + "</p>" : "") + "</div>";
    }
    $("#r-ano", el).onchange = function () { location.hash = lnk(modo, this.value, vArg); };
    $$("th[data-abre]", el).forEach(function (th) {
      th.onclick = function () {
        var id = th.getAttribute("data-abre"), tr = th.parentNode, aberto = tr.classList.toggle("aberto");
        th.querySelector(".seta").textContent = aberto ? "▾" : "▸";
        function definir(paiId, mostrar) {
          $$('tr[data-pai="' + paiId + '"]', el).forEach(function (f) {
            f.hidden = !mostrar;
            if (!mostrar) { f.classList.remove("aberto"); var s = f.querySelector(".seta"); if (s) s.textContent = "▸"; definir(f.getAttribute("data-id"), false); }
          });
        }
        definir(id, aberto);
      };
    });
  }

  // =====================================================================
  // CADASTROS
  // =====================================================================
  function vCadastros(el, params) {
    var aba = params.get("aba") || "contas";
    var abas = [["contas", "Contas financeiras"], ["plano", "Plano de contas"], ["pessoas", "Clientes e fornecedores"], ["estoque", "Estoque e CMV"]];
    if (A.ehAdmin()) abas.push(["unidades", "CNPJs da empresa"]);
    if (!abas.some(function (a) { return a[0] === aba; })) aba = "contas";
    el.innerHTML = '<div class="card"><div class="abas2">' + abas.map(function (a) {
      return '<a href="#/financeiro/cadastros?aba=' + a[0] + '"' + (a[0] === aba ? ' class="ativa"' : "") + ">" + a[1] + "</a>";
    }).join("") + '</div><div id="cad-corpo"></div></div>';
    var c = $("#cad-corpo", el);
    ({ contas: cadContas, plano: cadPlano, pessoas: cadPessoas, estoque: cadEstoque, unidades: cadUnidades })[aba](c, params);
  }

  var TIPOS_CONTA = { banco: "Conta bancária", caixinha: "Caixinha (dinheiro em espécie)" };
  function formConta(c) {
    var d = F.dados, multi = d.unidades.length > 1;
    return rotulo("Nome da conta", "Por exemplo: Banco do Brasil, Sicoob, Caixinha da loja.", "c-nome") + '<input id="c-nome" name="nome" maxlength="60" required value="' + esc(c ? c.nome : "") + '">' +
      rotulo("Tipo", "", "c-tipo") + '<select id="c-tipo" name="tipo">' + Object.keys(TIPOS_CONTA).map(function (k) { return '<option value="' + k + '"' + (c && c.tipo === k ? " selected" : "") + ">" + TIPOS_CONTA[k] + "</option>"; }).join("") + "</select>" +
      (multi ? rotulo("CNPJ da conta", "Cada conta pertence a um CNPJ.", "c-un") + '<select id="c-un" name="unidade"' + (c ? " disabled" : "") + ">" +
        d.unidades.filter(function (u) { return u.ativa || (c && u.id === c.unidade_id); }).map(function (u) { return '<option value="' + esc(u.id) + '"' + ((c ? c.unidade_id : unidadePadrao()) === u.id ? " selected" : "") + ">" + esc(u.nome) + "</option>"; }).join("") + "</select>" : "") +
      '<div class="linha"><div>' + rotulo("Saldo inicial (R$)", "Quanto havia na conta na data abaixo. É o ponto de partida do saldo. Pode ser negativo.", "c-saldo") + '<input id="c-saldo" name="saldo" inputmode="decimal" value="' + esc(c ? L.numeroBR(L.emCentavos(c.saldo_inicial)) : "0,00") + '"></div>' +
      "<div>" + rotulo("Saldo em", "Data em que o saldo inicial vale.", "c-data") + '<input id="c-data" name="data" type="date" value="' + esc(c && c.data_saldo_inicial ? c.data_saldo_inicial : A.hojeISO()) + '"></div></div>';
  }
  function lerConta(form) {
    var cent = L.parseValor(form.elements.saldo.value);
    if (isNaN(cent)) return { erro: "Digite o saldo inicial, por exemplo 1.500,00." };
    var nome = form.elements.nome.value.trim();
    if (!nome) return { erro: "Dê um nome para a conta." };
    return { campos: { nome: nome, tipo: form.elements.tipo.value, saldo_inicial: L.paraBanco(cent), data_saldo_inicial: form.elements.data.value || null } };
  }
  function cadContas(el) {
    var d = F.dados;
    var saldos = L.saldoPorConta(d.contas, d.lancs, A.hojeISO());
    var h = '<p class="muted small">As contas são os lugares onde o dinheiro entra e sai. O saldo é o saldo inicial mais os pagamentos e recebimentos já realizados.</p>';
    if (!d.contas.length) h += '<div class="vazio">Nenhuma conta cadastrada ainda.</div>';
    else {
      h += '<div class="tabela-rolagem"><table class="lista"><thead><tr><th>Conta</th><th>Tipo</th>' + (d.unidades.length > 1 ? "<th>CNPJ</th>" : "") + '<th class="num">Saldo inicial</th><th class="num">Saldo atual</th><th></th></tr></thead><tbody>';
      d.contas.forEach(function (c) {
        h += "<tr" + (c.ativa ? "" : ' class="inativa"') + '><td data-label="Conta">' + esc(c.nome) + (c.ativa ? "" : ' <span class="est">inativa</span>') + '</td><td data-label="Tipo">' + esc(TIPOS_CONTA[c.tipo] || c.tipo) + "</td>" +
          (d.unidades.length > 1 ? '<td data-label="CNPJ">' + esc((d.unidadePorId[c.unidade_id] || {}).nome || "") + "</td>" : "") +
          '<td class="num" data-label="Saldo inicial">' + nNeg(L.emCentavos(c.saldo_inicial)) + '</td><td class="num" data-label="Saldo atual">' + nNeg(saldos[c.id]) + '</td><td class="acoes-linha"><button class="btn sec peq" data-ed="' + esc(c.id) + '">Editar</button> ' +
          '<button class="btn sec peq" data-at="' + esc(c.id) + '">' + (c.ativa ? "Inativar" : "Reativar") + "</button></td></tr>";
      });
      h += "</tbody></table></div>";
    }
    h += '<h3 style="margin-top:20px">Nova conta</h3><form id="f-conta" class="form-cad">' + formConta(null) + '<div id="c-msg"></div><div class="acoes"><button class="btn" type="submit">Adicionar conta</button></div></form>';
    if (d.contas.length) h += '<div class="passo"><p class="muted small">Cadastrou todas as contas? Siga para conferir as categorias.</p><a class="btn" href="#/financeiro/cadastros?aba=plano">Pronto, próximo passo: plano de contas →</a></div>';
    el.innerHTML = h;
    $("#f-conta", el).onsubmit = async function (ev) {
      ev.preventDefault();
      var r = lerConta(ev.target), msg = $("#c-msg", el);
      if (r.erro) return (msg.innerHTML = aviso("erro", r.erro));
      var un = ev.target.elements.unidade ? ev.target.elements.unidade.value : unidadePadrao();
      var ins = await db.from("contas_financeiras").insert(Object.assign({ empresa_id: F.empId, unidade_id: un }, r.campos)).select().single();
      if (ins.error) return (msg.innerHTML = aviso("erro", erroBanco(ins.error)));
      d.contas.push(ins.data); d.contas.sort(function (a, b) { return a.nome.localeCompare(b.nome, "pt-BR"); }); indexar();
      cadContas(el);
    };
    $$("[data-ed]", el).forEach(function (b) {
      b.onclick = function () {
        var c = d.contaPorId[b.getAttribute("data-ed")];
        dialogo("Editar conta", formConta(c), "Salvar", async function (form) {
          var r = lerConta(form); if (r.erro) return r.erro;
          var u = await db.from("contas_financeiras").update(r.campos).eq("id", c.id);
          if (u.error) return erroBanco(u.error);
          Object.assign(c, r.campos);
        });
      };
    });
    $$("[data-at]", el).forEach(function (b) {
      b.onclick = async function () {
        var c = d.contaPorId[b.getAttribute("data-at")];
        var u = await db.from("contas_financeiras").update({ ativa: !c.ativa }).eq("id", c.id);
        if (u.error) return alert(erroBanco(u.error));
        c.ativa = !c.ativa; cadContas(el);
      };
    });
  }

  function cadPlano(el) {
    var d = F.dados, grupos = [], por = {};
    L.ordenarPlano(d.plano).forEach(function (c) { if (!por[c.grupo]) { por[c.grupo] = []; grupos.push(c.grupo); } por[c.grupo].push(c); });
    var h = '<p class="muted small">É a lista de categorias dos lançamentos. O bloco de cada categoria define onde ela aparece na escada do resultado. Você pode renomear e inativar; para mudar o bloco, fale com a OTIMIZE.</p>';
    grupos.forEach(function (g) {
      var bloco = por[g][0].bloco;
      h += '<h4 class="grupo-tit">' + esc(g) + ' <span class="est">' + esc(BLOCO_ROTULO[bloco]) + "</span></h4><ul class=\"cats\">";
      por[g].forEach(function (c) {
        h += "<li" + (c.ativa ? "" : ' class="inativa"') + "><span>" + esc(c.nome) + (c.ativa ? "" : ' <span class="est">inativa</span>') + '</span><span>' + (ehFixa(c) ? '<span class="est">fixa</span>' + dica("Esta categoria é a base do cálculo do CMV e não pode ser renomeada nem inativada. Para controle de estoque mais detalhado, a empresa precisa de outro sistema.") :
          '<button class="btn sec peq" data-ren="' + esc(c.id) + '">Renomear</button> ' +
          (c.bloco === "neutro" ? "" : '<button class="btn sec peq" data-at="' + esc(c.id) + '">' + (c.ativa ? "Inativar" : "Reativar") + "</button>")) + "</span></li>";
      });
      h += "</ul>";
    });
    h += '<h3 style="margin-top:20px">Nova categoria</h3><form id="f-plano" class="form-cad"><div class="linha"><div>' + rotulo("Grupo", "O grupo define o bloco do resultado em que a categoria aparece.", "n-grupo") +
      '<select id="n-grupo" name="grupo">' + grupos.filter(function (g) { return por[g][0].bloco !== "neutro"; }).map(function (g) { return "<option>" + esc(g) + "</option>"; }).join("") + "</select></div>" +
      "<div>" + rotulo("Nome da categoria", "Pode digitar do seu jeito: o prefixo do grupo (por exemplo “Adm - ”) é colocado automaticamente.", "n-nome") + '<input id="n-nome" name="nome" maxlength="80" required></div></div><div id="n-msg"></div><div class="acoes"><button class="btn" type="submit">Adicionar categoria</button></div></form>';
    h += '<div class="passo"><p class="muted small">Categorias conferidas? Pode começar a lançar.</p><a class="btn" href="#/financeiro/inicio">Pronto, ir para o início →</a></div>';
    el.innerHTML = h;
    $("#f-plano", el).onsubmit = async function (ev) {
      ev.preventDefault();
      var g = ev.target.elements.grupo.value, nome = ev.target.elements.nome.value.trim(), msg = $("#n-msg", el);
      if (!nome) return (msg.innerHTML = aviso("erro", "Dê um nome para a categoria."));
      nome = L.nomeCategoria(nome, por[g]);
      if (!nome) return (msg.innerHTML = aviso("erro", "Dê um nome para a categoria."));
      var modelo = por[g][0], ordem = Math.max.apply(null, por[g].map(function (c) { return c.ordem; })) + 1;
      var ins = await db.from("plano_contas").insert({ empresa_id: F.empId, bloco: modelo.bloco, grupo: g, nome: nome, sentido: modelo.sentido, ordem: ordem }).select().single();
      if (ins.error) return (msg.innerHTML = aviso("erro", erroBanco(ins.error)));
      d.plano.push(ins.data); indexar(); cadPlano(el);
    };
    $$("[data-ren]", el).forEach(function (b) {
      b.onclick = function () {
        var c = d.planoPorId[b.getAttribute("data-ren")];
        dialogo("Renomear categoria", rotulo("Novo nome", "", "rn-nome") + '<input id="rn-nome" name="nome" maxlength="80" required value="' + esc(c.nome) + '">', "Salvar", async function (form) {
          var outros = d.plano.filter(function (x) { return x.grupo === c.grupo && x.id !== c.id; });
          var nome = L.nomeCategoria(form.elements.nome.value, outros.length ? outros : [c]); if (!nome) return "Dê um nome para a categoria.";
          var u = await db.from("plano_contas").update({ nome: nome }).eq("id", c.id);
          if (u.error) return erroBanco(u.error);
          c.nome = nome;
        });
      };
    });
    $$("[data-at]", el).forEach(function (b) {
      b.onclick = async function () {
        var c = d.planoPorId[b.getAttribute("data-at")];
        var u = await db.from("plano_contas").update({ ativa: !c.ativa }).eq("id", c.id);
        if (u.error) return alert(erroBanco(u.error));
        c.ativa = !c.ativa; cadPlano(el);
      };
    });
  }

  function cadPessoas(el) {
    var d = F.dados, uso = {};
    d.lancs.forEach(function (l) { if (l.pessoa_id) uso[l.pessoa_id] = (uso[l.pessoa_id] || 0) + 1; });
    var h = '<p class="muted small">Clientes e fornecedores são criados na hora do lançamento. Aqui você corrige nomes repetidos ou escritos errado.</p>';
    if (!d.pessoas.length) h += '<div class="vazio">Ainda não há clientes ou fornecedores.</div>';
    else {
      h += '<input id="p-busca" placeholder="Buscar pelo nome…" style="max-width:340px;margin-bottom:10px"><div class="tabela-rolagem"><table class="lista"><thead><tr><th>Nome</th><th class="num">Lançamentos</th><th></th></tr></thead><tbody id="p-corpo">';
      d.pessoas.forEach(function (p) {
        h += '<tr data-n="' + esc(p.nome_normalizado) + '"' + (p.ativa ? "" : ' class="inativa"') + '><td data-label="Nome">' + esc(p.nome) + (p.ativa ? "" : ' <span class="est">inativo</span>') + '</td><td class="num" data-label="Lançamentos">' + (uso[p.id] || 0) +
          '</td><td class="acoes-linha"><button class="btn sec peq" data-ren="' + esc(p.id) + '">Renomear</button> <button class="btn sec peq" data-at="' + esc(p.id) + '">' + (p.ativa ? "Inativar" : "Reativar") + "</button></td></tr>";
      });
      h += "</tbody></table></div>";
    }
    el.innerHTML = h;
    var busca = $("#p-busca", el);
    if (busca) busca.oninput = function () {
      var q = L.normalizar(this.value);
      $$("#p-corpo tr", el).forEach(function (tr) { tr.hidden = q && tr.getAttribute("data-n").indexOf(q) < 0; });
    };
    $$("[data-ren]", el).forEach(function (b) {
      b.onclick = function () {
        var p = d.pessoaPorId[b.getAttribute("data-ren")];
        dialogo("Renomear", rotulo("Novo nome", "", "pn-nome") + '<input id="pn-nome" name="nome" maxlength="120" required value="' + esc(p.nome) + '">', "Salvar", async function (form) {
          var nome = form.elements.nome.value.trim(); if (!nome) return "Digite o nome.";
          var u = await db.from("pessoas").update({ nome: nome }).eq("id", p.id).select().single();
          if (u.error) return erroBanco(u.error);
          Object.assign(p, u.data); indexar();
        });
      };
    });
    $$("[data-at]", el).forEach(function (b) {
      b.onclick = async function () {
        var p = d.pessoaPorId[b.getAttribute("data-at")];
        var u = await db.from("pessoas").update({ ativa: !p.ativa }).eq("id", p.id);
        if (u.error) return alert(erroBanco(u.error));
        p.ativa = !p.ativa; cadPessoas(el);
      };
    });
  }

  function cadEstoque(el, params) {
    var d = F.dados, ativo = !!(d.cfg && d.cfg.controla_estoque), hoje = A.hojeISO(), anoAtual = +hoje.slice(0, 4);
    var ano = params && params.get("ano") ? +params.get("ano") : anoAtual;
    var us = d.unidades.filter(function (u) { return u.ativa; });
    var un = (params && params.get("un") && d.unidadePorId[params.get("un")]) ? params.get("un") : (unidadePadrao() || (us[0] && us[0].id));
    var h = '<p class="muted small">Por padrão, o que a empresa compra para revender entra como gasto no mês da compra (categoria “VAR - Mercadoria”). Isso funciona bem quando o estoque se repõe e não muda muito. ' +
      "Quem quiser mais precisão conta o estoque no fim de cada mês, a custo, e o painel passa a calcular o <b>CMV = estoque inicial + compras − estoque final</b>.</p>" +
      '<label class="chk"><input type="checkbox" id="e-ativo"' + (ativo ? " checked" : "") + "> Controlar o estoque e calcular o CMV" +
      dica("Desligado: as compras de mercadorias são o gasto do mês. Ligado: o gasto passa a ser o CMV, nos meses em que você informar o estoque final e o do mês anterior. Nos meses sem contagem o painel usa as compras e avisa no Resultado.") + "</label>";
    if (!ativo) { el.innerHTML = h; $("#e-ativo", el).onchange = function () { salvarCfg(this.checked); }; return; }
    var ms = {}; (d.estoques || []).forEach(function (e) { if (e.unidade_id === un) ms[e.mes.slice(0, 7)] = e; });
    h += '<div class="linha">' + (us.length > 1 ? '<div class="fixo"><label for="e-un">CNPJ</label><select id="e-un">' + us.map(function (u) { return '<option value="' + esc(u.id) + '"' + (u.id === un ? " selected" : "") + ">" + esc(u.nome) + "</option>"; }).join("") + "</select></div>" : "") +
      '<div class="fixo"><label for="e-ano">Ano</label><select id="e-ano">' + [anoAtual - 1, anoAtual, anoAtual + 1].map(function (a) { return "<option" + (a === ano ? " selected" : "") + ">" + a + "</option>"; }).join("") + "</select></div></div>" +
      '<p class="small muted">Digite o valor do estoque no <b>último dia</b> de cada mês, <b>a preço de custo</b> (o que a mercadoria custou, não o preço de venda). Dezembro do ano anterior serve de estoque inicial de janeiro. Deixe em branco o mês que não foi contado.</p>' +
      '<form id="e-form" class="fin"><div class="tabela-rolagem"><table class="lista"><thead><tr><th>Fim de</th><th class="num">Estoque a custo (R$)</th></tr></thead><tbody>';
    var chaves = [(ano - 1) + "-12"]; for (var m = 1; m <= 12; m++) chaves.push(ano + "-" + (m < 10 ? "0" : "") + m);
    chaves.forEach(function (k) {
      var mes = +k.slice(5, 7), e = ms[k];
      h += '<tr><td data-label="Fim de">' + MESES[mes - 1] + "/" + k.slice(0, 4) + '</td><td class="num" data-label="Estoque a custo (R$)"><input name="m_' + k + '" inputmode="decimal" class="est-in" placeholder="não contado" value="' + (e ? esc(L.numeroBR(L.emCentavos(e.valor))) : "") + '"></td></tr>';
    });
    h += '</tbody></table></div><div id="e-msg"></div><div class="acoes"><button class="btn" type="submit">Salvar estoque</button></div></form>';
    el.innerHTML = h;
    $("#e-ativo", el).onchange = function () { salvarCfg(this.checked); };
    var su = $("#e-un", el); if (su) su.onchange = function () { location.hash = "#/financeiro/cadastros?aba=estoque&ano=" + ano + "&un=" + this.value; };
    $("#e-ano", el).onchange = function () { location.hash = "#/financeiro/cadastros?aba=estoque&ano=" + this.value + "&un=" + un; };
    $("#e-form", el).onsubmit = async function (ev) {
      ev.preventDefault();
      var msg = $("#e-msg", el), rows = [], apagar = [], erro = "";
      chaves.forEach(function (k) {
        var txt = this.elements["m_" + k].value.trim(), atual = ms[k];
        if (!txt) { if (atual) apagar.push(atual); return; }
        var cent = L.parseValor(txt);
        if (isNaN(cent) || cent < 0) { erro = "Valor inválido em " + MESES[+k.slice(5, 7) - 1] + "/" + k.slice(0, 4) + ". Use números positivos, por exemplo 12.500,00."; return; }
        rows.push({ empresa_id: F.empId, unidade_id: un, mes: k + "-01", valor: L.paraBanco(cent) });
      }, this);
      if (erro) { msg.className = "msg erro"; msg.textContent = erro; return; }
      var btn = $("button[type=submit]", el); btn.disabled = true;
      var r = rows.length ? await db.from("estoques").upsert(rows, { onConflict: "unidade_id,mes" }).select() : { data: [] };
      if (r.error) { btn.disabled = false; msg.className = "msg erro"; msg.textContent = erroBanco(r.error); return; }
      for (var i = 0; i < apagar.length; i++) {
        var rd = await db.from("estoques").delete().eq("id", apagar[i].id);
        if (rd.error) { btn.disabled = false; msg.className = "msg erro"; msg.textContent = erroBanco(rd.error); return; }
      }
      var chv = chaves.map(function (k) { return k + "-01"; });
      d.estoques = d.estoques.filter(function (e) { return !(e.unidade_id === un && chv.indexOf(e.mes) >= 0); }).concat(r.data || []);
      btn.disabled = false; msg.className = "msg ok"; msg.textContent = "Estoque salvo. O Resultado já usa estes valores.";
    };
    async function salvarCfg(v) {
      var r = await db.from("financeiro_config").upsert({ empresa_id: F.empId, controla_estoque: v, atualizado_em: new Date().toISOString() }, { onConflict: "empresa_id" }).select();
      if (r.error) { alert(erroBanco(r.error)); d.cfg = d.cfg || {}; F.rerender(); return; }
      d.cfg = r.data && r.data[0] ? r.data[0] : { empresa_id: F.empId, controla_estoque: v };
      F.rerender();
    }
  }
  function cadUnidades(el) {
    var d = F.dados;
    var h = '<p class="muted small">Cada CNPJ da empresa é uma unidade. Contas financeiras pertencem a uma unidade; categorias, clientes e fornecedores são comuns a todas. Só a OTIMIZE cadastra unidades.</p>' +
      '<div class="tabela-rolagem"><table class="lista"><thead><tr><th>Nome</th><th>CNPJ</th><th></th></tr></thead><tbody>';
    d.unidades.forEach(function (u) {
      h += "<tr" + (u.ativa ? "" : ' class="inativa"') + '><td data-label="Nome">' + esc(u.nome) + (u.ativa ? "" : ' <span class="est">inativa</span>') + '</td><td data-label="CNPJ">' + esc(u.cnpj || "") + '</td><td class="acoes-linha"><button class="btn sec peq" data-ed="' + esc(u.id) + '">Editar</button></td></tr>';
    });
    h += '</tbody></table></div><h3 style="margin-top:20px">Nova unidade (CNPJ)</h3><form id="f-un" class="form-cad"><div class="linha"><div>' + rotulo("Nome", "Como a unidade será chamada nas telas.", "u-nome") + '<input id="u-nome" name="nome" maxlength="80" required></div>' +
      "<div>" + rotulo("CNPJ", "", "u-cnpj") + '<input id="u-cnpj" name="cnpj" maxlength="20"></div></div><div id="u-msg"></div><div class="acoes"><button class="btn" type="submit">Adicionar unidade</button></div></form>';
    el.innerHTML = h;
    $("#f-un", el).onsubmit = async function (ev) {
      ev.preventDefault();
      var nome = ev.target.elements.nome.value.trim(), msg = $("#u-msg", el);
      if (!nome) return (msg.innerHTML = aviso("erro", "Dê um nome para a unidade."));
      var ins = await db.from("unidades").insert({ empresa_id: F.empId, nome: nome, cnpj: ev.target.elements.cnpj.value.trim() || null }).select().single();
      if (ins.error) return (msg.innerHTML = aviso("erro", erroBanco(ins.error)));
      d.unidades.push(ins.data); indexar(); F.rerender();
    };
    $$("[data-ed]", el).forEach(function (b) {
      b.onclick = function () {
        var u = d.unidadePorId[b.getAttribute("data-ed")];
        dialogo("Editar unidade", rotulo("Nome", "", "ue-nome") + '<input id="ue-nome" name="nome" maxlength="80" required value="' + esc(u.nome) + '">' +
          rotulo("CNPJ", "", "ue-cnpj") + '<input id="ue-cnpj" name="cnpj" maxlength="20" value="' + esc(u.cnpj || "") + '">' +
          '<label class="chk"><input type="checkbox" name="ativa"' + (u.ativa ? " checked" : "") + "><span>Unidade ativa</span></label>", "Salvar", async function (form) {
          var campos = { nome: form.elements.nome.value.trim(), cnpj: form.elements.cnpj.value.trim() || null, ativa: form.elements.ativa.checked };
          if (!campos.nome) return "Dê um nome para a unidade.";
          var r = await db.from("unidades").update(campos).eq("id", u.id);
          if (r.error) return erroBanco(r.error);
          Object.assign(u, campos);
        });
      };
    });
  }

  window.PainelFinanceiro = { montar: montar };
})();
