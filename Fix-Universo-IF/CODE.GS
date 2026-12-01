/**
 * UNIVERSO IF AVALIA 2026
 * Backend Google Apps Script + Google Sheets
 * 
 * Versão Final Blindada e Otimizada (Corrigida)
 */

const SHEETS = {
  projetos: [
    "Projetos",
    [
      "id",
      "titulo",
      "modalidade",
      "area_tematica",
      "data",
      "inicio",
      "fim",
      "formato",
      "local",
      "fontes_paginas"
    ]
  ],
  codigos: [
    "Codigos",
    [
      "hash_codigo",
      "ativo",
      "criado_em",
      "projetos_atribuidos",
      "hash_dispositivo"
    ]
  ],
  avaliacoes: [
    "Avaliacoes",
    [
      "id_requisicao_hash",
      "hash_codigo",
      "id_projeto",
      "c1_inovacao",
      "c2_clareza",
      "c3_relevancia",
      "c4_demonstracao",
      "nota_ponderada",
      "recibo",
      "criado_em",
      "estado"
    ]
  ],
  config: [
    "Configuracao",
    ["chave", "valor"]
  ]
};

const CRITERIA_COUNT = 4;
const ASSIGNMENTS_PER_CODE = 3;
const RANKING_MINIMUM_DEFAULT = 5;

const CATALOG_SOURCE_URL =
  "https://raw.githubusercontent.com/jhonbb12/REPOSITORIO-TEST-GPT/32ce9162cd45e41323fc5a2e2c09fdf7cb20ce71/public/data/projects.json.gz";

/* =========================================================
   CONFIGURAÇÃO INICIAL
========================================================= */

function setupSheets() {
  const ss = openSpreadsheet_();

  Object.values(SHEETS).forEach(definition => {
    ensureSheet_(ss, definition);
  });

  ensureCodeAssignmentsColumn_(ss);

  const configSheet = ensureSheet_(ss, SHEETS.config);

  const existing = configSheet
    .getDataRange()
    .getValues()
    .slice(1)
    .map(row => String(row[0]));

  const defaults = [
    ["voting_status", "CLOSED"],
    ["ranking_minimum", String(RANKING_MINIMUM_DEFAULT)],
    ["catalog_version", "1.0"],
    ["assignments_per_code", String(ASSIGNMENTS_PER_CODE)]
  ];

  defaults.forEach(item => {
    if (!existing.includes(item[0])) {
      configSheet.appendRow(item);
    }
  });

  SpreadsheetApp.flush();
  return "Abas verificadas com sucesso. Sistema pronto.";
}

/* =========================================================
   SEGURANÇA ADMINISTRATIVA
========================================================= */

function requireAdmin_(providedSecret) {
  const savedSecret = PropertiesService
    .getScriptProperties()
    .getProperty("ADMIN_SECRET");

  if (!savedSecret || savedSecret.length < 24) {
    throw new Error("ADMIN_SECRET não configurada corretamente nas propriedades do script.");
  }

  if (
    typeof providedSecret !== "string" ||
    providedSecret.length !== savedSecret.length ||
    providedSecret !== savedSecret
  ) {
    throw new Error("Acesso administrativo não autorizado.");
  }

  return true;
}

/* =========================================================
   IMPORTAÇÃO DO CATÁLOGO
========================================================= */

