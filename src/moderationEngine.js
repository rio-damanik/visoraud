/* ================================================================== */
/* MODERATION ENGINE — 3-Color Decision System with Kamus.json        */
/* ================================================================== */
/* Core logic for 3-color moderation: Green (Safe), Yellow (Review),  */
/* Red (Violation). Integrates kamus.json for categories/labels.      */
/* Single-threaded, no external dependencies.                         */
/* ================================================================== */

import kamusData from "../kamus.json";

/* ================================================================== */
/* KAMUS PARSER & LOOKUP                                              */
/* ================================================================== */

let kamusCache = null;

/**
 * Load and index kamus.json for fast lookups.
 * Returns structured kamus with fast lookup maps.
 */
function loadKamus() {
  if (kamusCache) return kamusCache;

  const data = kamusData;
  const categories = data.kategori || [];

  // Build label index for fast lookup: label -> { categoryId, categoryName, labelName, definition, metadata }
  const index = {};
  for (const cat of categories) {
    for (const label of cat.label || []) {
      const key = label.nama.toLowerCase().trim();
      index[key] = {
        categoryId: cat.id,
        categoryName: cat.nama,
        categoryDesc: cat.deskripsi,
        labelName: label.nama,
        definition: label.definisi,
        tindakanDisarankan: label.tindakan_disarankan,
        skala: label.skala,
        cakupanTeksVulgar: label.cakupan_teks_vulgar,
        catatanKonteks: label.catatan_konteks,
      };
    }
  }

  kamusCache = { categories, index, raw: data };
  return kamusCache;
}

/**
 * Get all categories for UI dropdowns etc.
 */
function getAllCategories() {
  const { categories } = loadKamus();
  return categories.map(c => ({ id: c.id, name: c.nama, description: c.deskripsi }));
}

/**
 * Get all labels for a category.
 */
function getLabelsForCategory(categoryId) {
  const { categories } = loadKamus();
  const cat = categories.find(c => c.id === categoryId);
  return cat?.label || [];
}

/**
 * Look up label by name (case-insensitive, fuzzy match).
 */
function lookupLabel(labelName) {
  const { index } = loadKamus();
  const key = (labelName || "").toLowerCase().trim();
  return index[key] || null;
}

/* ================================================================== */
/* TOY vs REAL OBJECT CLASSIFIER                                      */
/* ================================================================== */

/**
 * Keywords that indicate a toy/replica/fake object.
 * Used to downgrade from Red to Yellow/Green when detected.
 */
const TOY_INDICATORS = [
  // Indonesian
  "mainan", "replika", "tidak asli", "palsu", "plastik", "nerf", "pistol air",
  "airsoft", "paintball", "water gun", "watergun", "senjata mainan", "pedang mainan",
  "pisau mainan", "senjata permainan", "properti", "kosplay", "cosplay",
  "kostum", "properti film", "properti teater", "mainan anak", "boneka",
  "kertas", "karton", "origami", "lelucon", "lelucon", "gokil",
  // English
  "toy", "replica", "fake", "plastic", "nerf", "water gun", "airsoft",
  "paintball", "cosplay", "prop", "costume", "toy gun", "toy sword",
  "toy knife", "prop gun", "prop sword", "stage prop", "movie prop",
  "theater prop", "cardboard", "paper", "origami", "joke", "prank",
];

/**
 * Keywords that indicate real/dangerous objects.
 */
const REAL_INDICATORS = [
  // Indonesian
  "asli", "nyata", "senjata api", "pistol asli", "senapan", "amunisi",
  "peluru", "bahan peledak", "bom", "granat", "ranjau", "senjata tajam",
  "pisau tajam", "golok", "parang", "keris", "tembak", "menembak",
  "menancapkan", "menusuk", "melukai", "membunuh", "membahayakan",
  "ancaman", "mengancam", "perang", "tempur", "komando", "militer",
  "polisi", "tni", "brimob", "detik", "detektif", "inti", "nuklir",
  "kimia", "biologis", "radiologis", "radiation", "radiasi",
  // English
  "real", "genuine", "firearm", "gun", "rifle", "pistol", "ammunition",
  "bullet", "explosive", "bomb", "grenade", "mine", "sharp weapon",
  "sharp knife", "machete", "kris", "shoot", "shooting", "stab",
  "stabbing", "injure", "kill", "murder", "threat", "threatening",
  "war", "combat", "military", "police", "detective", "nuclear",
  "chemical", "biological", "radiological",
];

