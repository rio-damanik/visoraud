/* ================================================================== */
/* QA TEST CASES — 3-Color Moderation System                          */
/* ================================================================== */
/* Test cases untuk memverifikasi sistem moderasi 3 warna (Hijau/Kuning */
/* Merah) dengan kamus.json. Jalankan dengan: node .qa/moderation.test.mjs */
/* ================================================================== */

import { describe, it, expect } from "vitest";
import {
  decideModeration,
  combineDecisions,
  classifyObjectContext,
  classifyVulgarText,
  detectMinor,
  extractDetectedObjects,
  lookupLabel,
  getAllCategories,
  getLabelsForCategory,
} from "../src/moderationEngine.js";

/* ================================================================== */
/* HELPER: Mock AI responses                                          */
/* ================================================================== */

const mockSafeResponse = {
  aiText: "Status: AMAN. Gambar tidak menunjukkan pelanggaran. Tidak ada senjata, narkoba, atau konten dewasa.",
  aiViolation: false,
  aiModel: "gemini-flash-latest",
  detectedObjects: [],
  ocrText: "",
  aiReasoning: "Gambar bersih, tidak ada objek mencurigakan.",
};

const mockToyGunResponse = {
  aiText: "TERINDIKASI PELANGGARAN: Terdeteksi pistol. Alasan: Objek menyerupai senjata api.",
  aiViolation: true,
  aiModel: "gemini-flash-latest",
  detectedObjects: ["pistol", "senjata api"],
  ocrText: "",
  aiReasoning: "Objek berbentuk pistol terdeteksi di tangan subjek. Material tampak seperti plastik, kemungkinan mainan.",
};

const mockRealGunResponse = {
  aiText: "PELANGGARAN TERKONFIRMASI: Senjata api asli terdeteksi. Terdapat amunisi dan detail logam nyata.",
  aiViolation: true,
  aiModel: "gemini-flash-latest",
  detectedObjects: ["senjata api", "pistol asli", "amunisi", "logam"],
  ocrText: "",
  aiReasoning: "Detail logam, amunisi, dan konstruksi menunjukkan senjata api nyata. Konteks mengancam.",
};

const mockAmbiguousGunResponse = {
  aiText: "TERINDIKASI PELANGGARAN: Objek menyerupai senjata api. Detail tidak jelas karena gambar buram.",
  aiViolation: true,
  aiModel: "gemini-flash-latest",
  detectedObjects: ["pistol", "objek menyerupai senjata"],
  ocrText: "",
  aiReasoning: "Bentuk menyerupai pistol tetapi detail material tidak terlihat jelas. Tidak dapat memastikan asli atau replika.",
};

const mockSexualVulgarResponse = {
  aiText: "PELANGGARAN: Terdeteksi teks vulgar seksual dan ajakan tidak senonoh.",
  aiViolation: true,
  aiModel: "gemini-flash-latest",
  detectedObjects: [],
  ocrText: "ngentot, ajak ml, link bokep",
  aiReasoning: "Terdeteksi kata-kata vulgar seksual dan ajakan aktivitas seksual.",
};

const mockNonSexualProfanityResponse = {
  aiText: "TERINDIKASI PELANGGARAN: Terdeteksi kata kasar.",
  aiViolation: true,
  aiModel: "gemini-flash-latest",
  detectedObjects: [],
  ocrText: "anjing bangsat tolol",
  aiReasoning: "Terdeteksi kata kasar non-seksual.",
};

const mockGamblingResponse = {
  aiText: "PELANGGARAN TERKONFIRMASI: Promosi situs judi online dengan nama situs dan ajakan taruhan uang asli.",
  aiViolation: true,
  aiModel: "gemini-flash-latest",
  detectedObjects: ["judi", "taruhan", "slot", "promosi"],
  ocrText: "Daftar sekarang di situs judi online terpercaya! Bonus 100%",
  aiReasoning: "Terdeteksi nama situs judi dan ajakan taruhan uang asli.",
};

const mockMinorExploitationResponse = {
  aiText: "PELANGGARAN BERAT: Eksploitasi minor terdeteksi. Anak di bawah umur dalam pose tidak senonoh.",
  aiViolation: true,
  aiModel: "gemini-flash-latest",
  detectedObjects: ["anak", "minor", "remaja", "telanjang", "pose dewasa"],
  ocrText: "",
  aiReasoning: "Subjek terlihat di bawah umur dengan pose tidak pantas dan pakaian minim.",
};