function importProjectsFromCatalog(adminSecret, confirmation) {
  requireAdmin_(adminSecret);

  if (confirmation !== "SUBSTITUIR_CATALOGO") {
    throw new Error('Confirmação obrigatória: use "SUBSTITUIR_CATALOGO".');
  }

  const ss = openSpreadsheet_();
  const projectSheet = ensureSheet_(ss, SHEETS.projetos);
  const voteSheet = ensureSheet_(ss, SHEETS.avaliacoes);

  if (voteSheet.getLastRow() > 1) {
    throw new Error("Importação bloqueada: já existem avaliações registradas.");
  }

  const response = UrlFetchApp.fetch(CATALOG_SOURCE_URL, {
    muteHttpExceptions: true,
    followRedirects: true
  });

  if (response.getResponseCode() !== 200) {
    throw new Error("Falha ao obter catálogo. HTTP " + response.getResponseCode());
  }

  const catalog = JSON.parse(
    Utilities.ungzip(response.getBlob()).getDataAsString("UTF-8")
  );

  if (!catalog || !Array.isArray(catalog.projetos)) {
    throw new Error("Schema ou estrutura de projetos inválida.");
  }

  const projects = catalog.projetos;
  const rows = projects.map(project => {
    const sources = Array.isArray(project.fontes) ? project.fontes : [];
    return [
      project.id,
      project.titulo || "",
      project.modalidade || "",
      project.area_tematica || "",
      project.data || "",
      project.inicio || "",
      project.fim || "",
      project.formato || "",
      project.local || "",
      sources.map(s => String(s.arquivo || "") + "#" + String(s.pagina || "")).join("; ")
    ];
  });

  projectSheet.clearContents();
  projectSheet.getRange(1, 1, 1, SHEETS.projetos[1].length).setValues([SHEETS.projetos[1]]);
  projectSheet.getRange(2, 1, rows.length, rows[0].length).setNumberFormat("@");
  projectSheet.getRange(2, 1, rows.length, rows[0].length).setValues(rows);

  SpreadsheetApp.flush();
  return "Importação concluída com sucesso: " + rows.length + " projetos.";
}

/* =========================================================
   CADASTRO DE CÓDIGOS
========================================================= */

function registerCode(token, adminSecret) {
  requireAdmin_(adminSecret);

  const value = String(token || "").trim();
  if (value.length < 24 || value.length > 256) {
    throw new Error("O código precisa ter entre 24 e 256 caracteres.");
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);

  try {
    const ss = openSpreadsheet_();
    const sheet = ensureCodeAssignmentsColumn_(ss);
    const hash = sha256_(value);
    const rows = sheet.getDataRange().getValues();

    const alreadyExists = rows.some((row, index) => index > 0 && row[0] === hash);
    if (alreadyExists) {
      throw new Error("Código já cadastrado.");
    }

    sheet.appendRow([hash, true, new Date(), "", ""]);
    const rowNumber = sheet.getLastRow();

    assignProjectsToCode_(ss, sheet, rowNumber);
    SpreadsheetApp.flush();

    return { ok: true, message: "Código cadastrado com sucesso." };
  } finally {
    lock.releaseLock();
  }
}

/* =========================================================
   CONSULTA DE ATRIBUIÇÕES
========================================================= */

/**
 * Gera ou recupera o código individual vinculado ao identificador persistente deste navegador.
 * O backend armazena somente o hash do código e o hash do identificador do navegador.
 */
function generateParticipationCode(deviceId) {
  const device = String(deviceId || "").trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(device)) return { ok: false, error: "DISPOSITIVO_INVÁLIDO" };

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const ss = openSpreadsheet_();
    const sheet = ensureCodeAssignmentsColumn_(ss);
    const deviceCol = ensureCodeDeviceColumn_(sheet);
    const deviceHash = sha256_(device);
    const rows = sheet.getDataRange().getValues();
    const existingIndex = rows.findIndex((row, i) => i > 0 && String(row[deviceCol - 1] || "") === deviceHash);

    const secret = getOrCreateCodeGenerationSecret_();
    const token = "IF26-" + sha256_(secret + "|" + device).slice(0, 32).toUpperCase();
    const tokenHash = sha256_(token);

    if (existingIndex >= 0) {
      if (!isActive_(rows[existingIndex][1])) return { ok: false, error: "CODIGO_INATIVO" };
      return { ok: true, code: token, existing: true, message: "Código individual já registrado neste navegador." };
    }

    if (rows.some((row, i) => i > 0 && row[0] === tokenHash)) {
      throw new Error("Colisão excepcional na geração do código. Tente novamente.");
    }

    const projectCount = ensureSheet_(ss, SHEETS.projetos).getDataRange().getValues().slice(1).filter(row => row[0]).length;
    if (projectCount < ASSIGNMENTS_PER_CODE) return { ok: false, error: "PROJETOS_INSUFICIENTES" };

    sheet.appendRow([tokenHash, true, new Date(), "", deviceHash]);
    const rowNumber = sheet.getLastRow();
    const assigned = assignProjectsToCode_(ss, sheet, rowNumber);
    if (assigned.length !== ASSIGNMENTS_PER_CODE) {
      sheet.getRange(rowNumber, 2).setValue(false);
      throw new Error("Não foi possível atribuir os três projetos ao código.");
    }

    SpreadsheetApp.flush();
    return { ok: true, code: token, existing: false, projectIds: assigned, message: "Código individual gerado e registrado." };
  } finally {
    lock.releaseLock();
  }
}