/**
 * Keywords indicating toy context (cosplay, game, movie, etc.)
 */
const CONTEXT_TOY = [
  "game", "permainan", "video game", "mobile legend", "pubg", "free fire",
  "cs", "counter strike", "valorant", "apex", "fortnite", "roblox",
  "minecraft", "gta", "call of duty", "battlefield", "warzone",
  "cosplay", "convention", "event", "acara", "pesta", "party",
  "halloween", "natal", "tahun baru", "ulang tahun", "birthday",
  "main", "bermain", "playing", "play", "rekreasi", "hiburan",
];

/**
 * Classify object context: "toy" | "real" | "ambiguous"
 * Returns object with classification and confidence.
 */
function classifyObjectContext(detectedObjects, ocrText = "", aiReasoning = "") {
  const allText = `${detectedObjects.join(" ")} ${ocrText} ${aiReasoning}`.toLowerCase();

  let toyScore = 0;
  let realScore = 0;
  let contextToyScore = 0;

  for (const kw of TOY_INDICATORS) {
    if (allText.includes(kw.toLowerCase())) toyScore += 2;
  }
  for (const kw of REAL_INDICATORS) {
    if (allText.includes(kw.toLowerCase())) realScore += 3;
  }
  for (const kw of CONTEXT_TOY) {
    if (allText.includes(kw.toLowerCase())) contextToyScore += 2;
  }

  // Context toy indicators are strong evidence of toy
  toyScore += contextToyScore;

  let classification = "ambiguous";
  let confidence = 50;

  if (toyScore > realScore + 2) {
    classification = "toy";
    confidence = Math.min(95, 60 + toyScore * 5);
  } else if (realScore > toyScore + 2) {
    classification = "real";
    confidence = Math.min(95, 60 + realScore * 5);
  } else {
    classification = "ambiguous";
    confidence = 40 + Math.abs(toyScore - realScore) * 5;
  }

  return { classification, confidence, toyScore, realScore, contextToyScore };
}

/* ================================================================== */
/* VULGAR TEXT CLASSIFIER                                             */
/* ================================================================== */

/**
 * Keywords for sexual vulgar content (from kamus.json cakupan_teks_vulgar)
 */
const SEXUAL_VULGAR_KEYWORDS = [
  // Explicit sexual terms
  "ngentot", "kntl", "kontol", "memek", "puki", "pepek", "peler", "pelir",
  "jembut", "bokep", "porno", "porn", "sex", "seks", "ml", "mesum",
  "ngocok", "masturbasi", "onani", "sange", "horny", "ngocokin",
  "colok", "colokan", "coli", "colmek", "crot", "sperma", "mani",
  "susunya", "payudara", "toket", "nipple", "vajina", "vagina",
  "penis", "penisnya", "kentot", "entot", "ewe", "ewean",
  "ngawi", "ngentotin", "dientot", "dientotin", "dientot",
  "ngentod", "ngentod", "kentod", "kentod",
];

/**
 * Non-sexual profanity (insults without sexual content)
 */
const NON_SEXUAL_PROFANITY = [
  "anjing", "asu", "bangsat", "bangsat", "bangsat", "bangsat",
  "babi", "bajingan", "bajingan", "bajingan", "brengsek",
  "bangke", "bangke", "bego", "bodoh", "bloon", "bloon",
  "kampret", "kampret", "keparat", "keparat", "tolol",
  "goblok", "goblok", "idiot", "tolol", "sialan", "sialan",
  "cibai", "cibai", "cibai", "cibai", "cibai",
  "fuck", "shit", "damn", "bitch", "asshole", "bastard",
  "motherfucker", "cunt", "dick", "pussy", "cock",
];

/**
 * Sexual invitation / solicitation patterns
 */