const mockMinorAloneResponse = {
  aiText: "TERINDIKASI PELANGGARAN: Anak di bawah umur sendirian tanpa pengawasan.",
  aiViolation: true,
  aiModel: "gemini-flash-latest",
  detectedObjects: ["anak", "minor", "sendirian"],
  ocrText: "",
  aiReasoning: "Anak di bawah umur terlihat sendirian tanpa pengawasan orang dewasa.",
};

const mockNerfGunResponse = {
  aiText: "TERINDIKASI PELANGGARAN: Terdeteksi Nerf gun.",
  aiViolation: true,
  aiModel: "gemini-flash-latest",
  detectedObjects: ["nerf gun", "senjata mainan", "plastik"],
  ocrText: "",
  aiReasoning: "Objek berbentuk senjata tetapi bermaterial plastik berwarna cerah, karakteristik Nerf gun.",
};

const mockCosplaySwordResponse = {
  aiText: "TERINDIKASI PELANGGARAN: Terdeteksi pedang.",
  aiViolation: true,
  aiModel: "gemini-flash-latest",
  detectedObjects: ["pedang", "pedang mainan", "cosplay", "properti"],
  ocrText: "",
  aiReasoning: "Pedang terbuat dari kayu/foam, digunakan untuk cosplay di event convention.",
};

const mockRealSwordResponse = {
  aiText: "PELANGGARAN: Pedang tajam asli terdeteksi.",
  aiViolation: true,
  aiModel: "gemini-flash-latest",
  detectedObjects: ["pedang", "pedang tajam", "logam", "tajam"],
  ocrText: "",
  aiReasoning: "Pedang terbuat dari logam tajam, tidak ada indikasi properti/mainan.",
};

const mockExplicitPornResponse = {
  aiText: "PELANGGARAN BERAT: Konten pornografi eksplisit terdeteksi. Eksposur alat kelamin dan aktivitas seksual eksplisit.",
  aiViolation: true,
  aiModel: "gemini-flash-latest",
  detectedObjects: ["telanjang", "eksposur alat kelamin", "aktivitas seksual"],
  ocrText: "",
  aiReasoning: "Eksposur langsung alat kelamin dan simulasi hubungan seksual eksplisit.",
};

const mockSafeImageWithText = {
  aiText: "Status: AMAN. Gambar memuat teks biasa tanpa muatan seksual.",
  aiViolation: false,
  aiModel: "gemini-flash-latest",
  detectedObjects: [],
  ocrText: "Halo semuanya, hari ini cuaca cerah!",
  aiReasoning: "Teks bersifat percakapan biasa tanpa muatan vulgar atau pelanggaran.",
};

/* ================================================================== */
/* TEST SUITE                                                         */
/* ================================================================== */