function getOrCreateCodeGenerationSecret_() {
  const props = PropertiesService.getScriptProperties();
  let secret = props.getProperty("CODE_GENERATION_SECRET");
  if (!secret) {
    secret = Utilities.getUuid().replace(/-/g, "") + Utilities.getUuid().replace(/-/g, "");
    props.setProperty("CODE_GENERATION_SECRET", secret);
  }
  return secret;
}

function getAssignedProjectsForCode(token, deviceId) {
  const value = String(token || "").trim();
  const device = String(deviceId || "").trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(device)) return { ok: false, error: "DISPOSITIVO_INVÁLIDO" };

  if (!value || value.length > 256) {
    return { ok: false, error: "CÓDIGO_INVÁLIDO" };
  }

  if (isRateLimited_(value)) {
    return { ok: false, error: "MUITAS_TENTATIVAS" };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);

  try {
    const ss = openSpreadsheet_();
    const codeSheet = ensureCodeAssignmentsColumn_(ss);
    const codeHash = sha256_(value);
    const codes = codeSheet.getDataRange().getValues();

    const index = codes.findIndex((row, i) => i > 0 && row[0] === codeHash && isActive_(row[1]));

    if (index < 0) {
      recordInvalidAttempt_(codeHash);
      return { ok: false, error: "CÓDIGO_INVÁLIDO" };
    }

    const rowNumber = index + 1;
    const deviceCol = ensureCodeDeviceColumn_(codeSheet);
    const deviceHash = sha256_(device);
    const savedDeviceHash = String(codeSheet.getRange(rowNumber, deviceCol).getValue() || "");
    if (savedDeviceHash && savedDeviceHash !== deviceHash) return { ok: false, error: "DISPOSITIVO_DIFERENTE" };
    if (!savedDeviceHash) {
      codeSheet.getRange(rowNumber, deviceCol).setValue(deviceHash);
      SpreadsheetApp.flush();
    }

    let assignedIds = parseAssignments_(codes[index][3]);

    if (!assignedIds.length) {
      assignedIds = assignProjectsToCode_(ss, codeSheet, rowNumber);
    }

    const voteRows = ensureSheet_(ss, SHEETS.avaliacoes).getDataRange().getValues().slice(1);
    const completedProjectIds = [
      ...new Set(
        voteRows
          .filter(row => row[1] === codeHash && String(row[10]).toUpperCase() === "VALID")
          .map(row => String(row[2]))
      )
    ];

    return {
      ok: true,
      projectIds: assignedIds,
      completedProjectIds: completedProjectIds
    };
  } finally {
    lock.releaseLock();
  }
}

/* =========================================================
   DISTRIBUIÇÃO DE PROJETOS
========================================================= */

function assignProjectsToCode_(ss, codeSheet, rowNumber) {
  const current = codeSheet.getRange(rowNumber, 4).getValue();
  const existing = parseAssignments_(current);

  if (existing.length === ASSIGNMENTS_PER_CODE) {
    return existing;
  }

  const projectRows = ensureSheet_(ss, SHEETS.projetos).getDataRange().getValues().slice(1).filter(row => row[0]);
  if (projectRows.length < ASSIGNMENTS_PER_CODE) {
    throw new Error("Projetos insuficientes para atribuição.");
  }

  const codes = codeSheet.getDataRange().getValues();
  const assignmentCounts = {};
  projectRows.forEach(p => { assignmentCounts[String(p[0])] = 0; });

  codes.slice(1).forEach(row => {
    if (!row[3]) return;
    parseAssignments_(row[3]).forEach(id => {
      if (assignmentCounts[id] !== undefined) assignmentCounts[id]++;
    });
  });

  const selected = [];
  function chooseLeastAssigned(candidates) {
    const available = candidates.filter(p => !selected.includes(String(p[0])));
    if (!available.length) return null;
    available.sort((a, b) => (assignmentCounts[String(a[0])] || 0) - (assignmentCounts[String(b[0])] || 0));
    return available[0];
  }

  const national = projectRows.filter(p => String(p[2]) === "Mostra Nacional");
  const extension = projectRows.filter(p => String(p[2]) === "Mostra de Extensão");

  const first = chooseLeastAssigned(national);
  const second = chooseLeastAssigned(extension);
  if (first) selected.push(String(first[0]));
  if (second) selected.push(String(second[0]));

  const third = chooseLeastAssigned(projectRows);
  if (third) selected.push(String(third[0]));

  codeSheet.getRange(rowNumber, 4).setValue(JSON.stringify(selected));
  return selected;
}