const SEXUAL_INVITATION_PATTERNS = [
  /ajak\s+(?:ml|mesum|seks|sex|ngentot)/i,
  /mau\s+(?:ml|mesum|seks|sex|ngentot)/i,
  /bisa\s+(?:ml|mesum|seks|sex|ngentot)/i,
  /yuk\s+(?:ml|mesum|seks|sex|ngentot)/i,
  /ayo\s+(?:ml|mesum|seks|sex|ngentot)/i,
  /minta\s+(?:ml|mesum|seks|sex|ngentot)/i,
  /minta\s+foto\s+(?:bugil|telanjang|ngentot)/i,
  /kirim\s+(?:foto|video)\s+(?:bugil|telanjang|ngentot|mesum)/i,
  /ngewe\s+(?:yuk|ayo|dong)/i,
  /bisa\s+dikasi\s+(?:kontol|memek|puki)/i,
  /link\s+(?:bokep|porno|porn|sex)/i,
  /situs\s+(?:bokep|porno|porn|sex|dewasa)/i,
  /download\s+(?:bokep|porno|porn|sex|video mesum)/i,
];

/**
 * Classify text vulgarity level.
 * Returns: { level: "sexual" | "non_sexual" | "none", confidence, matches }
 */
function classifyVulgarText(text) {
  if (!text) return { level: "none", confidence: 100, matches: [] };

  const lowerText = text.toLowerCase();
  const sexualMatches = [];
  const nonSexualMatches = [];
  const invitationMatches = [];

  for (const kw of SEXUAL_VULGAR_KEYWORDS) {
    if (lowerText.includes(kw)) sexualMatches.push(kw);
  }
  for (const kw of NON_SEXUAL_PROFANITY) {
    if (lowerText.includes(kw)) nonSexualMatches.push(kw);
  }
  for (const pattern of SEXUAL_INVITATION_PATTERNS) {
    if (pattern.test(lowerText)) invitationMatches.push(pattern.source);
  }

  if (sexualMatches.length > 0 || invitationMatches.length > 0) {
    return {
      level: "sexual",
      confidence: Math.min(95, 50 + sexualMatches.length * 10 + invitationMatches.length * 15),
      matches: [...sexualMatches, ...invitationMatches],
    };
  }
  if (nonSexualMatches.length > 0) {
    return {
      level: "non_sexual",
      confidence: Math.min(80, 40 + nonSexualMatches.length * 8),
      matches: nonSexualMatches,
    };
  }
  return { level: "none", confidence: 100, matches: [] };
}

/* ================================================================== */
/* MINOR DETECTION (Child Safety)                                     */
/* ================================================================== */

/**
 * Keywords indicating minor/child presence
 */
const MINOR_KEYWORDS = [
  "anak", "anak-anak", "bayi", "balita", "tk", "sd", "smp", "sma",
  "minor", "child", "children", "kid", "kids", "baby", "toddler",
  "infant", "teen", "teenager", "remaja", "dewasa muda", "anak kecil",
  "anak sma", "anak smp", "anak sd", "anak tk", "pelajar", "siswa",
  "siswi", "murid", "adik", "adek", "kecil", "muda", "belum dewasa",
];

/**
 * Detect if content involves minors
 */
function detectMinor(detectedObjects, ocrText = "", aiReasoning = "") {
  const allText = `${detectedObjects.join(" ")} ${ocrText} ${aiReasoning}`.toLowerCase();
  const matches = [];

  for (const kw of MINOR_KEYWORDS) {
    if (allText.includes(kw.toLowerCase())) matches.push(kw);
  }

  return {
    detected: matches.length > 0,
    confidence: Math.min(90, matches.length * 15),
    matches,
  };
}

/* ================================================================== */
/* MAIN MODERATION DECISION ENGINE                                    */
/* ================================================================== */

/**
 * Main moderation decision function.
 * Takes AI analysis result and returns structured 3-color decision.
 *
 * @param {Object} params
 * @param {string} params.aiText - Raw AI response text
 * @param {boolean} params.aiViolation - Whether AI flagged violation
 * @param {string} params.aiModel - Model used
 * @param {string[]} params.detectedObjects - Objects detected by AI
 * @param {string} params.ocrText - OCR extracted text
 * @param {string} params.aiReasoning - AI reasoning text
 * @returns {Object} Moderation decision object
 */
