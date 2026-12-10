// Coletor do Cebraspe (banca organizadora).
//
// Usa a mesma lista pública que o site da banca mostra aos candidatos
// (www.cebraspe.org.br/concursos), lida pela API do próprio site:
//   apis.cebraspe.org.br/cebraspe/eventos/tipo/concursos/   -> fases (Novos, Inscrições Abertas, Em Andamento…)
//   apis.cebraspe.org.br/cebraspe/eventos/<EVENTO>           -> cargos, período de inscrição e arquivos
// Encerrados ficam de fora. A data da prova e as vagas por cargo vêm depois, da
// leitura do edital (coletor/editais.mjs).
//
// Uso: node coletor/cebraspe.mjs  (Node 20+, sem dependências). Lê e atualiza concursos.json.

import { readFile, writeFile } from "node:fs/promises";

const ARQUIVO = new URL("../concursos.json", import.meta.url);
const UA = "LumenPlanRadar/1.0 (+https://github.com/WSkywalker/lumen-radar-dados)";
const API = "https://apis.cebraspe.org.br/cebraspe/eventos";
const PAGINA = "https://www.cebraspe.org.br/concursos/";
const CDN = "https://cdn.cebraspe.org.br/concursos/";
// fase no site -> situação no app
const FASES = { "Novos": "edital_publicado", "Inscrições Abertas": "aberto", "Em Andamento": "andamento" };
const PAUSA_MS = 900;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (t) =>
  String(t ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
const hoje = () => new Date().toISOString().slice(0, 10);

async function json(url) {
  for (let t = 1; t <= 3; t++) {
    try {
      const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
      if (r.ok) return await r.json();
      if (r.status === 404) return null;
    } catch {
      /* tenta de novo */
    }
    await sleep(2000 * t);
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* local, órgão, cargos e área                                          */
/* ------------------------------------------------------------------ */

// nome do estado com a preposição certa
const UFS = {
  AC: "do Acre", AL: "de Alagoas", AP: "do Amapá", AM: "do Amazonas", BA: "da Bahia", CE: "do Ceará",
  DF: "do Distrito Federal", ES: "do Espírito Santo", GO: "de Goiás", MA: "do Maranhão", MT: "de Mato Grosso",
  MS: "de Mato Grosso do Sul", MG: "de Minas Gerais", PA: "do Pará", PB: "da Paraíba", PR: "do Paraná",
  PE: "de Pernambuco", PI: "do Piauí", RJ: "do Rio de Janeiro", RN: "do Rio Grande do Norte",
  RS: "do Rio Grande do Sul", RO: "de Rondônia", RR: "de Roraima", SC: "de Santa Catarina", SP: "de São Paulo",
  SE: "de Sergipe", TO: "do Tocantins",
};

// siglas comuns nos nomes curtos do Cebraspe ("PM AL 26", "PC PE 26", "TJ CE 25 NOTÁRIOS")
const SIGLAS = {
  PM: "Polícia Militar", PC: "Polícia Civil", CBM: "Corpo de Bombeiros Militar", PP: "Polícia Penal",
  PPE: "Polícia Penal", POLC: "Polícia Científica", PCI: "Polícia Científica", TJ: "Tribunal de Justiça",
  TCE: "Tribunal de Contas", MP: "Ministério Público", MPE: "Ministério Público", DPE: "Defensoria Pública",
  PGE: "Procuradoria-Geral do Estado", SEFAZ: "Secretaria da Fazenda", SEAP: "Secretaria de Administração Penitenciária",
  SEDUC: "Secretaria da Educação", SEE: "Secretaria da Educação", SES: "Secretaria da Saúde", DETRAN: "Detran",
  ALE: "Assembleia Legislativa", SEJUS: "Secretaria da Justiça", SEMA: "Secretaria do Meio Ambiente",
  PF: "Polícia Federal", PRF: "Polícia Rodoviária Federal", TRT: "Tribunal Regional do Trabalho",
  TRE: "Tribunal Regional Eleitoral", TRF: "Tribunal Regional Federal", CGU: "Controladoria-Geral da União",
  TCU: "Tribunal de Contas da União", DER: "Departamento de Estradas de Rodagem", TC: "Tribunal de Contas",
  PCDF: "Polícia Civil do Distrito Federal", PMDF: "Polícia Militar do Distrito Federal",
};

/** Partes do nome curto: "PM AL 26" -> { siglas: ["PM"], uf: "AL", resto: "" } */
function partes(abrev) {
  // só o que vem antes do ano: "TJ CE 25 NOTÁRIOS" -> "TJ CE"
  const antes = String(abrev ?? "").replace(/[/_-]/g, " ").split(/\s+\d{2}(?:\d{2})?(?:\s|$)/)[0];
  const tokens = antes.split(/\s+/).filter(Boolean);
  let uf = null;
  const resto = [];
  for (const [i, t] of tokens.entries()) {
    const T = t.toUpperCase();
    if (/^\d{2}(\d{2})?$/.test(T)) continue; // ano
    // UF: token de 2 letras depois da primeira sigla ("PM AL", "AGEPAR PR")
    if (!uf && i > 0 && UFS[T]) {
      uf = T;
      continue;
    }
    resto.push(t);
  }
  return { uf, resto };
}

function titulo(s) {
  const t = String(s).trim();
  if (t !== t.toUpperCase()) return t;
  return t
    .toLowerCase()
    .replace(/(^|[\s(/-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase())
    .replace(/(?<=\s)(De|Do|Da|Dos|Das|E|Em|No|Na|À|Ao|Aos|Às)(?=\s)/g, (w) => w.toLowerCase());
}

/** UF pelo nome por extenso ("Polícia Civil do Estado de Alagoas"). */
function ufDoNome(nome) {
  const t = norm(nome);
  for (const [sigla, ext] of Object.entries(UFS).sort((a, b) => b[1].length - a[1].length)) {
    const n = norm(ext).replace(/^(do|da|de) /, "");
    if (new RegExp(`\\b(do|da|de) (estado (do|da|de) )?${n}\\b`).test(t)) return sigla;
  }
  // nome do estado sozinho ("Alagoas Previdência"); "Pará" fica de fora (confunde com "para")
  for (const [sigla, ext] of Object.entries(UFS).sort((a, b) => b[1].length - a[1].length)) {
    const n = norm(ext).replace(/^(do|da|de) /, "");
    if (sigla !== "PA" && n.length > 4 && new RegExp(`\\b${n}\\b`).test(t)) return sigla;
  }
  return null;
}

function orgaoECargoExtra(ev) {
  const abrev = String(ev.eventoNomeAbreviado ?? "").trim();
  let completo = String(ev.eventoNomeCompleto ?? "").trim();
  // nome "completo" que não é nome: "Adeal_26", "Concurso para provimento do cargo…", "Outorga de delegações…"
  if (/_/.test(completo) || /^(concurso|outorga|sele[cç][aã]o|exame|provimento)\b/i.test(completo)) completo = "";
  // "Câmara dos Deputados 26 Analista Legislativo" -> "Câmara dos Deputados"
  const semAno = completo.replace(/\s+\d{2}(\d{2})?(\s.*)?$/, "").trim();
  if (semAno.length > 5) completo = semAno;
  // "DPE RN", "PREF PORTO VELHO": só siglas em maiúsculas, não é nome por extenso
  if (completo === completo.toUpperCase() && completo.split(/\s+/).every((w) => w.length <= 6)) completo = "";
  const { uf, resto } = partes(abrev);
  const ufFinal = uf ?? ufDoNome(completo);
  const curto = abrev.replace(/\s+\d{2}(\d{2})?\b.*$/, "").trim(); // "PM AL 26" -> "PM AL"
  // sufixo depois do ano: "TJ CE 25 NOTÁRIOS" -> "Notários"; "DPE RN 26 DEFENSOR" -> "Defensor"
  const depois = abrev.match(/\b\d{2}(?:\d{2})?\s+(.+)$/)?.[1] ?? "";

  let nome = null;
  if (completo && norm(completo) !== norm(abrev)) nome = titulo(completo);
  else {
    const sigla = resto[0]?.toUpperCase();
    const ext = sigla ? SIGLAS[sigla] : null;
    if (ext && ufFinal && resto.length === 1) nome = `${ext} ${UFS[ufFinal]} (${curto})`;
    else if (ext && !ufFinal && resto.length === 1) nome = `${ext} (${curto})`;
    else if (sigla === "PREF" && resto.length > 1) nome = `Prefeitura de ${titulo(resto.slice(1).join(" "))}`;
  }
  return { orgao: nome ?? curto ?? abrev, uf: ufFinal, sufixo: depois ? titulo(depois) : "" };
}

/** "CARGO 2: SOLDADO DO QUADRO DE PRAÇAS" -> "Soldado do Quadro de Praças" */
function nomeCargo(area) {
  return titulo(
    String(area ?? "")
      .replace(/^\s*(cargo|especialidade|area|área|perfil|emprego)s?\s*\d*\s*[:–-]\s*/i, "")
      .replace(/^\s*cargo (de|da|do)\s+/i, "")
      .replace(/\s+/g, " ")
      .trim(),
  ).slice(0, 80);
}

const AREAS = [
  ["militar", /bombeiro|exercito|marinha|aeronautica/],
  ["policial", /policia|policial|penal|penitenciar|seguranca publica|guarda (civil )?municipal|perito|pericia|detran|defesa social|seap/],
  ["previdenciaria", /previdencia|prev\b|\binss\b/],
  ["fiscal", /fazenda|sefaz|tribut|fiscal|auditor|receita|controladoria|tribunal de contas|\btce\b/],
  ["tribunais", /tribunal|justica|\btj\b|\btr[tef]\b|ministerio publico|defensoria|\bdpe\b|procuradoria|\bpge\b|notari/],
  ["diplomatica", /relacoes exteriores|itamaraty|diplomat|\birbr\b|\bcacd\b/],
];
const area = (t) => AREAS.find(([, re]) => re.test(norm(t)))?.[0] ?? "administrativa";

/** "De 14/09/2026 até 16/10/2026 às 18:00" -> ["2026-09-14", "2026-10-16"] */
function periodo(s) {
  const ds = [...String(s ?? "").matchAll(/(\d{2})\/(\d{2})\/(\d{4})/g)].map((m) => `${m[3]}-${m[2]}-${m[1]}`);
  return [ds[0] ?? null, ds[1] ?? null];
}

/** Edital de abertura (de preferência a versão consolidada/atualizada, em PDF). */
function editalDeAbertura(ev) {
  const arqs = (Array.isArray(ev.arquivosEdital) ? ev.arquivosEdital : []).filter(
    (a) => /pdf/i.test(a.tipoExtensaoArquivo ?? "") && !/vlibras/i.test(a.descricaoArquivo ?? ""),
  );
  const ed1 = arqs.filter((a) => /edital\s*n\S*\s*1\b(?!\d)/i.test(a.descricaoArquivo ?? "") || /edital de abertura/i.test(a.descricaoArquivo ?? ""));
  const consolidado = arqs.find((a) => /consolidad|vers[aã]o atualizada|atualizad[oa] at[eé]/i.test(a.descricaoArquivo ?? ""));
  const escolhido = consolidado ?? ed1.find((a) => /abertura/i.test(a.descricaoArquivo ?? "")) ?? ed1.at(-1);
  return escolhido ? `${CDN}${ev.eventoURL}/arquivos/${escolhido.nomeArquivo}` : null;
}

/* ------------------------------------------------------------------ */
/* execução                                                            */
/* ------------------------------------------------------------------ */

async function main() {
  const base = JSON.parse(await readFile(ARQUIVO, "utf8"));
  const porId = new Map(base.itens.map((i) => [i.id, i]));

  const fases = (await json(`${API}/tipo/concursos/`)) ?? [];
  const vistos = new Set();
  let lidos = 0;
  for (const fase of Array.isArray(fases) ? fases : []) {
    const situacaoFase = FASES[fase.faseEvento];
    if (!situacaoFase) continue; // encerrados
    for (const curto of fase.eventos ?? []) {
      if (norm(curto.eventoTipo) !== "concursos") continue;
      if (/\b(pss|processo seletivo|selecao|residencia|vestibular|pas|exame)\b/i.test(norm(curto.eventoNomeAbreviado))) continue;
      lidos++;
      const id = `cebraspe:${String(curto.eventoURL).toLowerCase()}`;
      vistos.add(id);
      const ev = (await json(`${API}/${encodeURIComponent(curto.eventoURL)}`)) ?? curto;
      await sleep(PAUSA_MS);

      const { orgao, uf, sufixo } = orgaoECargoExtra(ev);
      const cargos = (Array.isArray(ev.eventoCargos) ? ev.eventoCargos : [])
        .map((c) => nomeCargo(c.area))
        .filter(Boolean);
      let nomes = [...new Set(cargos)];
      // cartórios: "Provimento", "Remoção" não são cargos
      if (/notari|cartori|serventi/i.test(norm(`${curto.eventoNomeAbreviado} ${ev.eventoNomeCompleto ?? ""}`)))
        nomes = ["Cartórios (notários e registradores)"];
      const cargo =
        nomes.length === 0
          ? sufixo || "Diversos cargos"
          : nomes.length <= 3
            ? nomes.join(", ")
            : `${nomes.slice(0, 2).join(", ")} e mais ${nomes.length - 2} cargos`;

      const [ini, fim] = periodo(ev.periodoInscricao);
      const h = hoje();
      let situacao = situacaoFase;
      if (ini && h < ini) situacao = "edital_publicado";
      else if (ini && fim && h >= ini && h <= fim) situacao = "aberto";
      else if (fim && h > fim) situacao = "andamento";
      const arquivos = Array.isArray(ev.arquivosEdital) ? ev.arquivosEdital : [];
      if (arquivos.slice(0, 6).some((a) => /suspens[aã]o d[oa] (concurso|certame)|concurso suspenso/i.test(a.descricaoArquivo ?? "")))
        situacao = "suspenso";
      const edital = editalDeAbertura(ev);
      if (situacaoFase === "edital_publicado" && !edital) situacao = "banca_contratada"; // "Novos" sem edital ainda

      const vagas = Number.parseInt(String(ev.eventoTotalVagas ?? curto.eventoTotalVagas ?? ""), 10);
      const salario = ev.strEventoSalarioMaximo && ev.eventoSalarioMaximo > 0 ? ` Salário até ${ev.strEventoSalarioMaximo}.` : "";
      const anterior = porId.get(id);
      porId.set(id, {
        ...(anterior ?? {}),
        id,
        fonte_chave: id,
        origem: "robo",
        orgao,
        cargo: anterior?.edital_lido && anterior?.cargo && nomes.length === 0 ? anterior.cargo : cargo,
        cargos: nomes.length ? nomes.map((n) => ({ nome: n, vagas: anterior?.cargos?.find((c) => c.nome === n)?.vagas ?? null })) : (anterior?.cargos ?? null),
        area: area(`${orgao} ${cargo} ${curto.eventoNomeAbreviado}`),
        abrangencia: uf ? "estadual" : "federal",
        uf,
        cidade: null,
        latitude: null,
        longitude: null,
        situacao,
        vagas: Number.isFinite(vagas) && vagas > 0 ? vagas : (anterior?.vagas ?? null),
        banca: "Cebraspe",
        inscricoes_inicio: ini,
        inscricoes_fim: fim,
        prova_data: anterior?.prova_data ?? null,
        edital_url: edital ?? anterior?.edital_url ?? `${PAGINA}${curto.eventoURL}`,
        fonte_url: `${PAGINA}${curto.eventoURL}`,
        observacoes: `${curto.eventoNomeAbreviado}.${salario} — fonte: site do Cebraspe.`,
        publicado_em: anterior?.publicado_em ?? h,
        verificado_em: new Date().toISOString(),
        visto_em: new Date().toISOString(),
      });
    }
  }

  // saíram das listas ativas: encerrados (somem do Radar)
  for (const i of porId.values()) {
    if (i.id.startsWith("cebraspe:") && !vistos.has(i.id) && lidos > 0) i.situacao = "encerrado";
  }
  // prova que já passou: fica "em andamento" (resultados, outras etapas)
  for (const i of porId.values()) {
    if (i.id.startsWith("cebraspe:") && i.prova_data && i.prova_data < hoje() && i.situacao !== "encerrado") i.situacao = "andamento";
  }
  const limite = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const itens = [...porId.values()].filter(
    (i) => !(i.id.startsWith("cebraspe:") && i.situacao === "encerrado" && String(i.visto_em) < limite),
  );

  await writeFile(
    ARQUIVO,
    JSON.stringify({ ...base, gerado_em: new Date().toISOString(), total: itens.length, itens }, null, 1) + "\n",
  );
  console.log(`Cebraspe: ${lidos} concursos ativos; total no arquivo ${itens.length}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