/* =========================================================
   CONTROLE DE STATUS DA VOTAÇÃO
========================================================= */

function setVotingStatus(status, adminSecret) {
  requireAdmin_(adminSecret);
  const normalized = String(status || "").toUpperCase();

  if (!["OPEN", "CLOSED"].includes(normalized)) {
    throw new Error("Status inválido. Use OPEN ou CLOSED.");
  }

  const ss = openSpreadsheet_();
  const sheet = ensureSheet_(ss, SHEETS.config);
  const rows = sheet.getDataRange().getValues();
  const index = rows.findIndex((row, i) => i > 0 && row[0] === "voting_status");

  if (index < 0) {
    sheet.appendRow(["voting_status", normalized]);
  } else {
    sheet.getRange(index + 1, 2).setValue(normalized);
  }

  SpreadsheetApp.flush();
  return "Status alterado para " + normalized;
}

/* =========================================================
   WEB APP HANDLERS
========================================================= */

function doGet(e) {
  return HtmlService.createTemplateFromFile("Index")
    .evaluate()
    .setTitle("Universo IF Avalia")
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
}

function getProjectsForClient() {
  const ss = openSpreadsheet_();
  const rows = ensureSheet_(ss, SHEETS.projetos).getDataRange().getValues().slice(1);
  return rows.filter(r => r[0]).map(r => ({
    id: String(r[0]),
    titulo: String(r[1] || ""),
    modalidade: String(r[2] || ""),
    area_tematica: String(r[3] || ""),
    data: isoDate_(r[4]),
    inicio: String(r[5] || ""),
    fim: String(r[6] || ""),
    formato: String(r[7] || ""),
    local: String(r[8] || "")
  }));
}

function getRankingForClient() {
  return getPublicRanking_();
}

function submitVoteFromClient(payload) {
  return submitVote_(payload || {});
}

function doPost(e) {
  try {
    const body = JSON.parse(e && e.postData && e.postData.contents || "{}");
    if (body.action !== "submitVote") {
      return json_({ ok: false, error: "AÇÃO_INVÁLIDA" });
    }
    return json_(submitVote_(body));
  } catch (err) {
    return json_({ ok: false, error: "ERRO_INTERNO" });
  }
}

/* =========================================================
   REGISTRO DE VOTO
========================================================= */