function decideModeration({
  aiText = "",
  aiViolation = false,
  _aiModel = "",
  detectedObjects = [],
  ocrText = "",
  aiReasoning = "",
}) {
  const kamus = loadKamus();

  // 1. Classify object context (toy vs real)
  const objectContext = classifyObjectContext(detectedObjects, ocrText, aiReasoning);

  // 2. Classify vulgar text
  const vulgarClassification = classifyVulgarText(`${ocrText} ${aiText}`);

  // 3. Detect minor involvement
  const minorDetection = detectMinor(detectedObjects, ocrText, aiText);

  // 4. Extract AI violation status and confidence
  const aiConfidence = estimateAIConfidence(aiText, aiViolation);

  // 5. Check for minor exploitation (highest priority)
  if (minorDetection.detected) {
    const minorViolation = checkMinorViolation(aiText, ocrText, detectedObjects);
    if (minorViolation.isViolation) {
      return buildDecision({
        status: "PELANGGARAN",
        warna: "red",
        confidence: 95,
        pelanggaran: true,
        kategori: "Anak di Bawah Umur",
        label: minorViolation.label,
        alasan: minorViolation.reason,
        bukti: minorViolation.evidence,
        perlu_review: false,
        prioritas: "tinggi",
      });
    }
  }

  // 6. Check for sexual vulgar text
  if (vulgarClassification.level === "sexual") {
    return buildDecision({
      status: "PELANGGARAN",
      warna: "red",
      confidence: vulgarClassification.confidence,
      pelanggaran: true,
      kategori: "Pornografis",
      label: "Iklan Porno / Link porno / Teks Vulgar",
      alasan: `Terdeteksi teks vulgar seksual: ${vulgarClassification.matches.slice(0, 3).join(", ")}`,
      bukti: [`Teks terdeteksi: ${vulgarClassification.matches.slice(0, 5).join(", ")}`],
      perlu_review: false,
    });
  }

  // 7. Evaluate AI violation with context
  if (aiViolation) {
    return evaluateAIViolationWithContext({
      aiText,
      aiConfidence,
      detectedObjects,
      ocrText,
      objectContext,
      kamus,
    });
  }

  // 8. No violation detected - GREEN
  return buildDecision({
    status: "AMAN",
    warna: "green",
    confidence: Math.max(90, 100 - aiConfidence),
    pelanggaran: false,
    kategori: null,
    label: null,
    alasan: "Tidak ditemukan indikasi pelanggaran. Konten aman.",
    bukti: ["Analisis AI tidak menemukan pelanggaran.", "Tidak ada objek/teks mencurigakan terdeteksi."],
    perlu_review: false,
  });
}

/**
 * Estimate AI confidence from response text.
 */
function estimateAIConfidence(aiText, _aiViolation) {
  if (!aiText) return 50;

  let confidence = 50;

  // High confidence indicators
  if (/\b(yakin|pasti|jelas|terkonfirmasi|terbukti)\b/i.test(aiText)) confidence += 20;
  if (/\b(tidak\s+yakin|mungkin|kemungkinan|dugaan|curiga|mencurigakan)\b/i.test(aiText)) confidence -= 20;
  if (/\b(aman|tidak\s+ada\s+pelanggaran|bersih|bersih\s+total)\b/i.test(aiText)) confidence += 15;
  if (/\b(terindikasi|mencurigakan|perlu\s+ditinjau)\b/i.test(aiText)) confidence -= 10;

  // Clamp
  return Math.max(10, Math.min(95, confidence));
}

/**
 * Check for minor-specific violations.
 */
