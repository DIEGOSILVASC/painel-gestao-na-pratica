/* Painel Financeiro (mini ERP) — regras de cálculo, sem tela e sem banco.
   Valores sempre em centavos inteiros dentro dos cálculos, para não errar arredondamento.
   Roda no navegador (window.FinLib) e no Node (module.exports), para poder ser testado. */
(function (raiz) {
  "use strict";

  // ---------- valores ----------
  // Aceita "1.234,56", "1234,56", "R$ 12,5", "12.50", "-300". Devolve centavos (inteiro) ou NaN.
  function parseValor(txt) {
    var t = String(txt == null ? "" : txt).replace(/R\$/gi, "").replace(/\s+/g, "");
    if (!t) return NaN;
    var neg = false;
    if (t.charAt(0) === "-") { neg = true; t = t.slice(1); }
    if (t.indexOf(",") >= 0) t = t.replace(/\./g, "").replace(",", ".");
    else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, "");
    if (!/^\d+(\.\d{1,2})?$/.test(t)) return NaN;
    var c = Math.round(parseFloat(t) * 100);
    return neg ? -c : c;
  }
  function numeroBR(cent) {
    var neg = cent < 0, c = Math.abs(Math.round(cent));
    var inteiro = Math.floor(c / 100), dec = String(c % 100).padStart(2, "0");
    var s = String(inteiro).replace(/\B(?=(\d{3})+(?!\d))/g, ".") + "," + dec;
    return (neg ? "-" : "") + s;
  }
  function moeda(cent) { return (cent < 0 ? "-R$ " : "R$ ") + numeroBR(Math.abs(cent)); }
  function emCentavos(valorBanco) { return Math.round(Number(valorBanco) * 100); }
  function paraBanco(cent) { return Math.round(cent) / 100; }

  // Divide em n parcelas sem perder centavo: o resto vai para as primeiras parcelas.
  function dividirParcelas(totalCent, n) {
    var base = Math.floor(totalCent / n), resto = totalCent - base * n, out = [];
    for (var i = 0; i < n; i++) out.push(base + (i < resto ? 1 : 0));
    return out;
  }

  // ---------- datas (AAAA-MM-DD, sem fuso) ----------
  function partes(iso) { var p = iso.split("-"); return [+p[0], +p[1], +p[2]]; }
  function montar(y, m, d) { return y + "-" + String(m).padStart(2, "0") + "-" + String(d).padStart(2, "0"); }
  function diasDoMes(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
  // Soma meses mantendo o dia; se o mês não tem o dia (31 em fevereiro), usa o último dia.
  function somaMeses(iso, n) {
    var p = partes(iso), idx = p[0] * 12 + (p[1] - 1) + n;
    var y = Math.floor(idx / 12), m = (idx % 12) + 1;
    return montar(y, m, Math.min(p[2], diasDoMes(y, m)));
  }
  function somaDias(iso, n) {
    var p = partes(iso), d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + n));
    return montar(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }
  function primeiroDiaMes(iso) { var p = partes(iso); return montar(p[0], p[1], 1); }
  function ultimoDiaMes(iso) { var p = partes(iso); return montar(p[0], p[1], diasDoMes(p[0], p[1])); }
  function dataBR(iso) { if (!iso) return ""; var p = iso.split("-"); return p[2] + "/" + p[1] + "/" + p[0]; }
  function diaMes(iso) { var p = iso.split("-"); return p[2] + "/" + p[1]; }

  // ---------- nomes ----------
  function normalizar(t) {
    return String(t == null ? "" : t).normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .toLowerCase().replace(/\s+/g, " ").trim();
  }
  function trigramas(t) {
    var set = {}, palavras = normalizar(t).replace(/[^a-z0-9 ]/g, " ").split(" ").filter(Boolean);
    palavras.forEach(function (w) {
      var s = "  " + w + " ";
      for (var i = 0; i < s.length - 2; i++) set[s.substr(i, 3)] = 1;
    });
    return set;
  }
  // Mesma ideia do pg_trgm: parte em comum sobre o total de pedaços de 3 letras.
  function semelhanca(a, b) {
    var A = trigramas(a), B = trigramas(b), inter = 0, total = 0, k;
    for (k in A) { total++; if (B[k]) inter++; }
    for (k in B) if (!A[k]) total++;
    return total ? inter / total : 0;
  }
  // Nomes já cadastrados que se parecem com o que a pessoa digitou (até 5).
  function sugerir(texto, pessoas) {
    var n = normalizar(texto);
    if (n.length < 2) return [];
    return pessoas.filter(function (p) { return p.ativa !== false; }).map(function (p) {
      var pn = p.nome_normalizado || normalizar(p.nome);
      var s = semelhanca(n, pn);
      if (pn.indexOf(n) >= 0) s = Math.max(s, 0.6);
      return { pessoa: p, s: s };
    }).filter(function (x) { return x.s > 0.25; })
      .sort(function (a, b) { return b.s - a.s || a.pessoa.nome.localeCompare(b.pessoa.nome, "pt-BR"); })
      .slice(0, 5).map(function (x) { return x.pessoa; });
  }

  // ---------- status ----------
  function realizado(l, hoje) { return !!l.data_pagamento && l.data_pagamento <= hoje; }
  function statusDe(l, hoje) {
    if (realizado(l, hoje)) return { k: "pago", r: l.tipo === "entrada" ? "Recebido" : "Pago" };
    if (l.data_pagamento) return { k: "agendado", r: "Agendado " + diaMes(l.data_pagamento) };
    if (l.data_vencimento < hoje) return { k: "atrasado", r: "Atrasado" };
    return { k: "aberto", r: l.tipo === "entrada" ? "A receber" : "A pagar" };
  }

  // ---------- geração dos lançamentos de um formulário ----------
  function uuid() {
    if (raiz.crypto && raiz.crypto.randomUUID) return raiz.crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0; return (c === "x" ? r : (r & 3 | 8)).toString(16);
    });
  }
  /* f: { empresaId, unidadeId, tipo, valorCent, pessoaId, planoId, bloco, vencimento, competencia,
          pagamento, contaId, obs, doc, modo: "unico"|"parcelado"|"repetir", n, valorBase: "total"|"parcela" }
     Regras: parcelar muda só o vencimento (competência igual), exceto categoria patrimonial, em que a
     competência de cada parcela acompanha o vencimento. Repetir mensalmente move competência e vencimento. */
  function gerarLancamentos(f) {
    var base = {
      empresa_id: f.empresaId, unidade_id: f.unidadeId, tipo: f.tipo, pessoa_id: f.pessoaId || null,
      conta_plano_id: f.planoId, observacoes: f.obs || null, documento: f.doc || null
    };
    var linhas = [], i;
    if (f.modo === "parcelado" || f.modo === "repetir") {
      var n = f.n, grupo = uuid(), valores;
      if (f.modo === "parcelado" && f.valorBase !== "parcela") valores = dividirParcelas(f.valorCent, n);
      else { valores = []; for (i = 0; i < n; i++) valores.push(f.valorCent); }
      for (i = 0; i < n; i++) {
        var venc = somaMeses(f.vencimento, i), comp;
        if (f.modo === "repetir") comp = somaMeses(f.competencia, i);
        else comp = f.bloco === "patrimonial" ? venc : f.competencia;
        linhas.push(Object.assign({}, base, {
          valor: paraBanco(valores[i]), data_competencia: comp, data_vencimento: venc,
          data_pagamento: null, conta_financeira_id: null,
          grupo_parcelas_id: grupo, parcela_numero: i + 1, parcela_total: n
        }));
      }
    } else {
      linhas.push(Object.assign({}, base, {
        valor: paraBanco(f.valorCent), data_competencia: f.competencia, data_vencimento: f.vencimento,
        data_pagamento: f.pagamento || null, conta_financeira_id: f.pagamento ? f.contaId : null
      }));
    }
    return linhas;
  }

  // ---------- filtros da lista ----------
  /* f: { campo, de, ate, tipo, planoId, pessoaId, status, contaId, unidadeId, busca }
     ctx: { hoje, planoPorId, pessoaPorId } */
  function filtrar(lancs, f, ctx) {
    var campo = f.campo || "data_vencimento", busca = normalizar(f.busca || "");
    var out = lancs.filter(function (l) {
      if (f.unidadeId && l.unidade_id !== f.unidadeId) return false;
      if (f.tipo && l.tipo !== f.tipo) return false;
      if (f.planoId && l.conta_plano_id !== f.planoId) return false;
      if (f.pessoaId && l.pessoa_id !== f.pessoaId) return false;
      if (f.contaId && l.conta_financeira_id !== f.contaId) return false;
      var d = l[campo];
      if (f.de && (!d || d < f.de)) return false;
      if (f.ate && (!d || d > f.ate)) return false;
      if (f.status && f.status !== "todos") {
        var st = statusDe(l, ctx.hoje).k;
        if (f.status === "pendente" && st === "pago") return false;
        if (f.status === "aberto" && st !== "aberto" && st !== "agendado") return false;
        if (f.status === "atrasado" && st !== "atrasado") return false;
        if (f.status === "pago" && st !== "pago") return false;
      }
      if (busca) {
        var p = l.pessoa_id && ctx.pessoaPorId[l.pessoa_id], c = ctx.planoPorId[l.conta_plano_id];
        var texto = normalizar([l.documento, l.observacoes, p && p.nome, c && c.nome].join(" "));
        if (texto.indexOf(busca) < 0) return false;
      }
      return true;
    });
    out.sort(function (a, b) {
      return (a[campo] || "9999") < (b[campo] || "9999") ? -1 : (a[campo] || "9999") > (b[campo] || "9999") ? 1 : 0;
    });
    return out;
  }

  // ---------- saldo por conta ----------
  function saldoPorConta(contas, lancs, hoje) {
    var saldo = {};
    contas.forEach(function (c) { saldo[c.id] = emCentavos(c.saldo_inicial); });
    lancs.forEach(function (l) {
      if (!l.conta_financeira_id || !realizado(l, hoje) || !(l.conta_financeira_id in saldo)) return;
      var v = emCentavos(l.valor);
      saldo[l.conta_financeira_id] += l.tipo === "entrada" ? v : -v;
    });
    return saldo;
  }

  // ---------- resultado (competência) e fluxo de caixa (pagamento) ----------
  /* modo "resultado": usa data_competencia (todos os lançamentos). Modo "caixa": usa data_pagamento (só realizados).
     Sinal: receita e patrimonial = entrada - saída; gastos variáveis e fixos = saída - entrada (valor positivo = gasto).
     Transferências (bloco neutro) ficam fora das linhas. */
  function montarRelatorio(p) {
    var lancs = p.lancs, plano = p.plano, ano = p.ano, hoje = p.hoje, caixa = p.modo === "caixa";
    var campo = caixa ? "data_pagamento" : "data_competencia";
    var porId = {}; plano.forEach(function (c) { porId[c.id] = c; });
    var linhas = {};            // conta_plano_id -> [12 meses]
    var mov = []; for (var i = 0; i < 12; i++) mov.push(0); // variação de caixa no mês (todas as contas, inclui transferências)
    var antes = 0;              // movimento realizado antes do ano
    lancs.forEach(function (l) {
      var c = porId[l.conta_plano_id]; if (!c) return;
      var v = emCentavos(l.valor), s = l.tipo === "entrada" ? v : -v;
      if (caixa && realizado(l, hoje)) {
        var dp = l.data_pagamento;
        if (+dp.slice(0, 4) < ano) antes += s;
        else if (+dp.slice(0, 4) === ano) mov[+dp.slice(5, 7) - 1] += s;
      }
      var d = l[campo];
      if (!d || +d.slice(0, 4) !== ano) return;
      if (caixa && !realizado(l, hoje)) return;
      if (c.bloco === "neutro") return;
      var m = +d.slice(5, 7) - 1;
      var sinal = (c.bloco === "variavel" || c.bloco === "fixo") ? -s : s;
      if (!linhas[c.id]) { linhas[c.id] = []; for (var k = 0; k < 12; k++) linhas[c.id].push(0); }
      linhas[c.id][m] += sinal;
    });
    function zeros() { var a = []; for (var k = 0; k < 12; k++) a.push(0); return a; }
    function soma(a, b, sinal) { return a.map(function (x, k) { return x + sinal * b[k]; }); }
    var blocos = { receita: [], variavel: [], fixo: [], patrimonial: [] };
    var totais = { receita: zeros(), variavel: zeros(), fixo: zeros(), patrimonial: zeros() };
    ordenarPlano(plano).forEach(function (c) {
      if (!blocos[c.bloco]) return;
      var vals = linhas[c.id];
      var forcar = !!(p.cmv && !caixa && c.id === p.cmv.contaId);
      if (!vals && !p.mostrarVazias && !forcar) return;
      vals = vals || zeros();
      blocos[c.bloco].push({ conta: c, valores: vals });
      totais[c.bloco] = soma(totais[c.bloco], vals, 1);
    });
    // CMV (inventário periódico): a linha de compras de mercadorias passa a mostrar EI + compras − EF nos meses com estoque contado.
    // Mês sem contagem (do final ou do início) continua com as compras e fica marcado em semContagem.
    var cmvInfo = null;
    if (p.cmv && !caixa) {
      var itemCmv = blocos.variavel.filter(function (it) { return it.conta.id === p.cmv.contaId; })[0];
      if (itemCmv) {
        var compras = itemCmv.valores, est = p.cmv.estoques || {}, ei = [], ef = [], cmv = [], sem = [];
        for (var m = 0; m < 12; m++) {
          var kf = ano + "-" + (m < 9 ? "0" : "") + (m + 1);
          var ki = m === 0 ? (ano - 1) + "-12" : ano + "-" + (m < 10 ? "0" : "") + m;
          if (est[kf] !== undefined && est[ki] !== undefined) { ei.push(est[ki]); ef.push(est[kf]); cmv.push(est[ki] + compras[m] - est[kf]); }
          else { ei.push(0); ef.push(0); cmv.push(compras[m]); sem.push(m); }
        }
        cmvInfo = { contaId: itemCmv.conta.id, compras: compras, ei: ei, ef: ef, semContagem: sem };
        itemCmv.valores = cmv; itemCmv.cmv = cmvInfo;
        totais.variavel = zeros();
        blocos.variavel.forEach(function (it) { totais.variavel = soma(totais.variavel, it.valores, 1); });
      }
    }
    var margem = soma(totais.receita, totais.variavel, -1);
    var operacional = soma(margem, totais.fixo, -1);
    var variacao = mov.slice(), saldoInicial = (p.saldoInicialBase || 0) + antes, saldos = [], acc = saldoInicial;
    variacao.forEach(function (x) { acc += x; saldos.push(acc); });
    return {
      blocos: blocos, totais: totais, margem: margem, operacional: operacional, cmv: cmvInfo,
      variacao: variacao, saldoInicial: saldoInicial, saldoFinal: saldos
    };
  }

  // ---- Plano de contas: nome padronizado e ordem ----
  var SIGLAS = {};
  ("epi iof inss fgts iss icms ipi iptu ipva irpj csll pis cofins cnpj cpf nf nfe nfs pj pf mei clt rh ti crm erp gps darf cnh pix ted doc gnre fap rat sst pcmso ltcat cipa").split(" ").forEach(function (x) { SIGLAS[x] = 1; });
  function prefixoDoGrupo(irmaos) {
    for (var i = 0; i < irmaos.length; i++) {
      var m = /^(.+?) - /.exec(irmaos[i].nome || "");
      if (m) return m[1];
    }
    return "";
  }
  // Prefixo do grupo + " - " + resto só com a primeira letra maiúscula. Aceita o prefixo já digitado.
  function nomeCategoria(digitado, irmaos) {
    var prefixo = prefixoDoGrupo(irmaos);
    var t = String(digitado || "").replace(/\s+/g, " ").trim();
    if (prefixo) {
      var np = normalizar(prefixo), nt = normalizar(t);
      if (nt === np) t = "";
      else if (nt.indexOf(np) === 0 && /[^a-z0-9]/.test(nt.charAt(np.length))) {
        t = t.slice(prefixo.length).replace(/^[\s\-–—:]+/, "");
      }
    }
    t = t.replace(/^[\s\-–—:]+/, "");
    if (!t) return "";
    t = t.charAt(0).toLocaleUpperCase("pt-BR") + t.slice(1).toLocaleLowerCase("pt-BR");
    t = t.split(/([^A-Za-zÀ-ÿ0-9]+)/).map(function (w) { return SIGLAS[w.toLowerCase()] ? w.toUpperCase() : w; }).join("");
    return prefixo ? prefixo + " - " + t : t;
  }
  function ehOutros(nome) {
    var resto = String(nome || "").replace(/^.+? - /, "");
    return /^outr[oa]s?\b/.test(normalizar(resto));
  }
  // Grupos na ordem original; dentro do grupo, ordem alfabética com "Outros" sempre por último.
  function ordenarPlano(plano) {
    var minimo = {};
    plano.forEach(function (c) { if (minimo[c.grupo] === undefined || c.ordem < minimo[c.grupo]) minimo[c.grupo] = c.ordem; });
    return plano.slice().sort(function (a, b) {
      if (a.grupo !== b.grupo) return minimo[a.grupo] - minimo[b.grupo];
      var oa = ehOutros(a.nome), ob = ehOutros(b.nome);
      if (oa !== ob) return oa ? 1 : -1;
      return String(a.nome).localeCompare(String(b.nome), "pt-BR", { sensitivity: "base" });
    });
  }

  var API = {
    parseValor: parseValor, numeroBR: numeroBR, moeda: moeda, emCentavos: emCentavos, paraBanco: paraBanco,
    dividirParcelas: dividirParcelas, somaMeses: somaMeses, somaDias: somaDias, primeiroDiaMes: primeiroDiaMes,
    ultimoDiaMes: ultimoDiaMes, dataBR: dataBR, diaMes: diaMes, normalizar: normalizar, semelhanca: semelhanca,
    sugerir: sugerir, realizado: realizado, statusDe: statusDe, gerarLancamentos: gerarLancamentos,
    nomeCategoria: nomeCategoria, ordenarPlano: ordenarPlano, filtrar: filtrar, saldoPorConta: saldoPorConta, montarRelatorio: montarRelatorio, uuid: uuid
  };
  if (typeof module !== "undefined" && module.exports) module.exports = API;
  else raiz.FinLib = API;
})(typeof window !== "undefined" ? window : globalThis);