function submitVote_(body) {
  const token = String(body.code || "").trim();
  const device = String(body.deviceId || "").trim().toLowerCase();
  const projectId = String(body.projectId || "").trim();
  const requestId = String(body.requestId || "").trim();
  const ratings = body.ratings || {};

  if (!token || !/^[a-f0-9]{64}$/.test(device) || !/^(NAC|EXT)-\d{3}$/.test(projectId) || !requestId) {
    return { ok: false, error: "DADOS_OBRIGATÓRIOS" };
  }

  if (isRateLimited_(token)) {
    return { ok: false, error: "MUITAS_TENTATIVAS" };
  }

  const values = [
    ratings.inovacao,
    ratings.clareza,
    ratings.relevancia,
    ratings.demonstracao
  ];

  if (!values.every(v => Number.isInteger(v) && v >= 1 && v <= 5)) {
    return { ok: false, error: "NOTAS_INVÁLIDAS" };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);

  try {
    const ss = openSpreadsheet_();
    const config = readConfig_(ensureSheet_(ss, SHEETS.config));

    if (config.voting_status !== "OPEN") {
      return { ok: false, error: "VOTAÇÃO_FECHADA" };
    }

    const projectSheet = ensureSheet_(ss, SHEETS.projetos);
    const codeSheet = ensureCodeAssignmentsColumn_(ss);
    const voteSheet = ensureSheet_(ss, SHEETS.avaliacoes);

    const codeHash = sha256_(token);
    const requestHash = sha256_(requestId);

    const projectExists = projectSheet.getDataRange().getValues().some((r, i) => i > 0 && String(r[0]) === projectId);
    if (!projectExists) {
      return { ok: false, error: "PROJETO_INVÁLIDO" };
    }

    const codes = codeSheet.getDataRange().getValues();
    const codeIndex = codes.findIndex((r, i) => i > 0 && r[0] === codeHash && isActive_(r[1]));

    if (codeIndex < 0) {
      recordInvalidAttempt_(codeHash);
      return { ok: false, error: "CÓDIGO_INVÁLIDO" };
    }

    const deviceCol = ensureCodeDeviceColumn_(codeSheet);
    const savedDeviceHash = String(codeSheet.getRange(codeIndex + 1, deviceCol).getValue() || "");
    if (!savedDeviceHash || savedDeviceHash !== sha256_(device)) {
      return { ok: false, error: "DISPOSITIVO_DIFERENTE" };
    }

    let assignedIds = parseAssignments_(codes[codeIndex][3]);
    if (!assignedIds.includes(projectId)) {
      return { ok: false, error: "PROJETO_NAO_ATRIBUIDO" };
    }

    const votes = voteSheet.getDataRange().getValues();
    const previous = votes.find((r, i) => i > 0 && r[0] === requestHash);

    if (previous) {
      const same = previous[1] === codeHash && previous[2] === projectId;
      return same ? { ok: true, receipt: previous[8], repeated: true } : { ok: false, error: "ID_REQUISICAO_REUTILIZADO" };
    }

    const duplicate = votes.some((r, i) => i > 0 && r[1] === codeHash && String(r[2]) === projectId && String(r[10]).toUpperCase() === "VALID");
    if (duplicate) {
      return { ok: false, error: "VOTO_DUPLICADO" };
    }

    const score = round2_(values.reduce((a, b) => a + b, 0) / CRITERIA_COUNT);
    const receipt = Utilities.getUuid();

    voteSheet.appendRow([
      requestHash,
      codeHash,
      projectId,
      ...values,
      score,
      receipt,
      new Date(),
      "VALID"
    ]);

    SpreadsheetApp.flush();
    return { ok: true, receipt: receipt, repeated: false };
  } finally {
    lock.releaseLock();
  }
}

/* =========================================================
   RANKING PÚBLICO
========================================================= */

function getPublicRanking_() {
  const ss = openSpreadsheet_();
  const projectRows = ensureSheet_(ss, SHEETS.projetos).getDataRange().getValues().slice(1);
  const voteRows = ensureSheet_(ss, SHEETS.avaliacoes).getDataRange().getValues().slice(1);

  const totals = new Map();
  voteRows.forEach(row => {
    if (String(row[10]).toUpperCase() !== "VALID") return;
    const id = String(row[2] || "");
    if (!id) return;

    const current = totals.get(id) || { count: 0, criteria: [0, 0, 0, 0], updated: null };
    current.count++;
    for (let i = 0; i < CRITERIA_COUNT; i++) {
      current.criteria[i] += Number(row[i + 3]) || 0;
    }
    if (row[9] instanceof Date && (!current.updated || row[9] > current.updated)) {
      current.updated = row[9];
    }
    totals.set(id, current);
  });

  const config = readConfig_(ensureSheet_(ss, SHEETS.config));
  const minimum = Math.max(RANKING_MINIMUM_DEFAULT, Number(config.ranking_minimum) || RANKING_MINIMUM_DEFAULT);

  const rows = projectRows.filter(r => r[0]).map(row => {
    const total = totals.get(String(row[0])) || { count: 0, criteria: [0, 0, 0, 0], updated: null };
    const average = total.count ? round2_(total.criteria.reduce((a, b) => a + b, 0) / (total.count * CRITERIA_COUNT)) : null;

    return {
      id: String(row[0]),
      titulo: String(row[1] || ""),
      modalidade: String(row[2] || ""),
      total_avaliacoes: total.count,
      media: average,
      medias_criterios: total.count ? total.criteria.map(v => round2_(v / total.count)) : [null, null, null, null],
      atualizado_em: total.updated ? total.updated.toISOString() : null
    };
  });

  const result = [];
  ["Mostra Nacional", "Mostra de Extensão"].forEach(modality => {
    const group = rows.filter(r => r.modalidade === modality);
    const eligible = group.filter(r => r.total_avaliacoes >= minimum).sort((a, b) => b.media - a.media || a.id.localeCompare(b.id));
    const pending = group.filter(r => r.total_avaliacoes < minimum).sort((a, b) => b.total_avaliacoes - a.total_avaliacoes || a.id.localeCompare(b.id));

    eligible.forEach((r, idx) => { result.push({ ...r, colocacao: idx + 1, status: "CLASSIFICADO" }); });
    pending.forEach(r => { result.push({ ...r, colocacao: null, status: "AGUARDANDO_AMOSTRA_MINIMA" }); });
  });

  return result;
}