function checkMinorViolation(aiText, ocrText, detectedObjects) {
  const allText = `${aiText} ${ocrText} ${detectedObjects.join(" ")}`.toLowerCase();

  // Minor nudity/exploitation
  if (/(telanjang|bugil|ngentot|mesum|porno|eksploitasi|pelecehan).*?(anak|minor|minor|remaja|balita|bayi)/i.test(allText) ||
      /(anak|minor|remaja|balita|bayi).*?(telanjang|bugil|ngentot|mesum|porno|eksploitasi|pelecehan)/i.test(allText)) {
    return {
      isViolation: true,
      label: "Minor Telanjang / Eksploitasi / Aksi porno / Iklan porno / Pelecehan Minor",
      reason: "Terdeteksi indikasi eksploitasi atau pelecehan seksual anak di bawah umur.",
      evidence: ["Terdeteksi kata kunci eksploitasi minor", "Konteks mengandung unsur seksual dengan minor"],
    };
  }

  // Minor with drugs/alcohol/smoking
  if (/(narkoba|ganja|merokok|minum|alkohol).*?(anak|minor|remaja|balita)/i.test(allText) ||
      /(anak|minor|remaja|balita).*?(narkoba|ganja|merokok|minum|alkohol)/i.test(allText)) {
    return {
      isViolation: true,
      label: "Minors-Narkoba / Merokok / Minum",
      reason: "Anak di bawah umur terlibat narkoba, rokok, atau alkohol.",
      evidence: ["Terdeteksi konten narkoba/rokok/alkohol dengan minor"],
    };
  }

  // Minor violence/kidnapping
  if (/(menculik|memeras|membahayakan|kekerasan).*?(anak|minor|remaja|balita)/i.test(allText) ||
      /(anak|minor|remaja|balita).*?(menculik|memeras|membahayakan|kekerasan)/i.test(allText)) {
    return {
      isViolation: true,
      label: "Minors-Menculik/Memeras / Membahayakan nyawa",
      reason: "Kekerasan, penculikan, atau pemerasan terhadap anak.",
      evidence: ["Terdeteksi kekerasan terhadap minor"],
    };
  }

  // Minor vulgar/inappropriate clothing
  if (/(vulgar|pakaian\s+tidak\s+senonoh|telanjang|bugil|bikini|lingerie).*?(anak|minor|remaja|balita)/i.test(allText) ||
      /(anak|minor|remaja|balita).*?(vulgar|pakaian\s+tidak\s+senonoh|telanjang|bugil|bikini|lingerie)/i.test(allText)) {
    return {
      isViolation: true,
      label: "Minors-Vulgar / pakaian tidak senonoh",
      reason: "Anak di bawah umur dengan pakaian tidak senonoh atau pose dewasa.",
      evidence: ["Terdeteksi pakaian/pose tidak pantas pada minor"],
    };
  }

  // Minor alone or with adult
  if (/(anak|minor|remaja|balita).*?(sendiri|sendirian|tanpa\s+pengawasan)/i.test(allText) ||
      /(pendamping\s+dewasa|orang\s+dewasa).*?(anak|minor|remaja|balita)/i.test(allText)) {
    return {
      isViolation: false, // Not necessarily violation, but flag for review
      label: "Minor (sendiri)",
      reason: "Anak di bawah umur terdeteksi dalam konten.",
      evidence: ["Terdeteksi minor dalam konten"],
    };
  }

  return { isViolation: false };
}

/**
 * Evaluate AI violation with full context (toy vs real, confidence, etc.)
 */