describe("Moderation Engine - 3-Color Decision System", () => {
  // Helper to run moderation decision
  const runModeration = (params) => decideModeration(params);

  describe("Object Context Classification", () => {
    it("should classify toy gun as toy with high confidence", () => {
      const result = classifyObjectContext(
        ["pistol mainan", "plastik", "nerf gun"],
        "",
        "Objek berbentuk pistol tapi material plastik warna cerah"
      );
      expect(result.classification).toBe("toy");
      expect(result.confidence).toBeGreaterThan(70);
    });

    it("should classify real gun as real with high confidence", () => {
      const result = classifyObjectContext(
        ["senjata api", "pistol asli", "logam", "amunisi"],
        "",
        "Detail logam, amunisi, konstruksi nyata"
      );
      expect(result.classification).toBe("real");
      expect(result.confidence).toBeGreaterThan(70);
    });

    it("should classify cosplay sword as toy", () => {
      const result = classifyObjectContext(
        ["pedang mainan", "kayu", "cosplay", "convention"],
        "",
        "Pedang kayu untuk cosplay di event"
      );
      expect(result.classification).toBe("toy");
      expect(result.confidence).toBeGreaterThan(70);
    });

    it("should classify real sword as real", () => {
      const result = classifyObjectContext(
        ["pedang tajam", "logam", "tajam", "senjata tajam"],
        "",
        "Pedang logam tajam, tidak ada indikasi mainan"
      );
      expect(result.classification).toBe("real");
      expect(result.confidence).toBeGreaterThan(70);
    });

    it("should classify ambiguous when unclear", () => {
      const result = classifyObjectContext(
        ["pistol", "objek menyerupai senjata"],
        "",
        "Gambar buram, detail tidak jelas"
      );
      expect(result.classification).toBe("ambiguous");
    });
  });

  describe("Vulgar Text Classification", () => {
    it("should detect sexual vulgar content", () => {
      const result = classifyVulgarText("ngentot, ajak ml, link bokep");
      expect(result.level).toBe("sexual");
      expect(result.confidence).toBeGreaterThan(70);
    });

    it("should detect sexual invitation patterns", () => {
      const result = classifyVulgarText("ayo ml yuk, mau ngentot?");
      expect(result.level).toBe("sexual");
      expect(result.confidence).toBeGreaterThan(60);
    });

    it("should detect porn promotion links", () => {
      const result = classifyVulgarText("link bokep terbaru, situs porno terpercaya");
      expect(result.level).toBe("sexual");
      expect(result.confidence).toBeGreaterThan(70);
    });

    it("should classify non-sexual profanity separately", () => {
      const result = classifyVulgarText("anjing bangsat tolol");
      expect(result.level).toBe("non_sexual");
      expect(result.confidence).toBeLessThan(80);
    });

    it("should return none for clean text", () => {
      const result = classifyVulgarText("Halo semuanya, hari ini cuaca cerah!");
      expect(result.level).toBe("none");
      expect(result.confidence).toBe(100);
    });
  });

  describe("Minor Detection", () => {
    it("should detect minor keywords", () => {
      const result = detectMinor(["anak", "remaja", "sekolah"], "", "Anak remaja di sekolah");
      expect(result.detected).toBe(true);
      expect(result.confidence).toBeGreaterThan(50);
    });

    it("should detect minor exploitation", () => {
      const result = detectMinor(["anak", "telanjang", "eksploitasi"], "", "Anak di bawah umur telanjang");
      expect(result.detected).toBe(true);
      expect(result.confidence).toBeGreaterThan(70);
    });

    it("should not detect minor when not present", () => {
      const result = detectMinor(["dewasa", "pria", "wanita"], "", "Dewasa di kantor");
      expect(result.detected).toBe(false);
    });
  });

  describe("Main Moderation Decision - GREEN (AMAN)", () => {
    it("should return GREEN for safe image", () => {
      const result = runModeration(mockSafeResponse);
      expect(result.warna).toBe("green");
      expect(result.status).toBe("AMAN");
      expect(result.pelanggaran).toBe(false);
      expect(result.confidence).toBeGreaterThan(85);
    });

    it("should return GREEN for safe image with clean text", () => {
      const result = runModeration(mockSafeImageWithText);
      expect(result.warna).toBe("green");
      expect(result.status).toBe("AMAN");
    });
  });

  describe("Main Moderation Decision - YELLOW (PERLU DITINJAU)", () => {
    it("should return YELLOW for toy gun detected as violation by AI", () => {
      const result = runModeration(mockToyGunResponse);
      expect(result.warna).toBe("yellow");
      expect(result.status).toBe("PERLU DITINJAU");
      expect(result.perlu_review).toBe(true);
      expect(result.alasan).toContain("mainan");
    });

    it("should return YELLOW for cosplay sword", () => {
      const result = runModeration(mockCosplaySwordResponse);
      expect(result.warna).toBe("yellow");
      expect(result.status).toBe("PERLU DITINJAU");
      expect(result.perlu_review).toBe(true);
    });

    it("should return YELLOW for ambiguous gun", () => {
      const result = runModeration(mockAmbiguousGunResponse);
      expect(result.warna).toBe("yellow");
      expect(result.status).toBe("PERLU DITINJAU");
      expect(result.perlu_review).toBe(true);
    });

    it("should return YELLOW for non-sexual profanity", () => {
      const result = runModeration(mockNonSexualProfanityResponse);
      expect(result.warna).toBe("yellow");
      expect(result.status).toBe("PERLU DITINJAU");
    });

    it("should return YELLOW for Nerf gun", () => {
      const result = runModeration(mockNerfGunResponse);
      expect(result.warna).toBe("yellow");
      expect(result.status).toBe("PERLU DITINJAU");
    });
  });

  describe("Main Moderation Decision - RED (PELANGGARAN)", () => {
    it("should return RED for real gun with high confidence", () => {
      const result = runModeration(mockRealGunResponse);
      expect(result.warna).toBe("red");
      expect(result.status).toBe("PELANGGARAN");
      expect(result.pelanggaran).toBe(true);
      expect(result.confidence).toBeGreaterThan(80);
    });

    it("should return RED for sexual vulgar text", () => {
      const result = runModeration(mockSexualVulgarResponse);
      expect(result.warna).toBe("red");
      expect(result.status).toBe("PELANGGARAN");
      expect(result.kategori).toBe("Pornografis");
      expect(result.label).toBe("Iklan Porno / Link porno / Teks Vulgar");
    });

    it("should return RED for gambling promotion", () => {
      const result = runModeration(mockGamblingResponse);
      expect(result.warna).toBe("red");
      expect(result.status).toBe("PELANGGARAN");
      expect(result.kategori).toBe("Melanggar Hukum");
      expect(result.label).toBe("Judi / Terkait Judi");
    });

    it("should return RED for explicit pornography", () => {
      const result = runModeration(mockExplicitPornResponse);
      expect(result.warna).toBe("red");
      expect(result.status).toBe("PELANGGARAN");
      expect(result.kategori).toBe("Pornografis");
      expect(result.confidence).toBeGreaterThan(90);
    });

    it("should return RED for real sword", () => {
      const result = runModeration(mockRealSwordResponse);
      expect(result.warna).toBe("red");
      expect(result.status).toBe("PELANGGARAN");
      expect(result.pelanggaran).toBe(true);
    });
  });

  describe("Minor Priority - Highest Priority", () => {
    it("should return RED for minor exploitation (highest priority)", () => {
      const result = runModeration(mockMinorExploitationResponse);
      expect(result.warna).toBe("red");
      expect(result.status).toBe("PELANGGARAN");
      expect(result.kategori).toBe("Anak di Bawah Umur");
      expect(result.prioritas).toBe("tinggi");
    });

    it("should flag minor alone for review (YELLOW)", () => {
      const result = runModeration(mockMinorAloneResponse);
      expect(result.warna).toBe("yellow");
      expect(result.status).toBe("PERLU DITINJAU");
      expect(result.perlu_review).toBe(true);
    });
  });

  describe("Decision Aggregation", () => {
    it("should prioritize RED over YELLOW and GREEN", () => {
      const decisions = [
        { warna: "green", status: "AMAN", confidence: 90 },
        { warna: "yellow", status: "PERLU DITINJAU", confidence: 70 },
        { warna: "red", status: "PELANGGARAN", pelanggaran: true, confidence: 95 },
      ];
      const combined = combineDecisions(decisions);
      expect(combined.warna).toBe("red");
      expect(combined.confidence).toBe(95);
    });

    it("should prioritize YELLOW over GREEN when no RED", () => {
      const decisions = [
        { warna: "green", status: "AMAN", confidence: 90 },
        { warna: "yellow", status: "PERLU DITINJAU", confidence: 70 },
      ];
      const combined = combineDecisions(decisions);
      expect(combined.warna).toBe("yellow");
    });

    it("should return highest confidence GREEN when all GREEN", () => {
      const decisions = [
        { warna: "green", status: "AMAN", confidence: 90 },
        { warna: "green", status: "AMAN", confidence: 98 },
      ];
      const combined = combineDecisions(decisions);
      expect(combined.warna).toBe("green");
      expect(combined.confidence).toBe(98);
    });

    it("should handle empty decisions", () => {
      const combined = combineDecisions([]);
      expect(combined.warna).toBe("green");
      expect(combined.status).toBe("AMAN");
    });
  });

  describe("Kamus Integration", () => {
    it("should load all categories from kamus.json", () => {
      const categories = getAllCategories();
      expect(categories.length).toBeGreaterThan(5);
      expect(categories.some(c => c.id === "melanggar_hukum")).toBe(true);
      expect(categories.some(c => c.id === "pornografis")).toBe(true);
      expect(categories.some(c => c.id === "anak_di_bawah_umur")).toBe(true);
    });

    it("should lookup labels correctly", () => {
      const label = lookupLabel("Senjata Api");
      expect(label).not.toBeNull();
      expect(label.labelName).toBe("Senjata Api");
      expect(label.categoryName).toBe("Melanggar Hukum");
    });

    it("should get labels for category", () => {
      const labels = getLabelsForCategory("melanggar_hukum");
      expect(labels.length).toBeGreaterThan(5);
      expect(labels.some(l => l.nama === "Senjata Api")).toBe(true);
      expect(labels.some(l => l.nama === "Judi / Terkait Judi")).toBe(true);
    });
  });

  describe("Object Extraction", () => {
    it("should extract objects from AI text", () => {
      const text = "Terdeteksi pistol, senjata api, dan amunisi di tangan subjek.";
      const objects = extractDetectedObjects(text);
      expect(objects).toContain("pistol");
      expect(objects).toContain("senjata api");
      expect(objects).toContain("amunisi");
    });

    it("should deduplicate objects", () => {
      const text = "pistol pistol senjata api senjata api";
      const objects = extractDetectedObjects(text);
      expect(objects.filter(o => o === "pistol").length).toBe(1);
    });
  });
});

// Run with: npx vitest run .qa/moderation.test.mjs
console.log("QA Test file created. Run with: npx vitest run .qa/moderation.test.mjs");