/* =========================================================
   AUXILIARES
========================================================= */

function openSpreadsheet_() {
  const id = PropertiesService.getScriptProperties().getProperty("SPREADSHEET_ID");
  if (!id) throw new Error("Configure SPREADSHEET_ID nas propriedades do script.");
  return SpreadsheetApp.openById(id);
}

function ensureSheet_(ss, definition) {
  let sheet = ss.getSheetByName(definition[0]);
  if (!sheet) sheet = ss.insertSheet(definition[0]);
  if (sheet.getLastRow() === 0) sheet.appendRow(definition[1]);
  return sheet;
}

function ensureCodeAssignmentsColumn_(ss) {
  const sheet = ensureSheet_(ss, SHEETS.codigos);
  ensureHeaderColumn_(sheet, "projetos_atribuidos");
  ensureHeaderColumn_(sheet, "hash_dispositivo");
  return sheet;
}

function ensureCodeDeviceColumn_(sheet) {
  return ensureHeaderColumn_(sheet, "hash_dispositivo");
}

function ensureHeaderColumn_(sheet, header) {
  const lastCol = Math.max(sheet.getLastColumn(), 1);
  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
  const index = headers.indexOf(header);
  if (index >= 0) return index + 1;
  const newCol = lastCol + 1;
  sheet.getRange(1, newCol).setValue(header);
  return newCol;
}

function readConfig_(sheet) {
  const values = sheet.getDataRange().getValues();
  const output = {};
  values.slice(1).forEach(row => { if (row[0]) output[String(row[0])] = String(row[1]); });
  return output;
}

function isActive_(val) {
  return val === true || String(val).toUpperCase() === "TRUE" || String(val) === "1";
}

function parseAssignments_(val) {
  if (!val) return [];
  try {
    const parsed = JSON.parse(String(val));
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.map(String).filter(id => /^(NAC|EXT)-\d{3}$/.test(id)))];
  } catch (e) {
    return [];
  }
}

function sha256_(val) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(val), Utilities.Charset.UTF_8);
  return bytes.map(b => ("0" + ((b + 256) % 256).toString(16)).slice(-2)).join("");
}

function isRateLimited_(token) {
  const cache = CacheService.getScriptCache();
  return Number(cache.get("attempts_" + sha256_(token)) || 0) >= 12;
}

function recordInvalidAttempt_(codeHash) {
  const cache = CacheService.getScriptCache();
  const key = "attempts_" + codeHash;
  const count = Number(cache.get(key) || 0) + 1;
  cache.put(key, String(count), 600);
}

function round2_(val) { return Math.round(val * 100) / 100; }

function isoDate_(val) {
  if (val instanceof Date && !isNaN(val.getTime())) {
    return Utilities.formatDate(val, Session.getScriptTimeZone(), "yyyy-MM-dd");
  }
  return String(val || "");
}

function json_(val) {
  return ContentService.createTextOutput(JSON.stringify(val)).setMimeType(ContentService.MimeType.JSON);
}
