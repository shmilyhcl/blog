/**
 * Express server: routes and API endpoints for the knowledge base.
 */

import express from "express";
import multer from "multer";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { loadConfig } from "./config.js";
import { initDatabase } from "./db.js";
import {
  addDocument,
  getDocumentById,
  listDocuments,
  deleteDocument,
  searchDocuments,
} from "./knowledge.js";
import { scrapeUrl } from "./scraper.js";
import { ragQuery } from "./rag.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Initialize config and database
const config = loadConfig();
const db = initDatabase(config);

// Multer setup for file uploads
const uploadDir = path.join(__dirname, "..", "uploads");
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: uploadDir,
  filename: (_req, file, cb) => {
    cb(null, `${Date.now()}-${file.originalname}`);
  },
});
const upload = multer({
  storage,
  fileFilter: (_req, file, cb) => {
    if (file.mimetype === "text/markdown" || file.originalname.endsWith(".md")) {
      cb(null, true);
    } else {
      cb(new Error("Only .md files are allowed"));
    }
  },
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB max
});

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "..", "public")));

// ============================================================
// API Routes
// ============================================================

// --- Documents CRUD ---

/** GET /api/docs — List all documents */
app.get("/api/docs", (_req, res) => {
  try {
    const docs = listDocuments(db);
    // Strip content for list view
    res.json(
      docs.map(({ content, ...rest }) => rest)
    );
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

/** GET /api/docs/:id — Get a single document */
app.get("/api/docs/:id", (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const doc = getDocumentById(db, id);
    if (!doc) {
      return res.status(404).json({ error: "Document not found" });
    }
    res.json(doc);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

/** POST /api/docs — Create a document from JSON body */
app.post("/api/docs", async (req, res) => {
  try {
    const { title, content } = req.body;
    if (!title || !content) {
      return res
        .status(400)
        .json({ error: "Both 'title' and 'content' are required" });
    }
    const doc = await addDocument(db, config, title, content, "manual");
    res.status(201).json(doc);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

/** POST /api/docs/upload — Upload a .md file */
app.post("/api/docs/upload", upload.single("file"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No file uploaded" });
    }
    const content = fs.readFileSync(req.file.path, "utf-8");
    const title = req.file.originalname.replace(/\.md$/i, "");
    const doc = await addDocument(db, config, title, content, "manual");
    // Clean up uploaded file
    fs.unlinkSync(req.file.path);
    res.status(201).json(doc);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

/** DELETE /api/docs/:id — Delete a document */
app.delete("/api/docs/:id", (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const deleted = deleteDocument(db, id);
    if (!deleted) {
      return res.status(404).json({ error: "Document not found" });
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

/** GET /api/docs/search?q=... — Full-text search */
app.get("/api/docs/search", (req, res) => {
  try {
    const q = req.query.q as string;
    if (!q) {
      return res.status(400).json({ error: "Query parameter 'q' is required" });
    }
    const results = searchDocuments(db, q);
    res.json(results);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// --- URL Scraping ---

/** POST /api/scrape — Scrape a URL and store as a document */
app.post("/api/scrape", async (req, res) => {
  try {
    const { url } = req.body;
    if (!url) {
      return res.status(400).json({ error: "'url' is required" });
    }
    const { title, content } = await scrapeUrl(url);
    const doc = await addDocument(db, config, title, content, "scraped", url);
    res.status(201).json(doc);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// --- RAG Chat ---

/** POST /api/chat — RAG-powered Q&A */
app.post("/api/chat", async (req, res) => {
  try {
    const { question } = req.body;
    if (!question) {
      return res.status(400).json({ error: "'question' is required" });
    }
    const result = await ragQuery(db, config, question);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// --- Config Info ---

/** GET /api/config — Return current configuration (hides API key) */
app.get("/api/config", (_req, res) => {
  res.json({
    embeddingModel: config.embeddingModel,
    chatModel: config.chatModel,
    embeddingDimension: config.embeddingDimension,
    chunkSize: config.chunkSize,
    topK: config.topK,
    hasApiKey: !!config.googleApiKey,
  });
});

// --- Health Check ---

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", uptime: process.uptime() });
});

// ============================================================
// Start server
// ============================================================

const PORT = config.port;
app.listen(PORT, () => {
  console.log(`📚 Knowledge Base server running at http://localhost:${PORT}`);
  console.log(`   API key configured: ${config.googleApiKey ? "✅" : "❌ (set GOOGLE_API_KEY)"}`);
});

export { app };