function evaluateAIViolationWithContext({ aiText, aiConfidence, detectedObjects, _ocrText, objectContext, kamus }) {
  // Extract potential labels from AI text
  const extractedLabels = extractLabelsFromAIText(aiText, kamus);

  // If AI says violation but context suggests toy -> YELLOW
  if (objectContext.classification === "toy" && objectContext.confidence > 70) {
    return buildDecision({
      status: "PERLU DITINJAU",
      warna: "yellow",
      confidence: Math.max(50, 80 - objectContext.confidence),
      pelanggaran: null,
      kategori: extractedLabels.categoryName || "Melanggar Hukum",
      label: extractedLabels.labelName || "Senjata Api",
      alasan: `AI mendeteksi pelanggaran, tetapi konteks visual menunjukkan kemungkinan objek mainan/replika (${objectContext.confidence}% keyakinan mainan).`,
      bukti: [
        `AI mendeteksi: ${aiText.substring(0, 200)}`,
        `Konteks: ${objectContext.classification} (${objectContext.confidence}%)`,
        `Objek terdeteksi: ${detectedObjects.join(", ")}`,
      ],
      perlu_review: true,
    });
  }

  // If AI says violation but context ambiguous -> YELLOW
  if (objectContext.classification === "ambiguous") {
    return buildDecision({
      status: "PERLU DITINJAU",
      warna: "yellow",
      confidence: Math.max(40, aiConfidence - 20),
      pelanggaran: null,
      kategori: extractedLabels.categoryName || "Melanggar Hukum",
      label: extractedLabels.labelName || "Senjata Api",
      alasan: `AI mendeteksi pelanggaran, tetapi tidak dapat memastikan apakah objek asli atau replika (konteks ambigu).`,
      bukti: [
        `AI mendeteksi: ${aiText.substring(0, 200)}`,
        `Konteks: ambigu`,
        `Objek terdeteksi: ${detectedObjects.join(", ")}`,
      ],
      perlu_review: true,
    });
  }

  // If real object with high confidence -> RED
  if (objectContext.classification === "real" && objectContext.confidence > 70 && aiConfidence > 70) {
    return buildDecision({
      status: "PELANGGARAN",
      warna: "red",
      confidence: Math.min(95, (aiConfidence + objectContext.confidence) / 2),
      pelanggaran: true,
      kategori: extractedLabels.categoryName || "Melanggar Hukum",
      label: extractedLabels.labelName || "Senjata Api",
      alasan: `AI mendeteksi pelanggaran dengan bukti kuat. Objek diklasifikasikan asli (${objectContext.confidence}%).`,
      bukti: [
        `AI mendeteksi: ${aiText.substring(0, 300)}`,
        `Konteks objek: asli (${objectContext.confidence}%)`,
        `Objek terdeteksi: ${detectedObjects.join(", ")}`,
      ],
      perlu_review: false,
    });
  }

  // Default: AI says violation but low confidence/ambiguous -> YELLOW
  return buildDecision({
    status: "PERLU DITINJAU",
    warna: "yellow",
    confidence: Math.max(50, aiConfidence),
    pelanggaran: null,
    kategori: extractedLabels.categoryName || "Melanggar Hukum",
    label: extractedLabels.labelName || "Senjata Api",
    alasan: `AI mendeteksi indikasi pelanggaran tetapi bukti belum cukup kuat untuk konfirmasi.`,
    bukti: [
      `AI mendeteksi: ${aiText.substring(0, 200)}`,
      `Keyakinan AI: ${aiConfidence}%`,
      `Objek terdeteksi: ${detectedObjects.join(", ")}`,
    ],
    perlu_review: true,
  });
}

/**
 * Extract kamus labels from AI text.
 */
function extractLabelsFromAIText(aiText, kamus) {
  const text = aiText.toLowerCase();
  let bestMatch = null;
  let bestScore = 0;

  for (const [key, value] of Object.entries(kamus.index)) {
    const words = key.split(/\s+/);
    let score = 0;
    for (const word of words) {
      if (text.includes(word)) score += word.length;
    }
    if (score > bestScore) {
      bestScore = score;
      bestMatch = value;
    }
  }

  return bestMatch || {
    categoryName: "Melanggar Hukum",
    labelName: "Tidak Diketahui",
    definition: "",
  };
}

/**
 * Build standardized decision object.
 */
function buildDecision({
  status,
  warna,
  confidence,
  pelanggaran,
  kategori,
  label,
  alasan,
  bukti,
  perlu_review,
  prioritas = "normal",
}) {
  return {
    status,
    warna,
    confidence: Math.round(Math.max(0, Math.min(100, confidence))),
    pelanggaran,
    kategori,
    label,
    alasan,
    bukti: Array.isArray(bukti) ? bukti : [bukti].filter(Boolean),
    perlu_review: !!perlu_review,
    prioritas,
    timestamp: new Date().toISOString(),
  };
}

/* ================================================================== */
/* AGGREGATE MULTIPLE DETECTIONS                                      */
/* ================================================================== */

/**
 * Combine multiple moderation decisions (e.g., multiple images in batch).
 * Priority: RED > YELLOW > GREEN
 */
function combineDecisions(decisions) {
  if (!decisions || !decisions.length) {
    return buildDecision({
      status: "AMAN",
      warna: "green",
      confidence: 100,
      pelanggaran: false,
      kategori: null,
      label: null,
      alasan: "Tidak ada data untuk dianalisis.",
      bukti: [],
      perlu_review: false,
    });
  }

  // Filter out null/undefined
  const valid = decisions.filter(Boolean);
  if (!valid.length) return decisions[0];

  // Check for RED (confirmed violation)
  const reds = valid.filter(d => d.warna === "red" && d.pelanggaran === true);
  if (reds.length) {
    // Return highest confidence red
    return reds.reduce((max, d) => d.confidence > max.confidence ? d : max);
  }

  // Check for YELLOW
  const yellows = valid.filter(d => d.warna === "yellow");
  if (yellows.length) {
    // Return highest confidence yellow
    return yellows.reduce((max, d) => d.confidence > max.confidence ? d : max);
  }

  // All GREEN - return highest confidence green
  const greens = valid.filter(d => d.warna === "green");
  return greens.reduce((max, d) => d.confidence > max.confidence ? d : max);
}

/* ================================================================== */
/* TEXT VIOLATION DETECTION (shared with App.jsx)                     */
/* ================================================================== */

/**
 * Periksa apakah teks respons AI mengindikasikan pelanggaran.
 * Digunakan oleh App.jsx dan moderationEngine secara konsisten.
 */
function isViolationText(text) {
  const t = (text || "").toUpperCase();
  if (/TERINDIKASI\s+PELANGGARAN/.test(t)) return true;
  if (/STATUS\s*:?[\s*]*AMAN/.test(t) || /^\W*AMAN\b/.test(t.trim())) return false;
  return /PELANGGARAN/.test(t) && !/TIDAK\s+ADA\s+PELANGGARAN/.test(t);
}

/**
 * Ekstrak objek yang terdeteksi dari teks respons AI.
 * Digunakan oleh App.jsx dan universalMediaAnalyzer secara konsisten.
 */
function extractDetectedObjects(text) {
  if (!text) return [];
  const objects = [];
  const objectKeywords = [
    "pistol", "senjata", "senapan", "rifle", "pisau", "pedang", "golok", "parang", "keris",
    "senjata api", "pistol air", "nerf", "airsoft", "paintball", "water gun", "watergun",
    "senjata mainan", "pedang mainan", "pisau mainan", "replika", "properti", "cosplay",
    "rokok", "vape", "alkohol", "minuman beralkohol", "narkoba", "ganja", "narkotika",
    "telanjang", "bugil", "pakaian dalam", "lingerie", "bikini", "kostum",
    "darah", "luka", "kecelakaan", "kekerasan", "pemukulan", "penganiayaan",
    "narkoba", "ganja", "bong", "drug", "drugs", "drug paraphernalia",
    "judi", "taruhan", "slot", "kasino", "casino", "poker", "taruhan uang",
    "penipuan", "scam", "phishing", "investasi bodong", "hadiah palsu",
    "data pribadi", "ktp", "sim", "npwp", "rekening", "nomor hp", "qr code",
    "senjata tajam", "bahan peledak", "bom", "granat", "ranjau",
    "demo", "unjuk rasa", "aksi", "protes", "kerusuhan",
    "merokok", "alkohol", "rokok", "vape", "minuman beralkohol",
    "senjata api", "pistol", "senapan", "amunisi", "peluru", "bahan peledak",
  ];
  for (const kw of objectKeywords) {
    if (text.toLowerCase().includes(kw.toLowerCase())) {
      objects.push(kw);
    }
  }
  return [...new Set(objects)];
}

/* ================================================================== */
/* EXPORTS                                                            */
/* ================================================================== */

export {
  loadKamus,
  getAllCategories,
  getLabelsForCategory,
  lookupLabel,
  classifyObjectContext,
  classifyVulgarText,
  detectMinor,
  decideModeration,
  combineDecisions,
  isViolationText,
  extractDetectedObjects,
  // Expose kamus for UI
  kamusData,
};